/*!
 * mdview — 前端单页应用
 * 原生浏览器 ESM，无框架、无构建。只通过 HTTP 接口（/api/*）读取数据，
 * 不直接访问文件系统，不发起任何外发网络请求。
 */

/* 静态站点模式：由 static-runtime.js 在 app.js 之前同步置位。动态服务模式下为 false。 */
const STATIC = Boolean(window.__MDVIEW_STATIC__);

const THEME_KEY = "mdview.theme";
const WIDTH_LEFT_KEY = "mdview.sidebarWidth";
const WIDTH_RIGHT_KEY = "mdview.tocWidth";
const SIDES_COLLAPSED_KEY = "mdview.sidesCollapsed";
const RESIZE_MIN = { left: 200, right: 160 };
const RESIZE_MAX = { left: 520, right: 460 };
const RESIZE_DEFAULT = { left: 286, right: 248 };
const RESIZE_STEP = 16;
const CONTENT_MIN = 360;
const RESIZER_W = 6;
const MD_RE = /\.(md|markdown)$/i;

const VIEW_MODES = ["preview", "diff", "history"];

const state = {
  info: null,
  worktreeId: null,
  loadedWorktreeId: null,
  tree: [],
  treeRoot: "",
  currentPath: null,
  doc: null,
  filter: "",
  eventSource: null,
  viewMode: "preview",
  diffData: null,
  historyData: null,
  selectedCommit: null,
};

/** 每个工作树各自记住展开的目录。 */
const expandedByWorktree = new Map();
/** 每个工作树各自记住选中的文件。 */
const selectedByWorktree = new Map();

let els = {};
let docSeq = 0;
let diffSeq = 0;
let historySeq = 0;
let commitSeq = 0;
let filterTimer = 0;
let tocObserver = null;
let tocHeadings = [];
/** id -> <a> */
let tocLinkById = new Map();
let tocScrollPending = false;
/** 当前挂载中的 diff 变更导航（含滚动同步 sync）；无导航时为 null。 */
let activeDiffNav = null;
let themePreference = readThemePreference();
let firstRouteWritten = false;
let mermaidQueue = Promise.resolve();
let mermaidIdSeq = 0;
/** 窗口尺寸变化后按新列宽重画 mermaid 的防抖定时器。 */
let mermaidResizeTimer = null;
/** 未提交 diff 的最近渲染快照（{ oldHtml, newHtml }），用于识别该文件是否刚被提交。 */
let lastDiffSnapshot = null;
/** diff 跟随轮询：定时器 id / 单飞标志 / 竞态令牌 / 待恢复的滚动位置。 */
let diffFollowTimer = 0;
let diffFollowBusy = false;
let followToken = 0;
let pendingFollowScroll = null;

/* ==========================================================================
   小工具
   ========================================================================== */

function $(id) {
  return document.getElementById(id);
}

function el(tag, className) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  return node;
}

function filenameOf(path) {
  if (!path) return "mdview";
  const parts = String(path).split("/");
  return parts[parts.length - 1] || String(path);
}

function normalize(value) {
  return String(value == null ? "" : value).toLocaleLowerCase();
}

function debounceFilter() {
  window.clearTimeout(filterTimer);
  filterTimer = window.setTimeout(() => {
    state.filter = els.filter.value;
    renderTree();
  }, 120);
}

async function copyText(text) {
  if (navigator.clipboard && window.isSecureContext) {
    try {
      await navigator.clipboard.writeText(text);
      return;
    } catch (err) {
      /* 回退到 execCommand */
    }
  }
  const area = document.createElement("textarea");
  area.value = text;
  area.setAttribute("readonly", "");
  area.style.position = "fixed";
  area.style.top = "-1000px";
  area.style.opacity = "0";
  document.body.appendChild(area);
  area.select();
  let ok = false;
  try {
    ok = document.execCommand && document.execCommand("copy");
  } finally {
    document.body.removeChild(area);
  }
  if (!ok) throw new Error("复制失败");
}

function formatMtime(iso) {
  if (!iso) return "未知时间";
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return String(iso);
  const pad = (value) => String(value).padStart(2, "0");
  const y = date.getFullYear();
  const mo = pad(date.getMonth() + 1);
  const d = pad(date.getDate());
  const h = pad(date.getHours());
  const mi = pad(date.getMinutes());
  return `${y}/${mo}/${d} ${h}:${mi}`;
}

/* ==========================================================================
   HTTP
   ========================================================================== */

async function api(path) {
  let response;
  try {
    response = await fetch(path, { headers: { Accept: "application/json" } });
  } catch (err) {
    const error = new Error("无法连接 mdview 服务，请确认后端仍在运行");
    error.cause = err;
    throw error;
  }

  let data = null;
  const text = await response.text();
  if (text) {
    try {
      data = JSON.parse(text);
    } catch (err) {
      data = null;
    }
  }

  if (!response.ok) {
    const message =
      (data && typeof data.error === "string" && data.error) ||
      `请求失败（HTTP ${response.status}）`;
    const error = new Error(message);
    error.status = response.status;
    error.code = data && data.code;
    throw error;
  }

  return data;
}

/* ==========================================================================
   主题
   ========================================================================== */

const THEME_ORDER = ["auto", "light", "dark"];
const THEME_LABELS = { auto: "跟随设备", light: "浅色", dark: "深色" };

/** 生成一个 Lucide 图标占位（data-lucide），由 refreshIcons() 填充为 SVG。 */
function iconInner(name) {
  return `<i data-lucide="${name}" aria-hidden="true"></i>`;
}

/** 调官方 Lucide 的 createIcons()，把当前文档里的 [data-lucide] 占位替换成内联 SVG。 */
function refreshIcons() {
  try {
    if (window.lucide && typeof window.lucide.createIcons === "function") {
      window.lucide.createIcons({ attrs: { width: 16, height: 16, "stroke-width": 2 } });
    }
  } catch (err) {
    /* 图标库尚未就绪时忽略 */
  }
}

function readThemePreference() {
  try {
    const value = localStorage.getItem(THEME_KEY);
    return value === "auto" || value === "light" || value === "dark" ? value : null;
  } catch (err) {
    return null;
  }
}

function systemPrefersDark() {
  return !!(window.matchMedia && window.matchMedia("(prefers-color-scheme: dark)").matches);
}

/** 当前主题模式：auto（跟随设备）| light | dark。未手动选择时取服务端初始值，默认 auto。 */
function themeMode() {
  if (themePreference) return themePreference;
  const option = state.info && state.info.options ? state.info.options.theme : null;
  if (option === "light" || option === "dark" || option === "auto") return option;
  return "auto";
}

/** 解析出实际明暗（auto 模式跟随系统）。 */
function resolveTheme() {
  const mode = themeMode();
  if (mode === "light" || mode === "dark") return mode;
  return systemPrefersDark() ? "dark" : "light";
}

function applyTheme() {
  const resolved = resolveTheme();
  const mode = themeMode();
  document.documentElement.dataset.theme = resolved;
  document.documentElement.style.colorScheme = resolved;

  // 手动主题需要覆盖系统媒体查询：直接改写两套高亮样式的 media 属性。
  if (els.hlLight) els.hlLight.media = resolved === "dark" ? "not all" : "all";
  if (els.hlDark) els.hlDark.media = resolved === "dark" ? "all" : "not all";

  if (els.themeIcon) {
    els.themeIcon.innerHTML = iconInner(resolved === "dark" ? "moon" : "sun");
    refreshIcons();
  }
  if (els.themeLabel) els.themeLabel.textContent = THEME_LABELS[mode] || "跟随设备";
  if (els.themeToggle) {
    const label = THEME_LABELS[mode] || "跟随设备";
    els.themeToggle.setAttribute("aria-label", `当前主题：${label}，点击切换`);
    els.themeToggle.setAttribute("title", `当前主题：${label}（点击切换）`);
    els.themeToggle.setAttribute("aria-pressed", String(resolved === "dark"));
  }

  // 明暗变化后重绘 Mermaid 图（其配色随主题切换）。
  if (state.doc) refreshMermaid();
}

function toggleTheme() {
  const current = themeMode();
  const next = THEME_ORDER[(THEME_ORDER.indexOf(current) + 1) % THEME_ORDER.length];
  themePreference = next;
  try {
    localStorage.setItem(THEME_KEY, next);
  } catch (err) {
    /* 忽略无痕模式下的存储失败 */
  }
  applyTheme();
}

/* ==========================================================================
   工作树选择器
   ========================================================================== */

function currentWorktree() {
  const list = state.info && Array.isArray(state.info.worktrees) ? state.info.worktrees : [];
  return list.find((worktree) => worktree.id === state.worktreeId) || null;
}

function renderWorktreeSelector() {
  const list = state.info && Array.isArray(state.info.worktrees) ? state.info.worktrees : [];
  const selected =
    list.find((worktree) => worktree.id === state.worktreeId) ||
    list.find((worktree) => worktree.isCurrent) ||
    list[0] ||
    null;

  els.wtLabel.textContent = selected ? selected.label || `工作树 ${selected.id}` : "无工作树";
  els.wtBadge.textContent = String(list.length);

  const enabled =
    list.length > 1 && !(state.info && state.info.options && state.info.options.worktreesEnabled === false);
  els.wtButton.disabled = !enabled;
  els.wtButton.title = enabled
    ? "切换工作树"
    : state.info && state.info.options && state.info.options.worktreesEnabled === false
      ? "已通过 --no-worktrees 禁用工作树切换"
      : list.length === 0
        ? "没有可用的工作树"
        : "只有一个工作树";

  closeWtMenu();
  els.wtMenu.replaceChildren();

  for (const worktree of list) {
    const option = el("button", "wt-option");
    option.type = "button";
    option.setAttribute("role", "option");
    option.setAttribute("aria-selected", String(worktree.id === state.worktreeId));
    option.disabled = worktree.available === false;
    if (worktree.path) option.title = worktree.path;

    const check = el("span", "wt-check");
    check.setAttribute("aria-hidden", "true");
    check.innerHTML = worktree.id === state.worktreeId ? iconInner("check") : "";

    const body = el("span", "wt-option-body");
    const label = el("span", "wt-option-label");
    label.textContent = worktree.label || `工作树 ${worktree.id}`;
    body.append(label);

    const metaParts = [];
    if (worktree.isCurrent) metaParts.push("当前目录");
    if (worktree.branch && worktree.branch !== worktree.label) {
      metaParts.push(`分支 ${worktree.branch}`);
    }
    if (worktree.head) metaParts.push(worktree.head);
    if (worktree.available === false) metaParts.push("不可用");
    if (metaParts.length) {
      const meta = el("span", "wt-option-meta");
      meta.textContent = metaParts.join(" · ");
      body.append(meta);
    }

    option.append(check, body);
    option.addEventListener("click", () => {
      closeWtMenu();
      if (worktree.id !== state.worktreeId) {
        selectWorktree(worktree.id, { path: state.currentPath });
      } else {
        els.wtButton.focus();
      }
    });
    els.wtMenu.append(option);
  }
  refreshIcons();
}

function toggleWtMenu(force) {
  if (els.wtButton.disabled) return;
  const open = typeof force === "boolean" ? force : els.wtMenu.hidden;
  els.wtMenu.hidden = !open;
  els.wtButton.setAttribute("aria-expanded", String(open));
  if (open) {
    const first = els.wtMenu.querySelector(".wt-option:not(:disabled)");
    if (first) first.focus();
  }
}

function closeWtMenu() {
  if (!els.wtMenu) return;
  els.wtMenu.hidden = true;
  if (els.wtButton) els.wtButton.setAttribute("aria-expanded", "false");
}

function onWtMenuKeydown(event) {
  const options = Array.from(els.wtMenu.querySelectorAll(".wt-option:not(:disabled)"));
  if (!options.length) return;
  const index = options.indexOf(document.activeElement);

  if (event.key === "ArrowDown") {
    event.preventDefault();
    (options[index + 1] || options[0]).focus();
  } else if (event.key === "ArrowUp") {
    event.preventDefault();
    (options[index - 1] || options[options.length - 1]).focus();
  } else if (event.key === "Home") {
    event.preventDefault();
    options[0].focus();
  } else if (event.key === "End") {
    event.preventDefault();
    options[options.length - 1].focus();
  } else if (event.key === "Escape") {
    event.preventDefault();
    closeWtMenu();
    els.wtButton.focus();
  }
}

async function selectWorktree(id, options = {}) {
  if (id !== state.worktreeId) saveCurrentScroll();
  if (id === state.worktreeId) {
    if (options.path) {
      await openDoc(options.path, {
        fromHistory: options.fromHistory,
        view: options.view,
        commit: options.commit,
      });
    }
    return;
  }
  state.loadedWorktreeId = null;
  await loadWorktree(id, options);
}

/* ==========================================================================
   目录树
   ========================================================================== */

function getExpanded() {
  let set = expandedByWorktree.get(state.worktreeId);
  if (!set) {
    set = new Set();
    expandedByWorktree.set(state.worktreeId, set);
  }
  return set;
}

function expandAncestors(path) {
  const parts = String(path).split("/").filter(Boolean);
  parts.pop(); // 去掉文件名
  const set = getExpanded();
  let prefix = "";
  for (const segment of parts) {
    prefix = prefix ? `${prefix}/${segment}` : segment;
    set.add(prefix);
  }
}

function selfMatches(node, query) {
  if (!query) return true;
  return normalize(node.name).includes(query) || normalize(node.path).includes(query);
}

function subtreeMatches(node, query) {
  if (selfMatches(node, query)) return true;
  if (node.type === "dir" && Array.isArray(node.children)) {
    return node.children.some((child) => subtreeMatches(child, query));
  }
  return false;
}

function createTreeItem(node, query, counter, force) {
  if (!node) return null;
  if (query && !force && !subtreeMatches(node, query)) return null;

  const li = el("li", "tree-item");
  const selfHit = Boolean(query) && selfMatches(node, query);

  if (node.type === "dir") {
    const path = node.path || "";
    const expanded = Boolean(query) || getExpanded().has(path);

    const button = el("button", "tree-toggle");
    button.type = "button";
    button.setAttribute("aria-expanded", String(expanded));
    if (path) button.title = path;

    const chevron = el("span", "tree-chevron");
    chevron.setAttribute("aria-hidden", "true");
    chevron.innerHTML = iconInner("chevron-right");

    const name = el("span", "tree-name");
    name.textContent = node.name || path;

    button.append(chevron, name);
    if (Number.isFinite(node.count)) {
      const count = el("span", "tree-count");
      count.textContent = String(node.count);
      button.append(count);
    }

    const children = el("ul", "tree-children");
    children.hidden = !expanded;
    const forceChildren = force || selfHit;
    for (const child of Array.isArray(node.children) ? node.children : []) {
      const childItem = createTreeItem(child, query, counter, forceChildren);
      if (childItem) children.append(childItem);
    }

    button.addEventListener("click", () => {
      const open = button.getAttribute("aria-expanded") === "true";
      const set = getExpanded();
      if (open) set.delete(path);
      else set.add(path);
      button.setAttribute("aria-expanded", String(!open));
      children.hidden = open;
    });

    li.append(button, children);
  } else {
    counter.files += 1;
    const button = el("button", "tree-file");
    button.type = "button";
    if (node.path) button.title = node.path;
    if (state.currentPath && node.path === state.currentPath) {
      button.classList.add("active");
      button.setAttribute("aria-current", "page");
    }

    const dot = el("span", "file-dot");
    dot.setAttribute("aria-hidden", "true");

    const name = el("span", "tree-name");
    name.textContent = node.name || filenameOf(node.path);

    button.append(dot, name);
    button.addEventListener("click", () => {
      closeSidebar();
      openDoc(node.path);
    });
    li.append(button);
  }

  return li;
}

function countFiles(nodes) {
  let total = 0;
  for (const node of Array.isArray(nodes) ? nodes : []) {
    if (node.type === "dir") total += countFiles(node.children);
    else total += 1;
  }
  return total;
}

function updateTreeTotal() {
  if (!els.treeCount) return;
  const total = countFiles(state.tree);
  els.treeCount.textContent = total ? `${total} 篇` : "";
}

function renderTree() {
  if (!els.tree) return;
  const scrollTop = els.tree.scrollTop || 0;
  els.tree.replaceChildren();
  updateTreeTotal();

  if (!Array.isArray(state.tree) || state.tree.length === 0) {
    els.tree.append(treeMessage("未找到 Markdown 文件"));
    return;
  }

  const query = normalize((state.filter || "").trim());
  const counter = { files: 0 };
  const root = el("ul", "tree-root");

  for (const node of state.tree) {
    const item = createTreeItem(node, query, counter, false);
    if (item) root.append(item);
  }

  if (!root.children.length) {
    els.tree.append(treeMessage(query ? "未找到匹配的文件" : "未找到 Markdown 文件"));
  } else {
    els.tree.append(root);
  }

  els.tree.scrollTop = scrollTop;
  refreshIcons();
}

/** 收集树里所有目录路径。 */
function collectDirPaths(nodes, out) {
  for (const node of Array.isArray(nodes) ? nodes : []) {
    if (node.type === "dir") {
      if (node.path) out.push(node.path);
      collectDirPaths(node.children, out);
    }
  }
  return out;
}

/** 全展开左侧目录。 */
function expandAllDirs() {
  const set = getExpanded();
  for (const path of collectDirPaths(state.tree, [])) set.add(path);
  if (els.filter) els.filter.value = "";
  state.filter = "";
  renderTree();
}

/** 全收起左侧目录。 */
function collapseAllDirs() {
  getExpanded().clear();
  if (els.filter) els.filter.value = "";
  state.filter = "";
  renderTree();
}

/** 定位到当前文档（确保祖先展开并把活动项滚入侧栏可视区）。 */
function locateCurrentDoc() {
  if (!state.currentPath) return;
  expandAncestors(state.currentPath);
  renderTree();
  const active = els.tree ? els.tree.querySelector(".tree-file.active") : null;
  if (active && active.scrollIntoView) {
    active.scrollIntoView({ block: "nearest" });
  }
}

function treeMessage(text) {
  const p = el("p", "tree-message");
  p.textContent = text;
  return p;
}

function showTreeLoading() {
  els.tree.replaceChildren(treeMessage("正在加载目录…"));
  if (els.treeCount) els.treeCount.textContent = "";
}

function firstMarkdown(nodes) {
  for (const node of Array.isArray(nodes) ? nodes : []) {
    if (node.type === "file" && MD_RE.test(node.name || node.path || "")) return node.path;
    if (node.type === "dir") {
      const found = firstMarkdown(node.children);
      if (found) return found;
    }
  }
  return null;
}

function pickDefaultPath(nodes) {
  const list = Array.isArray(nodes) ? nodes : [];
  const readme = list.find(
    (node) => node.type === "file" && normalize(node.name) === "readme.md"
  );
  if (readme) return readme.path;
  return firstMarkdown(list);
}

function fileExists(nodes, path) {
  for (const node of Array.isArray(nodes) ? nodes : []) {
    if (node.type === "file" && node.path === path) return true;
    if (node.type === "dir" && fileExists(node.children, path)) return true;
  }
  return false;
}

/* ==========================================================================
   URL 路由（?wt=<id>&path=<相对路径>）
   ========================================================================== */

function decodePath(p) {
  return String(p).split("/").map(safeDecode).join("/");
}

function encodePath(p) {
  return String(p).split("/").map(encodeURIComponent).join("/");
}

/**
 * 从地址栏解析当前路由：
 * - 多工作树：/w/<id>/<相对路径>；单工作树：/<相对路径>
 * - 查询参数：?view=diff|history（默认预览不带）；history 下 &commit=<sha>
 */
function readRoute() {
  if (STATIC) {
    // 静态托管：路由走查询参数 ?doc=<encodeURIComponent(path)>，不用 hash
    //（正文/TOC 锚点占用 #id，避免冲突）。
    const params = new URLSearchParams(window.location.search || "");
    const raw = params.get("doc");
    return { wt: 0, path: raw ? raw : null, view: "preview", commit: null };
  }
  try {
    const pathname = window.location.pathname || "/";
    const params = new URLSearchParams(window.location.search || "");
    let wt = null;
    let path = null;
    const withWt = pathname.match(/^\/w\/(\d+)(?:\/(.*))?$/);
    if (withWt) {
      wt = Number(withWt[1]);
      path = withWt[2] ? decodePath(withWt[2]) : null;
    } else {
      const bare = pathname.replace(/^\/+/, "");
      if (bare && MD_RE.test(decodePath(bare))) path = decodePath(bare);
    }
    const rawView = params.get("view");
    const view = rawView === "diff" || rawView === "history" ? rawView : "preview";
    const commit = view === "history" ? params.get("commit") || null : null;
    return { wt, path, view, commit };
  } catch (err) {
    return { wt: null, path: null, view: "preview", commit: null };
  }
}

/** 依据当前视图状态拼出地址栏 URL（含查询参数）。 */
function buildRouteUrl(worktreeId, path, viewMode, commit) {
  const worktrees = state.info && Array.isArray(state.info.worktrees) ? state.info.worktrees : [];
  const multi = worktrees.length > 1;
  const prefix = multi ? `/w/${worktreeId}/` : "/";
  const base = prefix + encodePath(path);
  const params = new URLSearchParams();
  if (viewMode === "diff") {
    params.set("view", "diff");
  } else if (viewMode === "history") {
    params.set("view", "history");
    if (commit) params.set("commit", commit);
  }
  const qs = params.toString();
  return qs ? `${base}?${qs}` : base;
}

/**
 * 把当前文档与视图写回地址栏（push 或 replace）。
 * 单工作树用 /<路径>；多工作树用 /w/<id>/<路径>，避免相同相对路径冲突。
 */
function writeRoute(worktreeId, path, replace, viewMode, commit) {
  if (STATIC) {
    // 静态托管：文档路径写入当前 pathname + ?doc=，保持 pathname 不变、不写 hash。
    if (!path) return;
    try {
      const next = window.location.pathname + "?doc=" + encodeURIComponent(path);
      const current = (window.location.pathname || "/") + (window.location.search || "");
      if (next === current) return;
      const method = replace ? "replaceState" : "pushState";
      window.history[method]({ wt: 0, path, view: "preview", commit: null }, "", next);
    } catch (err) {
      /* 忽略 history 不可用的场景 */
    }
    return;
  }
  if (worktreeId === null || worktreeId === undefined || !path) return;
  try {
    const next = buildRouteUrl(worktreeId, path, viewMode || "preview", commit || null);
    const current = (window.location.pathname || "/") + (window.location.search || "");
    if (next === current) return;
    const method = replace ? "replaceState" : "pushState";
    window.history[method]({ wt: worktreeId, path, view: viewMode || "preview", commit: commit || null }, "", next);
  } catch (err) {
    /* 忽略 history 不可用的场景 */
  }
}

/** openDoc 后同步地址栏：首次用 replace，后续用 push。 */
function updateRouteFor(path) {
  const replace = !firstRouteWritten;
  firstRouteWritten = true;
  writeRoute(state.worktreeId, path, replace, state.viewMode, state.selectedCommit);
}

/** 依据当前 state 同步地址栏（视图切换 / 选中提交时用 push）。 */
function syncRoute(replace) {
  if (!state.currentPath) return;
  writeRoute(state.worktreeId, state.currentPath, Boolean(replace), state.viewMode, state.selectedCommit);
}

function safeDecode(value) {
  try {
    return decodeURIComponent(value);
  } catch (err) {
    return value;
  }
}

/** 规范化相对路径：去掉 . / ..，返回 POSIX 形式。 */
function normalizeRelPath(input) {
  const out = [];
  for (const seg of String(input).split("/")) {
    if (!seg || seg === ".") continue;
    if (seg === "..") {
      out.pop();
      continue;
    }
    out.push(seg);
  }
  return out.join("/");
}

/** 把文档内相对链接解析为工作树内的 Markdown 路径（非 md 返回 null）。 */
function resolveDocLink(href) {
  let target = String(href || "").split("#")[0].split("?")[0];
  if (!target) return null;
  target = target.split("/").map(safeDecode).join("/");
  let path;
  if (target.startsWith("/")) {
    path = target.replace(/^\/+/, "");
  } else {
    const baseDir = (state.currentPath || "").split("/").slice(0, -1).join("/");
    path = baseDir ? `${baseDir}/${target}` : target;
  }
  path = normalizeRelPath(path);
  if (!path || !MD_RE.test(path)) return null;
  return path;
}

function scrollToAnchor(fragment) {
  if (!fragment) return;
  const id = safeDecode(fragment);
  const target = document.getElementById(id);
  if (target && els.docBody && els.docBody.contains(target)) {
    target.scrollIntoView({ behavior: "smooth", block: "start" });
  }
}

/** 正文链接点击：本地 .md 链接改为站内跳转，避免整页请求 404。 */
function onDocLinkClick(event) {
  if (event.defaultPrevented || event.button !== 0) return;
  if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
  const anchor = event.target.closest ? event.target.closest("a") : null;
  if (!anchor || !els.docBody.contains(anchor)) return;

  const href = anchor.getAttribute("href");
  if (!href) return;
  // 纯页内锚点交给浏览器。
  if (href.startsWith("#")) return;
  // 带协议（http/https/mailto 等）保持默认。
  if (/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(href)) return;

  const hashIndex = href.indexOf("#");
  const fragment = hashIndex === -1 ? "" : href.slice(hashIndex + 1);
  const path = resolveDocLink(href);
  if (!path) return; // 非 Markdown 本地链接，保持默认

  event.preventDefault();
  if (path === state.currentPath) {
    scrollToAnchor(fragment);
    return;
  }
  openDoc(path).then(() => {
    if (fragment) window.setTimeout(() => scrollToAnchor(fragment), 80);
  });
}

/** 浏览器前进/后退：按地址栏路由恢复工作树、文档与视图。 */
async function onPopState() {
  const route = readRoute();
  state.viewMode = route.view;
  state.selectedCommit = route.commit;
  if (route.wt !== null && route.wt !== state.worktreeId) {
    await selectWorktree(route.wt, {
      path: route.path,
      fromHistory: true,
      view: route.view,
      commit: route.commit,
    });
    return;
  }
  if (route.path) {
    await openDoc(route.path, { fromHistory: true, view: route.view, commit: route.commit });
  }
}

/* ==========================================================================
   文档
   ========================================================================== */

async function loadWorktree(id, options = {}) {
  const opts = options || {};
  state.worktreeId = id;
  state.currentPath = null;
  state.doc = null;
  state.tree = [];
  state.filter = "";
  if (els.filter) els.filter.value = "";

  showTreeLoading();
  showDocLoading();
  renderWorktreeSelector();

  try {
    const result = await api(`/api/tree?wt=${encodeURIComponent(id)}`);
    if (state.worktreeId !== id) return;

    state.tree = result && Array.isArray(result.tree) ? result.tree : [];
    state.treeRoot = result && typeof result.root === "string" ? result.root : "";
    state.loadedWorktreeId = id;
    renderTree();

    if (!state.tree.length) {
      showEmptyDoc();
      return;
    }

    let path = null;
    if (opts.path && fileExists(state.tree, opts.path)) path = opts.path;
    if (!path) {
      const saved = selectedByWorktree.get(id);
      path = saved && fileExists(state.tree, saved) ? saved : pickDefaultPath(state.tree);
    }
    if (!path) {
      showEmptyDoc();
      return;
    }
    await openDoc(path, {
      fromHistory: opts.fromHistory,
      view: opts.view,
      commit: opts.commit,
    });
  } catch (err) {
    if (state.worktreeId !== id) return;
    els.tree.replaceChildren(treeMessage("无法加载目录"));
    showDocError(err, { title: "无法加载工作树", onRetry: () => loadWorktree(id) });
  }
}

async function openDoc(path, options = {}) {
  const opts = options || {};
  if (!path) return;
  const worktreeId = state.worktreeId;
  if (worktreeId == null) return;

  if (VIEW_MODES.includes(opts.view)) state.viewMode = opts.view;
  state.selectedCommit = opts.commit != null ? opts.commit : null;

  saveCurrentScroll();
  state.currentPath = path;
  selectedByWorktree.set(worktreeId, path);
  expandAncestors(path);
  renderTree();

  const seq = ++docSeq;
  showDocLoading();

  try {
    const doc = await api(
      `/api/doc?wt=${encodeURIComponent(worktreeId)}&path=${encodeURIComponent(path)}`
    );
    if (seq !== docSeq) return;
    if (state.worktreeId !== worktreeId || state.currentPath !== path) return;
    state.doc = doc;
    const savedScroll = readSavedScroll(worktreeId, path);
    renderDoc(doc, savedScroll == null ? undefined : savedScroll);
    applyViewData();
    // 静态托管首屏深链：文档渲染后按 URL 锚点（#id）滚动到对应小节。
    if (STATIC && window.location.hash) {
      const fragment = window.location.hash.slice(1);
      window.setTimeout(() => scrollToAnchor(fragment), 80);
    }
    if (!opts.fromHistory) updateRouteFor(path);
  } catch (err) {
    if (seq !== docSeq) return;
    showDocError(err);
  }
}

function topbarHeight() {
  const bar = document.querySelector(".topbar");
  return bar ? Math.round(bar.getBoundingClientRect().height) : 58;
}

function syncTopbarHeightVar() {
  document.documentElement.style.setProperty("--topbar-h", `${topbarHeight()}px`);
}

function scrollKey(worktreeId, path) {
  return `mdview:scroll:v1:${worktreeId}:${encodeURIComponent(path)}`;
}

function readSavedScroll(worktreeId, path) {
  if (worktreeId == null || !path) return null;
  try {
    const raw = window.sessionStorage.getItem(scrollKey(worktreeId, path));
    if (raw == null) return null;
    const n = Number(raw);
    return Number.isFinite(n) ? n : null;
  } catch (err) {
    return null;
  }
}

function saveCurrentScroll() {
  const path = state.currentPath;
  if (!path || state.worktreeId == null) return;
  try {
    window.sessionStorage.setItem(scrollKey(state.worktreeId, path), String(Math.round(window.scrollY)));
  } catch (err) {
    /* 隐私模式等忽略 */
  }
}

let scrollSavePending = false;
function scheduleSaveCurrentScroll() {
  if (scrollSavePending) return;
  scrollSavePending = true;
  window.requestAnimationFrame(() => {
    scrollSavePending = false;
    saveCurrentScroll();
  });
}

function scrollToSaved(target) {
  if (!Number.isFinite(target) || target <= 0) {
    window.scrollTo(0, 0);
    return;
  }
  let tries = 0;
  const attempt = () => {
    window.scrollTo(0, target);
    tries += 1;
    if (tries < 6 && Math.abs(window.scrollY - target) > 2) {
      window.setTimeout(attempt, 60);
    }
  };
  window.requestAnimationFrame(attempt);
}

async function reloadCurrentDoc() {
  const path = state.currentPath;
  const worktreeId = state.worktreeId;
  if (!path || worktreeId == null) return;

  const seq = ++docSeq;
  const scrollTop = window.scrollY || (document.scrollingElement ? document.scrollingElement.scrollTop : 0);
  try {
    const doc = await api(
      `/api/doc?wt=${encodeURIComponent(worktreeId)}&path=${encodeURIComponent(path)}`
    );
    if (seq !== docSeq) return;
    if (state.worktreeId !== worktreeId || state.currentPath !== path) return;
    state.doc = doc;
    renderDoc(doc, scrollTop);
  } catch (err) {
    console.warn("[mdview] 热重载文档失败：", err);
  }
}

function renderDoc(doc, scrollTop) {
  const title = doc && doc.title ? doc.title : filenameOf(doc && doc.path);
  const appTitle = (state.info && state.info.title) || "mdview";

  els.docTitle.textContent = title;
  document.title = `${title} · ${appTitle}`;

  renderFrontmatter(doc);
  els.docBody.innerHTML = doc && typeof doc.html === "string" ? doc.html : "";

  stripDuplicateTitle(title);
  makeImagesLazy();
  enhanceCodeBlocks();
  refreshMermaid();
  renderToc(doc && Array.isArray(doc.toc) ? doc.toc : [], doc ? doc.path : "", els.docBody);
  showDoc();
  applyViewChrome();

  if (typeof scrollTop === "number") {
    scrollToSaved(scrollTop);
  } else {
    window.scrollTo(0, 0);
  }
}

/* ---------- 文档状态 ---------- */

function showDoc() {
  els.doc.hidden = false;
  els.docState.hidden = true;
  els.docState.removeAttribute("aria-busy");
  els.docState.replaceChildren();
}

function showDocLoading() {
  els.doc.hidden = true;
  els.docState.hidden = false;
  els.docState.className = "doc-state is-loading";
  els.docState.setAttribute("aria-busy", "true");

  const skeleton = el("div", "skeleton");
  skeleton.setAttribute("aria-hidden", "true");
  skeleton.append(
    el("div", "sk-line sk-title"),
    el("div", "sk-line sk-w-90"),
    el("div", "sk-line sk-w-75"),
    el("div", "sk-block"),
    el("div", "sk-line sk-w-90"),
    el("div", "sk-line sk-w-60")
  );

  const note = el("p", "sr-only");
  note.textContent = "正在加载文档…";
  els.docState.replaceChildren(skeleton, note);
}

function showEmptyDoc(message, detail) {
  els.doc.hidden = true;
  els.docState.hidden = false;
  els.docState.className = "doc-state";
  els.docState.removeAttribute("aria-busy");

  const box = el("div", "state-box state-empty");
  const icon = el("div", "state-icon");
  icon.setAttribute("aria-hidden", "true");
  icon.innerHTML = iconInner("file");

  const title = el("h2", "state-title");
  title.textContent = message || "未找到 Markdown 文件";

  const text = el("p", "state-text");
  text.textContent = detail || "当前工作树中没有找到 Markdown 文件。";

  box.append(icon, title, text);
  els.docState.replaceChildren(box);
  refreshIcons();

  els.docTitle.textContent = "";
  document.title = (state.info && state.info.title) || "mdview";
  renderFrontmatter(null);
  renderToc([], "");
}

function showDocError(err, options) {
  const opts = options || {};
  els.doc.hidden = true;
  els.docState.hidden = false;
  els.docState.className = "doc-state is-error";
  els.docState.removeAttribute("aria-busy");

  const box = el("div", "state-box state-error");
  box.setAttribute("role", "alert");

  const icon = el("div", "state-icon");
  icon.setAttribute("aria-hidden", "true");
  icon.innerHTML = iconInner("triangle-alert");

  const title = el("h2", "state-title");
  title.textContent = opts.title || "无法加载文档";

  const text = el("p", "state-text");
  text.textContent = (err && err.message) || "未知错误";

  box.append(icon, title, text);

  const path = opts.path || state.currentPath;
  if (path) {
    const hint = el("p", "state-hint");
    hint.textContent = `路径：${path}`;
    box.append(hint);
  }

  const retry = el("button", "state-retry");
  retry.type = "button";
  retry.textContent = "重试";
  retry.addEventListener("click", () => {
    if (typeof opts.onRetry === "function") {
      opts.onRetry();
    } else if (state.currentPath) {
      openDoc(state.currentPath);
    } else {
      loadInfo({ initial: true }).catch(showFatal);
    }
  });
  box.append(retry);

  els.docState.replaceChildren(box);
  refreshIcons();
}

function showFatal(err) {
  showDocError(err, { title: "无法连接服务", onRetry: () => window.location.reload() });
  els.tree.replaceChildren(treeMessage("无法加载目录"));
  if (els.treeCount) els.treeCount.textContent = "";
  if (els.wtLabel) els.wtLabel.textContent = "不可用";
  if (els.wtBadge) els.wtBadge.textContent = "0";
  if (els.wtButton) els.wtButton.disabled = true;
}

/* ==========================================================================
   视图切换 / 未提交变更 diff / Git 历史
   ========================================================================== */

/** 刷新三个视图按钮的 aria-pressed 与高亮。 */
function updateViewTabs() {
  if (!els.viewTabs) return;
  for (const btn of els.viewTabs) {
    const active = btn.dataset.view === state.viewMode;
    btn.setAttribute("aria-pressed", String(active));
    btn.classList.toggle("is-active", active);
  }
}

/** 依据 viewMode 切换预览 / diff / 历史面板的显示。 */
function applyViewChrome() {
  const preview = state.viewMode === "preview";
  if (els.docHead) els.docHead.hidden = !preview;
  if (els.frontmatter) els.frontmatter.hidden = !preview;
  if (els.docBody) els.docBody.hidden = !preview;
  if (els.diffPanel) els.diffPanel.hidden = state.viewMode !== "diff";
  if (els.historyPanel) els.historyPanel.hidden = state.viewMode !== "history";
  if (els.viewSwitch) els.viewSwitch.hidden = false;
  // 预览模式清空顶部上下文；diff / 历史模式由各自加载流程填充，避免热重载时误清。
  if (preview) clearOpContext();
  updateViewTabs();
}

/** 渲染当前视图所需的数据（预览无需额外请求）。 */
function applyViewData() {
  applyViewChrome();
  if (state.viewMode === "diff") loadDiff();
  else if (state.viewMode === "history") loadHistory({ commit: state.selectedCommit });
}

/** 用户点击视图按钮。 */
function switchView(mode) {
  if (!VIEW_MODES.includes(mode) || !state.currentPath) return;
  if (state.viewMode === mode) return;
  state.viewMode = mode;
  if (mode !== "history") state.selectedCommit = null;
  applyViewChrome();
  clearOpContext();
  if (mode === "diff") loadDiff();
  else if (mode === "history") loadHistory({ commit: state.selectedCommit });
  else if (mode === "preview") {
    const doc = state.doc;
    renderToc(doc && Array.isArray(doc.toc) ? doc.toc : [], state.currentPath, els.docBody);
  }
  syncRoute(false);
}

/** 视图切换工具条的键盘操作（左右方向键 / Home / End）。 */
function onViewSwitchKeydown(event) {
  if (!els.viewTabs || !els.viewTabs.length) return;
  const keys = ["ArrowLeft", "ArrowRight", "Home", "End"];
  if (!keys.includes(event.key)) return;
  const index = els.viewTabs.indexOf(document.activeElement);
  if (index === -1) return;
  event.preventDefault();
  const last = els.viewTabs.length - 1;
  let next;
  if (event.key === "Home") next = 0;
  else if (event.key === "End") next = last;
  else if (event.key === "ArrowLeft") next = (index - 1 + els.viewTabs.length) % els.viewTabs.length;
  else next = (index + 1) % els.viewTabs.length;
  els.viewTabs[next].focus();
  switchView(els.viewTabs[next].dataset.view);
}

/* ---------- 面板通用状态 ---------- */

function panelBox(kind, title, text, opts = {}) {
  const box = el("div", `state-box state-${kind}`);
  if (kind === "error") box.setAttribute("role", "alert");
  const icon = el("div", "state-icon");
  icon.setAttribute("aria-hidden", "true");
  icon.innerHTML = iconInner(kind === "error" ? "triangle-alert" : "file");
  const heading = el("h2", "state-title");
  heading.textContent = title || "";
  box.append(icon, heading);
  if (text) {
    const p = el("p", "state-text");
    p.textContent = text;
    box.append(p);
  }
  if (opts.hint) {
    const hint = el("p", "state-hint");
    hint.textContent = opts.hint;
    box.append(hint);
  }
  if (typeof opts.onRetry === "function") {
    const retry = el("button", "state-retry");
    retry.type = "button";
    retry.textContent = "重试";
    retry.addEventListener("click", opts.onRetry);
    box.append(retry);
  }
  return box;
}

function panelMessage(container, opts) {
  if (!container) return;
  container.replaceChildren(panelBox(opts.kind || "empty", opts.title, opts.text, opts));
  refreshIcons();
}

/** 页面内整体居中的纯文本提示（无卡片边框/底色，用于「无未提交变更」等）。 */
function centeredNotice(title, text) {
  const wrap = el("div", "panel-centered");
  if (title) {
    const heading = el("p", "panel-centered-title");
    heading.textContent = title;
    wrap.append(heading);
  }
  if (text) {
    const body = el("p", "panel-centered-text");
    body.textContent = text;
    wrap.append(body);
  }
  return wrap;
}

function panelLoading(container, message) {
  if (!container) return;
  container.replaceChildren();
  const wrap = el("div", "panel-loading");
  wrap.setAttribute("aria-busy", "true");
  const skeleton = el("div", "skeleton");
  skeleton.setAttribute("aria-hidden", "true");
  skeleton.append(
    el("div", "sk-line sk-w-90"),
    el("div", "sk-line sk-w-75"),
    el("div", "sk-block"),
    el("div", "sk-line sk-w-60")
  );
  const note = el("p", "sr-only");
  note.textContent = message || "正在加载…";
  wrap.append(skeleton, note);
  container.append(wrap);
}

function noticeEl(text) {
  const p = el("p", "panel-notice");
  p.textContent = text;
  return p;
}

/* ---------- HTML 内联 diff（按块类型对齐 + 块内变化词强高亮） ---------- */
/*
 * 后端（/api/diff、/api/commit-diff）返回旧 / 新版本各自「渲染并清洗后的 HTML」。
 * 前端把两份 HTML 拆成顶层块做 LCS；每个变更区按 TAGNAME 对齐成若干单元，每个单元
 * 输出「删除块（软红底）+ 新增块（软绿底）」。块内再对纯文本块的成对内容做词级 LCS，
 * 把被删 / 被改的词用强红、被增 / 被改的词用强绿高亮（加粗、无删除线），形成
 * 「软块底 + 强词底」的层级；未变的词保持普通以提供上下文。
 */

/** 把一段 HTML 拆成顶层块元素数组（用于分离解析，不污染主文档）。 */
function parseHtmlBlocks(html) {
  const holder = document.createElement("div");
  holder.innerHTML = html == null ? "" : String(html);
  return Array.prototype.slice.call(holder.children);
}

/**
 * 块签名：规范化 outerHTML，用于 LCS 判定两块是否等价。
 * - 普通块：去首尾空白、压缩连续空白；
 * - <pre> 内空白有语义，保留原样，避免把不同的代码块误判为相等。
 */
function blockSignature(node) {
  if (!node) return "";
  const tag = (node.tagName || "").toUpperCase();
  const html = node.outerHTML || "";
  if (tag === "PRE") return "PRE\u0000" + html;
  return html.replace(/\s+/g, " ").trim();
}

/** 可下沉到子项递归比较的容器类块。 */
const CONTAINER_TAGS = new Set([
  "UL",
  "OL",
  "DL",
  "TABLE",
  "THEAD",
  "TBODY",
  "TFOOT",
  "TR",
  "BLOCKQUOTE",
]);

/** 可做词级内联高亮的纯文本块标签（且需只含文本、无子元素）。 */
const TOKEN_TAGS = new Set(["P", "H1", "H2", "H3", "H4", "H5", "H6", "LI", "TD", "TH"]);

/**
 * 经典 LCS 差异（对任意可比较序列通用）。
 * 输入两串签名，输出按序的 {type:"eq"|"del"|"add", oldIndex?, newIndex?} 操作。
 */
function lcsSequenceOps(oldSeq, newSeq) {
  const n = oldSeq.length;
  const m = newSeq.length;
  const dp = [];
  for (let i = 0; i <= n; i += 1) dp.push(new Uint32Array(m + 1));
  for (let i = n - 1; i >= 0; i -= 1) {
    for (let j = m - 1; j >= 0; j -= 1) {
      if (oldSeq[i] === newSeq[j]) dp[i][j] = dp[i + 1][j + 1] + 1;
      else dp[i][j] = Math.max(dp[i + 1][j], dp[i][j + 1]);
    }
  }
  const ops = [];
  let i = 0;
  let j = 0;
  while (i < n && j < m) {
    if (oldSeq[i] === newSeq[j]) {
      ops.push({ type: "eq", oldIndex: i, newIndex: j });
      i += 1;
      j += 1;
    } else if (dp[i + 1][j] >= dp[i][j + 1]) {
      ops.push({ type: "del", oldIndex: i });
      i += 1;
    } else {
      ops.push({ type: "add", newIndex: j });
      j += 1;
    }
  }
  while (i < n) {
    ops.push({ type: "del", oldIndex: i });
    i += 1;
  }
  while (j < m) {
    ops.push({ type: "add", newIndex: j });
    j += 1;
  }
  return ops;
}

/**
 * 以「相等块」为锚点把操作序列切成组：
 * 相等组单列；连续的非相等操作合为一个 change 组（即一个变更区）。
 */
function groupBlockOps(ops) {
  const groups = [];
  let k = 0;
  while (k < ops.length) {
    if (ops[k].type === "eq") {
      groups.push({ type: "eq", oldIndex: ops[k].oldIndex, newIndex: ops[k].newIndex });
      k += 1;
      continue;
    }
    const dels = [];
    const adds = [];
    while (k < ops.length && ops[k].type !== "eq") {
      if (ops[k].type === "del") dels.push(ops[k].oldIndex);
      else adds.push(ops[k].newIndex);
      k += 1;
    }
    groups.push({ type: "change", dels, adds });
  }
  return groups;
}

function tagOf(node) {
  return (node && node.tagName ? node.tagName : "").toUpperCase();
}

/** 去掉克隆块内的 id，避免同一页面出现重复 id。 */
function stripCloneIds(node) {
  if (!node) return;
  if (node.removeAttribute) node.removeAttribute("id");
  if (node.querySelectorAll) {
    node.querySelectorAll("[id]").forEach((child) => child.removeAttribute("id"));
  }
}

/** 深克隆（保留结构与属性），去 id。 */
/** 深克隆（保留结构与属性）。keepIds=true 时保留 id（新版内容需要锚点），否则去 id。 */
function cloneFull(node, keepIds) {
  const clone = node.cloneNode(true);
  if (!keepIds) stripCloneIds(clone);
  return clone;
}

/** 以空白与中日韩字符分字切分，保留分隔符，便于无损还原。 */
function tokenizeInline(text) {
  const tokens = [];
  const re =
    /(\s+|[\u2e80-\u9fff\u3000-\u303f\uf900-\ufaff\u3040-\u30ff\uac00-\ud7af]|[^\s\u2e80-\u9fff\u3000-\u303f\uf900-\ufaff\u3040-\u30ff\uac00-\ud7af]+)/g;
  let match;
  while ((match = re.exec(text)) !== null) {
    if (match[0]) tokens.push(match[0]);
  }
  return tokens;
}

/** 是否为可做词级高亮的「纯文本块」：指定标签且只含文本、无子元素。 */
function isPureTextBlock(node) {
  if (!node) return false;
  if (!TOKEN_TAGS.has(tagOf(node))) return false;
  if (node.children && node.children.length) return false;
  return (node.textContent || "").length > 0;
}

/**
 * 词级 LCS 生成某一侧的内容片段：
 * - side="del"：相等 token 正常文本，被删 token 用 diff-token-del 强红包裹；
 * - side="add"：相等 token 正常文本，新增 token 用 diff-token-add 强绿包裹。
 * 连续的同类 token 合并成「一个」span（避免逐字成块产生缝隙）。
 */
function buildTokenSideFragment(oldText, newText, side) {
  const oldTokens = tokenizeInline(oldText);
  const newTokens = tokenizeInline(newText);
  const ops = lcsSequenceOps(oldTokens, newTokens);
  const fragment = document.createDocumentFragment();
  const highlightClass = side === "del" ? "diff-token-del" : "diff-token-add";
  let highlight = "";
  let normal = "";
  const flushHighlight = () => {
    if (!highlight) return;
    const span = el("span", highlightClass);
    span.textContent = highlight;
    fragment.append(span);
    highlight = "";
  };
  const flushNormal = () => {
    if (!normal) return;
    fragment.append(document.createTextNode(normal));
    normal = "";
  };
  for (const op of ops) {
    if (op.type === "eq") {
      flushHighlight();
      normal += oldTokens[op.oldIndex];
    } else if (op.type === "del") {
      if (side === "del") {
        flushNormal();
        highlight += oldTokens[op.oldIndex];
      }
    } else if (op.type === "add" && side === "add") {
      flushNormal();
      highlight += newTokens[op.newIndex];
    }
  }
  flushHighlight();
  flushNormal();
  return fragment;
}

/** 行内元素签名：克隆去 id 后取 outerHTML 并压缩空白，作为该元素的比较键。 */
function inlineElSignature(node) {
  const clone = node.cloneNode(true);
  stripCloneIds(clone);
  return clone.outerHTML.replace(/\s+/g, " ").trim();
}

/**
 * 把一个块拆成内联 token 序列：
 * - 文本节点按 tokenizeInline 切成文本 token（{type:"text", text}）；
 * - 行内元素节点整体作为一个原子 token（{type:"el", el, sig}）。
 */
function buildInlineTokens(node) {
  const tokens = [];
  const kids = Array.prototype.slice.call(node.childNodes || []);
  for (const kid of kids) {
    if (kid.nodeType === 3) {
      for (const text of tokenizeInline(kid.textContent)) {
        tokens.push({ type: "text", text });
      }
    } else if (kid.nodeType === 1) {
      tokens.push({ type: "el", el: kid, sig: inlineElSignature(kid) });
    }
  }
  return tokens;
}

/**
 * 含行内标记的块做词级 LCS 高亮：文本 token 与元素 token 混合比较，
 * 相等 token 原样输出（元素去/留 id），差异 token 按侧加强高亮 class。
 * 连续文本 token 的 highlight 合并进一个 span，避免逐字成块产生缝隙。
 */
function buildInlineSideFragment(oldNode, newNode, side) {
  const oldTokens = buildInlineTokens(oldNode);
  const newTokens = buildInlineTokens(newNode);
  const tokKey = (tok) => (tok.type === "text" ? "T|" + tok.text : "E|" + tok.sig);
  const ops = lcsSequenceOps(oldTokens.map(tokKey), newTokens.map(tokKey));
  const fragment = document.createDocumentFragment();
  const highlightClass = side === "del" ? "diff-token-del" : "diff-token-add";
  const keepIds = side === "add";
  let highlight = "";
  const flushHighlight = () => {
    if (!highlight) return;
    const span = el("span", highlightClass);
    span.textContent = highlight;
    fragment.append(span);
    highlight = "";
  };
  const appendToken = (tok, highlighted) => {
    if (tok.type === "text") {
      if (highlighted) {
        highlight += tok.text;
      } else {
        flushHighlight();
        fragment.append(document.createTextNode(tok.text));
      }
    } else {
      flushHighlight();
      const clone = cloneFull(tok.el, keepIds);
      if (highlighted) clone.classList.add(highlightClass);
      fragment.append(clone);
    }
  };
  for (const op of ops) {
    if (op.type === "eq") {
      appendToken(side === "del" ? oldTokens[op.oldIndex] : newTokens[op.newIndex], false);
    } else if (op.type === "del") {
      if (side === "del") appendToken(oldTokens[op.oldIndex], true);
    } else if (op.type === "add") {
      if (side === "add") appendToken(newTokens[op.newIndex], true);
    }
  }
  flushHighlight();
  return fragment;
}

/**
 * 渲染成对单元某一侧：文本块走词级快路径；含行内标记的块做内联 token 级高亮并保留行内结构；
 * pre/img/hr/div 等非白名单块整块克隆不拆。
 */
function renderTokenSide(oldNode, newNode, side) {
  const source = side === "del" ? oldNode : newNode;
  if (!TOKEN_TAGS.has(tagOf(oldNode)) || !TOKEN_TAGS.has(tagOf(newNode))) {
    return cloneFull(source, side !== "del");
  }
  const clone = source.cloneNode(false);
  if (side === "del") stripCloneIds(clone);
  const fragment =
    isPureTextBlock(oldNode) && isPureTextBlock(newNode)
      ? buildTokenSideFragment(oldNode.textContent, newNode.textContent, side)
      : buildInlineSideFragment(oldNode, newNode, side);
  clone.appendChild(fragment);
  return clone;
}

/**
 * 把节点内每个文本节点包进一个强高亮 span（顶层单块：整块内容都算变化）。
 * 每个文本节点一个 span，不做逐字拆分，故无字间缝隙。keepIds 控制是否保留标题 id。
 * 仅空白（如块级之间的换行缩进）不包裹：否则在引用 / 列表等容器里会生成游离的行内
 * 高亮片段，渲染出多余的空行。
 */
function markAllText(node, className, keepIds) {
  const clone = node.cloneNode(true);
  if (!keepIds) stripCloneIds(clone);
  const wrap = (parent) => {
    const kids = Array.prototype.slice.call(parent.childNodes || []);
    for (const kid of kids) {
      if (kid.nodeType === 3) {
        const text = kid.textContent;
        if (!text || !text.trim()) continue;
        const span = el("span", className);
        span.textContent = text;
        parent.insertBefore(span, kid);
        parent.removeChild(kid);
      } else if (kid.nodeType === 1) {
        wrap(kid);
      }
    }
  };
  wrap(clone);
  return clone;
}

/** 整项标记（容器内纯新增 / 纯删除子项）：克隆后给元素本身加强高亮 class。 */
function markItemAll(node, className, keepIds) {
  const clone = cloneFull(node, keepIds);
  clone.classList.add(className);
  return clone;
}

/**
 * 按 TAGNAME 把一个变更区（已含被删 / 被增的节点序列）再对齐成若干独立单元：
 * - 同标签的 old / new 配成一对；配不上的 old → 单独删除，配不上的 new → 单独新增；
 * - 大致保持 old / new 先后顺序。
 */
function alignChangeUnits(oldNodes, newNodes) {
  const oldTags = oldNodes.map(tagOf);
  const newTags = newNodes.map(tagOf);
  const tagGroups = groupBlockOps(lcsSequenceOps(oldTags, newTags));
  const units = [];
  for (const g of tagGroups) {
    if (g.type === "eq") {
      units.push({ oldIndex: g.oldIndex, newIndex: g.newIndex });
      continue;
    }
    const oldIdxs = g.dels.slice();
    const newIdxs = g.adds.slice();
    const usedNew = new Set();
    const pairs = [];
    const singlesOld = [];
    for (const oi of oldIdxs) {
      const tag = oldTags[oi];
      let match = -1;
      for (const ni of newIdxs) {
        if (!usedNew.has(ni) && newTags[ni] === tag) {
          match = ni;
          break;
        }
      }
      if (match >= 0) {
        usedNew.add(match);
        pairs.push({ oldIndex: oi, newIndex: match });
      } else {
        singlesOld.push({ oldIndex: oi });
      }
    }
    const ordered = pairs.concat(singlesOld).sort((a, b) => a.oldIndex - b.oldIndex);
    units.push(...ordered);
    for (const ni of newIdxs) {
      if (!usedNew.has(ni)) units.push({ newIndex: ni });
    }
  }
  return units;
}

/**
 * 容器内逐项差异（用于容器对）：返回需放进旧 / 新容器克隆的子项。
 * - 不精简内容：相等子项在旧 / 新两侧各原样保留一份（旧侧去 id、新侧留 id），不丢弃，
 *   保证表格、列表、引用等结构完整呈现，仅真正变化的子项做高亮。
 * - 成对子项：同标签容器则递归；否则做词级高亮（含行内标记则令牌级高亮并保留行内结构）；
 * - 纯新增子项 → 整项 diff-token-add；纯删除子项 → 整项 diff-token-del。
 */
function diffSides(oldNodes, newNodes) {
  const oldList = Array.prototype.slice.call(oldNodes || []);
  const newList = Array.prototype.slice.call(newNodes || []);
  const groups = groupBlockOps(lcsSequenceOps(oldList.map(blockSignature), newList.map(blockSignature)));
  const delNodes = [];
  const addNodes = [];
  for (const group of groups) {
    if (group.type === "eq") {
      delNodes.push(cloneFull(oldList[group.oldIndex], false));
      addNodes.push(cloneFull(newList[group.newIndex], true));
      continue;
    }
    const groupOld = group.dels.map((index) => oldList[index]);
    const groupNew = group.adds.map((index) => newList[index]);
    for (const unit of alignChangeUnits(groupOld, groupNew)) {
      const oldNode = unit.oldIndex != null ? groupOld[unit.oldIndex] : null;
      const newNode = unit.newIndex != null ? groupNew[unit.newIndex] : null;
      if (oldNode && newNode) {
        if (tagOf(oldNode) === tagOf(newNode) && CONTAINER_TAGS.has(tagOf(oldNode))) {
          const sides = diffContainerSides(oldNode, newNode);
          if (sides.delEl) delNodes.push(sides.delEl);
          if (sides.addEl) addNodes.push(sides.addEl);
        } else {
          delNodes.push(renderTokenSide(oldNode, newNode, "del"));
          addNodes.push(renderTokenSide(oldNode, newNode, "add"));
        }
      } else if (oldNode) {
        delNodes.push(markItemAll(oldNode, "diff-token-del", false));
      } else if (newNode) {
        addNodes.push(markItemAll(newNode, "diff-token-add", true));
      }
    }
  }
  return { delNodes, addNodes };
}

/**
 * 同标签容器：浅克隆旧 / 新容器，把完整子项（含未变项）按序放入，仅变化子项高亮；
 * 两侧皆无变化则退回整块旧 / 新。不精简内容，保证结构完整。
 */
function diffContainerSides(oldContainer, newContainer) {
  const { delNodes, addNodes } = diffSides(oldContainer.children, newContainer.children);
  let delEl = null;
  let addEl = null;
  if (delNodes.length || addNodes.length) {
    if (delNodes.length) {
      delEl = oldContainer.cloneNode(false);
      stripCloneIds(delEl);
      delEl.append(...delNodes);
    }
    if (addNodes.length) {
      addEl = newContainer.cloneNode(false);
      // 新增侧保留 id，供右侧目录锚点跳转到“更改后的内容”。
      addEl.append(...addNodes);
    }
  } else {
    delEl = cloneFull(oldContainer, false);
    addEl = cloneFull(newContainer, true);
  }
  return { delEl, addEl };
}

/**
 * 输出一个对齐单元自己的块：pair → 先删除块后新增块（紧邻）；单 old → 仅删除块；
 * 单 new → 仅新增块。pair 时按纯文本做词级强高亮，单块时整块文本都算变化。
 */
function emitUnitBlocks(root, unit, oldNodes, newNodes, regionId) {
  const oldNode = unit.oldIndex != null ? oldNodes[unit.oldIndex] : null;
  const newNode = unit.newIndex != null ? newNodes[unit.newIndex] : null;
  const push = (kind, node) => {
    if (!node) return;
    const block = el("div", kind === "del" ? "diff-del-block" : "diff-add-block");
    block.setAttribute("data-diff-region", regionId);
    block.append(node);
    root.append(block);
  };
  if (oldNode && newNode) {
    if (tagOf(oldNode) === tagOf(newNode) && CONTAINER_TAGS.has(tagOf(oldNode))) {
      const sides = diffContainerSides(oldNode, newNode);
      if (sides.delEl) push("del", sides.delEl);
      if (sides.addEl) push("add", sides.addEl);
    } else {
      push("del", renderTokenSide(oldNode, newNode, "del"));
      push("add", renderTokenSide(oldNode, newNode, "add"));
    }
  } else if (oldNode) {
    push("del", markAllText(oldNode, "diff-token-del", false));
  } else if (newNode) {
    push("add", markAllText(newNode, "diff-token-add", true));
  }
}

/**
 * 收集变更导航锚点：每个对齐单元计 1 处（对应删除块 / 新增块组），
 * 取该单元在文档顺序中的第一个块（先删除块、后新增块）。
 */
function collectChangeAnchors(rootEl) {
  const anchors = [];
  const seenRegion = new Set();
  const walk = (node) => {
    for (const child of node.children) {
      if (!child || child.nodeType !== 1) continue;
      const region = child.getAttribute ? child.getAttribute("data-diff-region") : null;
      if (region != null && region !== "" && !seenRegion.has(region)) {
        seenRegion.add(region);
        anchors.push(child);
      }
      walk(child);
    }
  };
  walk(rootEl);
  return anchors;
}

/** 构建变更导航条（不插入 DOM）；锚点为各单元的第一个块（文档顺序）。 */
function buildDiffNav(rootEl) {
  if (!rootEl) return null;
  const anchors = collectChangeAnchors(rootEl);
  const total = anchors.length;
  const nav = el("div", "diff-nav");
  nav.setAttribute("role", "group");
  nav.setAttribute("aria-label", "变更导航");

  let index = total > 0 ? 0 : -1;
  const counter = el("span", "diff-nav-count");

  const prev = el("button", "diff-nav-btn");
  prev.type = "button";
  prev.setAttribute("aria-label", "上一处变更");
  prev.title = "上一处变更";
  prev.innerHTML = iconInner("chevron-left");

  const next = el("button", "diff-nav-btn");
  next.type = "button";
  next.setAttribute("aria-label", "下一处变更");
  next.title = "下一处变更";
  next.innerHTML = iconInner("chevron-right");

  const updateCounter = () => {
    counter.textContent = total > 0 ? `${index + 1}/${total}` : "N/A";
  };

  /** 设置当前项：切换高亮类并更新计数；scroll 为真时再把目标滚到视口中部。 */
  let activeRendered = false;
  const applyActive = (nextIndex, opts) => {
    if (!total) return;
    const doScroll = Boolean(opts && opts.scroll);
    const next = ((nextIndex % total) + total) % total;
    if (next === index && !doScroll && activeRendered) return;
    index = next;
    anchors.forEach((a) => a.classList.remove("diff-change-active"));
    const target = anchors[index];
    if (target) {
      target.classList.add("diff-change-active");
      if (doScroll && target.scrollIntoView) {
        target.scrollIntoView({ behavior: "smooth", block: "center" });
      }
    }
    activeRendered = true;
    updateCounter();
  };

  // 程序化平滑滚动的锁：滚动过程中 sync() 跳过，结束后再补一次同步，
  // 避免「点击平滑滚动」与「滚动联动」互相打架导致计数乱跳。
  let scrollLocked = false;
  let scrollUnlockTimer = 0;
  const unlockProgrammaticScroll = () => {
    if (!scrollLocked) return;
    scrollLocked = false;
    if (scrollUnlockTimer) {
      window.clearTimeout(scrollUnlockTimer);
      scrollUnlockTimer = 0;
    }
    if ("onscrollend" in window) window.removeEventListener("scrollend", unlockProgrammaticScroll);
    sync();
  };
  const lockProgrammaticScroll = () => {
    scrollLocked = true;
    if ("onscrollend" in window) {
      window.addEventListener("scrollend", unlockProgrammaticScroll, { once: true });
    }
    if (scrollUnlockTimer) window.clearTimeout(scrollUnlockTimer);
    scrollUnlockTimer = window.setTimeout(unlockProgrammaticScroll, 600);
  };

  /** 以视口中线为阅读线，按滚动位置同步当前项（只改高亮+计数，不滚动）。 */
  const sync = () => {
    if (!total || scrollLocked) return;
    const line = window.innerHeight * 0.5;
    let current = 0;
    for (let i = 0; i < anchors.length; i += 1) {
      const anchor = anchors[i];
      if (anchor && anchor.getBoundingClientRect().top <= line) current = i;
    }
    applyActive(current, { scroll: false });
  };

  const goto = (nextIndex) => {
    if (!total) return;
    lockProgrammaticScroll();
    applyActive(nextIndex, { scroll: true });
  };

  const disabled = total === 0;
  prev.disabled = disabled;
  next.disabled = disabled;
  prev.addEventListener("click", () => goto(index - 1));
  next.addEventListener("click", () => goto(index + 1));

  activeDiffNav = { sync };
  updateCounter();
  nav.append(prev, counter, next);
  window.requestAnimationFrame(() => sync());
  return nav;
}

/** 清空顶部工具条中的上下文插槽 #op-context。 */
function clearOpContext() {
  stopDiffFollowWatch();
  activeDiffNav = null;
  if (els.opPrimary) els.opPrimary.replaceChildren();
  if (els.opNav) els.opNav.replaceChildren();
  if (els.opContext) els.opContext.hidden = true;
}

/** 有内容时显示 header 内的上下文容器。 */
function showOpContext() {
  if (els.opContext) els.opContext.hidden = false;
}

/** 未提交变更 / 历史提交 diff 的变更导航都渲染进 header 的 #op-nav。 */
function attachDiffNav(rootEl) {
  if (!els.opNav) return null;
  activeDiffNav = null;
  els.opNav.replaceChildren();
  const nav = buildDiffNav(rootEl);
  if (nav) {
    els.opNav.append(nav);
    showOpContext();
    refreshIcons();
  }
  return nav;
}

/**
 * 渲染 HTML 内联差异：相等块原样显示一次；每个变更区按 TAGNAME 对齐成单元，
 * 每个单元独立输出「删除块 + 新增块」；块内对变化词做强高亮；最后挂变更导航条。
 */
function renderHtmlDiff(oldHtml, newHtml, container) {
  const root = el("div", "diff-blocks markdown-body");
  root.setAttribute("role", "group");
  root.setAttribute("aria-label", "HTML 渲染差异");

  const oldList = parseHtmlBlocks(oldHtml);
  const newList = parseHtmlBlocks(newHtml);
  const groups = groupBlockOps(lcsSequenceOps(oldList.map(blockSignature), newList.map(blockSignature)));

  let region = 0;
  for (const group of groups) {
    if (group.type === "eq") {
      const node = oldList[group.oldIndex];
      if (node) root.append(cloneFull(node, true));
      continue;
    }
    const groupOld = group.dels.map((index) => oldList[index]);
    const groupNew = group.adds.map((index) => newList[index]);
    for (const unit of alignChangeUnits(groupOld, groupNew)) {
      emitUnitBlocks(root, unit, groupOld, groupNew, String(region));
      region += 1;
    }
  }

  if (container) container.append(root);
  return root;
}

/* ---------- 未提交变更 diff ---------- */

async function loadDiff() {
  const worktreeId = state.worktreeId;
  const path = state.currentPath;
  if (worktreeId == null || !path) return;
  const seq = ++diffSeq;
  if (!els.diffPanel) return;
  panelLoading(els.diffPanel, "正在加载未提交变更…");
  try {
    const data = await api(
      `/api/diff?wt=${encodeURIComponent(worktreeId)}&path=${encodeURIComponent(path)}`
    );
    if (seq !== diffSeq) return;
    if (state.worktreeId !== worktreeId || state.currentPath !== path || state.viewMode !== "diff") return;
    state.diffData = data;
    renderDiffPanel(data);
  } catch (err) {
    if (seq !== diffSeq) return;
    panelMessage(els.diffPanel, {
      kind: "error",
      title: "无法加载未提交变更",
      text: (err && err.message) || "未知错误",
      hint: `路径：${path}`,
      onRetry: () => loadDiff(),
    });
  }
}

function renderDiffPanel(data) {
  const panel = els.diffPanel;
  if (!panel) return;
  panel.replaceChildren();
  clearOpContext();
  const info = data || {};

  if (info.gitRepo === false) {
    panel.append(
      panelBox("empty", "不是 Git 仓库", "当前文档所在目录不是 Git 仓库，无法查看未提交变更。")
    );
    refreshIcons();
    lastDiffSnapshot = null;
    stopDiffFollowWatch();
    renderToc([], "", els.docBody);
    return;
  }

  if (!info.hasChanges) {
    panel.append(centeredNotice("无未提交变更", "该文件与当前 Git 索引一致，没有可展示的差异。"));
    lastDiffSnapshot = null;
    stopDiffFollowWatch();
    renderToc([], "", els.docBody);
    return;
  }

  const oldHtml = typeof info.oldHtml === "string" ? info.oldHtml : "";
  const newHtml = typeof info.newHtml === "string" ? info.newHtml : "";
  if (oldHtml === newHtml) {
    panel.append(
      noticeEl("渲染后正文无可见差异（可能仅 frontmatter 或空白变化）。")
    );
    lastDiffSnapshot = null;
    stopDiffFollowWatch();
    renderToc([], "", els.docBody);
    return;
  }

  const root = renderHtmlDiff(oldHtml, newHtml, panel);
  attachDiffNav(root);
  // 右侧目录按“更改后的内容”（newHtml）重建，锚点指向 diff DOM 中的新版标题。
  renderToc(buildTocFromHtml(newHtml, root), state.currentPath, root);
  // 记住本次可见差异，并开始轮询：文件若被提交（工作区变干净）则自动跟随到该提交。
  followToken += 1;
  lastDiffSnapshot = { oldHtml, newHtml };
  startDiffFollowWatch();
}

/* ---------- 文件被提交后，自动跟随到对应提交并保持阅读位置 ---------- */

/** 启动轮询：diff 视图下定期检查文件是否已被提交。 */
function startDiffFollowWatch() {
  if (diffFollowTimer) return;
  diffFollowTimer = window.setInterval(checkCommittedDiff, 2000);
}

/** 停止轮询（切到预览/历史、或页面已无可见差异时）。 */
function stopDiffFollowWatch() {
  if (diffFollowTimer) {
    window.clearInterval(diffFollowTimer);
    diffFollowTimer = 0;
  }
}

/**
 * 轮询检查未提交 diff 的现状：
 * 1) 若仍有可见差异 → 用户还在编辑，保持轮询；
 * 2) 若已无差异 → 查历史取最新提交，比对它的 newHtml 是否等于我们最后看到的 newHtml：
 *    相等说明刚被「原样提交」，跟随到该提交；不等则可能只是还原/撤销，刷新为真实状态。
 */
async function checkCommittedDiff() {
  if (state.viewMode !== "diff") {
    stopDiffFollowWatch();
    return;
  }
  if (!lastDiffSnapshot || document.hidden) return;
  const worktreeId = state.worktreeId;
  const path = state.currentPath;
  if (worktreeId == null || !path) return;
  if (diffFollowBusy) return;

  diffFollowBusy = true;
  const token = followToken;
  const snapshot = lastDiffSnapshot;
  try {
    let data;
    try {
      data = await api(
        `/api/diff?wt=${encodeURIComponent(worktreeId)}&path=${encodeURIComponent(path)}`
      );
    } catch (err) {
      return;
    }
    if (token !== followToken) return;
    if (state.viewMode !== "diff" || state.worktreeId !== worktreeId || state.currentPath !== path) return;
    if (!data) return;
    // 仍有可见差异：说明还在编辑，继续等待。
    const nowOld = typeof data.oldHtml === "string" ? data.oldHtml : "";
    const nowNew = typeof data.newHtml === "string" ? data.newHtml : "";
    if (data.hasChanges && nowOld !== nowNew) return;

    // 已无差异：取最新提交，判断它是否「吞下」了我们最后看到的新内容。
    let history;
    try {
      history = await api(
        `/api/history?wt=${encodeURIComponent(worktreeId)}&path=${encodeURIComponent(path)}`
      );
    } catch (err) {
      return;
    }
    if (token !== followToken) return;
    if (state.viewMode !== "diff" || state.worktreeId !== worktreeId || state.currentPath !== path) return;
    const commits = history && Array.isArray(history.commits) ? history.commits : [];
    if (!commits.length) return;
    const latest = commits[0];

    let cd;
    try {
      cd = await api(
        `/api/commit-diff?wt=${encodeURIComponent(worktreeId)}&path=${encodeURIComponent(path)}&sha=${encodeURIComponent(latest.sha)}`
      );
    } catch (err) {
      return;
    }
    if (token !== followToken) return;
    if (state.viewMode !== "diff" || state.worktreeId !== worktreeId || state.currentPath !== path) return;
    if (cd && snapshot && cd.newHtml === snapshot.newHtml) {
      // 最新提交的内容与我们最后看到的未提交内容一致 → 判定为「刚提交」。
      followToCommit(latest.sha);
    } else {
      // 不是被提交（可能只是被还原/撤销），刷新为真实状态，不影响正在编辑的情况。
      loadDiff();
    }
  } finally {
    diffFollowBusy = false;
  }
}

/** 切换到历史视图并选中刚吞下改动的提交，同时记录当前滚动位置以便切换后按比例恢复。 */
function followToCommit(sha) {
  const prevY = window.scrollY;
  const doc = document.scrollingElement || document.documentElement;
  const prevH = doc ? doc.scrollHeight : 0;
  followToken += 1;
  lastDiffSnapshot = null;
  stopDiffFollowWatch();
  state.selectedCommit = sha;
  pendingFollowScroll = { sha, y: prevY, h: prevH };
  switchView("history");
}

/* ---------- Git 历史（顶部提交选择器 + 全宽提交 diff） ---------- */

/** 在顶部 #op-primary 渲染提交选择器（新→旧），默认选中 selectedCommit 或第一条。 */
let activeHistoryPicker = null;

/** 关闭历史提交下拉（若打开）。 */
function closeHistoryMenu() {
  if (activeHistoryPicker) activeHistoryPicker.close();
}

/** 在顶部 #op-primary 渲染提交选择器（自定义下拉，新→旧；选中态只显示短 sha）。 */
function renderHistorySelector(data) {
  if (!els.opPrimary) return null;
  els.opPrimary.replaceChildren();
  const commits = data && Array.isArray(data.commits) ? data.commits : [];
  if (!data || data.gitRepo === false || !commits.length) return null;

  const shortSha = (commit) =>
    commit.shortSha || String(commit.sha || "").slice(0, 7);

  // 选项信息顺序：提交 sha · 提交人 · 时间 · 提交信息
  const formatOption = (commit) => {
    const sha = shortSha(commit);
    const author = commit.author || "未知作者";
    const date = commit.date ? formatMtime(commit.date) : "";
    const subject = commit.subject || "(无提交信息)";
    return [sha, author, date, subject].filter(Boolean).join(" · ");
  };

  const selected = commits.find((commit) => commit.sha === state.selectedCommit) || commits[0];

  const wrap = el("div", "history-picker");
  const trigger = el("button", "history-select");
  trigger.type = "button";
  trigger.setAttribute("aria-haspopup", "listbox");
  trigger.setAttribute("aria-expanded", "false");
  trigger.setAttribute("aria-label", "选择提交");
  trigger.title = "选择提交";
  const valueSpan = el("span", "history-value");
  const caret = el("span", "icon");
  caret.setAttribute("aria-hidden", "true");
  caret.innerHTML = iconInner("chevron-down");
  trigger.append(valueSpan, caret);

  const menu = el("div", "history-menu");
  menu.setAttribute("role", "listbox");
  menu.setAttribute("aria-label", "提交列表");
  menu.hidden = true;

  const setValue = (sha) => {
    const commit = commits.find((c) => c.sha === sha) || selected;
    trigger.dataset.sha = commit.sha;
    valueSpan.textContent = shortSha(commit);
    menu.querySelectorAll(".history-option").forEach((option) => {
      option.setAttribute("aria-selected", String(option.dataset.sha === commit.sha));
    });
  };

  for (const commit of commits) {
    const option = el("button", "history-option");
    option.type = "button";
    option.setAttribute("role", "option");
    option.dataset.sha = commit.sha;
    option.textContent = formatOption(commit);
    option.setAttribute("aria-selected", String(commit.sha === selected.sha));
    option.addEventListener("click", () => {
      closeHistoryMenu();
      setValue(commit.sha);
      trigger.focus();
      selectCommit(commit.sha, { updateRoute: true });
    });
    menu.append(option);
  }

  const openMenu = (force) => {
    const open = typeof force === "boolean" ? force : menu.hidden;
    menu.hidden = !open;
    trigger.setAttribute("aria-expanded", String(open));
    if (open) {
      const current =
        menu.querySelector('.history-option[aria-selected="true"]') ||
        menu.querySelector(".history-option");
      if (current) current.focus();
    }
  };

  trigger.addEventListener("click", (event) => {
    event.stopPropagation();
    openMenu();
  });
  menu.addEventListener("keydown", (event) => {
    const options = Array.from(menu.querySelectorAll(".history-option"));
    const index = options.indexOf(document.activeElement);
    if (event.key === "ArrowDown") {
      event.preventDefault();
      (options[index + 1] || options[0]).focus();
    } else if (event.key === "ArrowUp") {
      event.preventDefault();
      (options[index - 1] || options[options.length - 1]).focus();
    } else if (event.key === "Home") {
      event.preventDefault();
      if (options[0]) options[0].focus();
    } else if (event.key === "End") {
      event.preventDefault();
      if (options[options.length - 1]) options[options.length - 1].focus();
    } else if (event.key === "Escape") {
      event.preventDefault();
      closeHistoryMenu();
      trigger.focus();
    } else if (event.key === "Enter" || event.key === " ") {
      if (index >= 0) {
        event.preventDefault();
        options[index].click();
      }
    }
  });

  wrap.append(trigger, menu);
  els.opPrimary.append(wrap);
  showOpContext();
  refreshIcons();
  setValue(selected.sha);

  activeHistoryPicker = { wrap, trigger, menu, close: () => openMenu(false) };
  return { setValue, selectedSha: selected.sha };
}

async function loadHistory(opts = {}) {
  const worktreeId = state.worktreeId;
  const path = state.currentPath;
  if (worktreeId == null || !path) return;
  if (opts.commit) state.selectedCommit = opts.commit;
  const seq = ++historySeq;
  clearOpContext();
  if (els.commitDiff) {
    els.commitDiff.replaceChildren();
    panelLoading(els.commitDiff, "正在加载 Git 历史…");
  }
  try {
    const data = await api(
      `/api/history?wt=${encodeURIComponent(worktreeId)}&path=${encodeURIComponent(path)}`
    );
    if (seq !== historySeq) return;
    if (state.worktreeId !== worktreeId || state.currentPath !== path || state.viewMode !== "history") return;
    state.historyData = data;

    if (!data || data.gitRepo === false) {
      clearOpContext();
      if (els.commitDiff) {
        panelMessage(els.commitDiff, {
          kind: "empty",
          title: "不是 Git 仓库",
          text: "当前文档所在目录不是 Git 仓库，无法查看文件历史。",
        });
      }
      renderToc([], "", els.docBody);
      return;
    }

    const commits = Array.isArray(data.commits) ? data.commits : [];
    if (!commits.length) {
      clearOpContext();
      if (els.commitDiff) {
        panelMessage(els.commitDiff, { kind: "empty", title: "暂无提交", text: "该文件尚无 Git 提交记录。" });
      }
      renderToc([], "", els.docBody);
      return;
    }

    const picked = renderHistorySelector(data);
    const selectedSha =
      state.selectedCommit && commits.some((commit) => commit.sha === state.selectedCommit)
        ? state.selectedCommit
        : commits[0].sha;
    state.selectedCommit = selectedSha;
    if (picked && picked.setValue) picked.setValue(selectedSha);
    loadCommitDiff(selectedSha, { updateRoute: false });
  } catch (err) {
    if (seq !== historySeq) return;
    if (els.commitDiff) {
      panelMessage(els.commitDiff, {
        kind: "error",
        title: "无法加载 Git 历史",
        text: (err && err.message) || "未知错误",
        hint: `路径：${path}`,
        onRetry: () => loadHistory({ commit: state.selectedCommit }),
      });
    }
    renderToc([], "", els.docBody);
  }
}

function selectCommit(sha, opts = {}) {
  if (!sha) return;
  state.selectedCommit = sha;
  loadCommitDiff(sha, { updateRoute: opts.updateRoute !== false });
}

async function loadCommitDiff(sha, opts = {}) {
  const worktreeId = state.worktreeId;
  const path = state.currentPath;
  if (!sha || worktreeId == null || !path || !els.commitDiff) return;
  const seq = ++commitSeq;
  panelLoading(els.commitDiff, "正在加载提交变更…");
  try {
    const data = await api(
      `/api/commit-diff?wt=${encodeURIComponent(worktreeId)}&path=${encodeURIComponent(path)}&sha=${encodeURIComponent(sha)}`
    );
    if (seq !== commitSeq) return;
    if (
      state.worktreeId !== worktreeId ||
      state.currentPath !== path ||
      state.selectedCommit !== sha ||
      state.viewMode !== "history"
    ) {
      return;
    }
    renderCommitDiff(data);
    if (opts.updateRoute) syncRoute(false);
  } catch (err) {
    if (seq !== commitSeq) return;
    panelMessage(els.commitDiff, {
      kind: "error",
      title: "无法加载提交变更",
      text: (err && err.message) || "未知错误",
      hint: `提交：${sha}`,
      onRetry: () => loadCommitDiff(sha, opts),
    });
  }
}

function renderCommitDiff(data) {
  const panel = els.commitDiff;
  if (!panel) return;
  panel.replaceChildren();
  const info = data || {};

  const oldHtml = typeof info.oldHtml === "string" ? info.oldHtml : "";
  const newHtml = typeof info.newHtml === "string" ? info.newHtml : "";
  if (!oldHtml && !newHtml) {
    panel.append(noticeEl("该次提交对此文件没有可显示的差异。"));
    activeDiffNav = null;
    if (els.opNav) els.opNav.replaceChildren();
    // 若本次是「跟随提交」触发的空差异，直接丢弃待恢复的滚动信息。
    pendingFollowScroll = null;
    renderToc([], "", els.docBody);
    return;
  }

  const root = renderHtmlDiff(oldHtml, newHtml, panel);
  // 历史提交 diff 的变更导航也进 header 的 #op-nav（不再放进 #commit-diff）。
  attachDiffNav(root);
  // 历史提交同理：右侧目录按该提交“更改后的内容”重建，锚点指向 diff DOM。
  renderToc(buildTocFromHtml(newHtml, root), state.currentPath, root);
  // 若源自「未提交 diff 被提交后自动跟随」，按切换前后的文档高度比例恢复阅读位置。
  if (pendingFollowScroll && state.selectedCommit === pendingFollowScroll.sha) {
    const { y, h } = pendingFollowScroll;
    pendingFollowScroll = null;
    const doc = document.scrollingElement || document.documentElement;
    const newH = doc ? doc.scrollHeight : 0;
    const ratio = h > 0 ? y / h : 0;
    scrollToSaved(Math.round(ratio * newH));
  }
}

/* ==========================================================================
   frontmatter 卡片
   ========================================================================== */

function scalarToString(value) {
  if (value == null) return "—";
  if (typeof value === "object") {
    try {
      return JSON.stringify(value);
    } catch (err) {
      return String(value);
    }
  }
  return String(value);
}

function isRelationsKey(key) {
  return /^(relations?|related)$/i.test(String(key));
}

function renderFmValue(key, value) {
  if (Array.isArray(value)) {
    const wrap = el("div", "chips");
    for (const item of value) {
      const chip = el("span", "chip");
      if (isRelationsKey(key)) chip.classList.add("chip-relation");
      chip.textContent = scalarToString(item);
      wrap.append(chip);
    }
    if (!value.length) {
      const empty = el("span", "fm-code");
      empty.textContent = "—";
      return empty;
    }
    return wrap;
  }

  if (value && typeof value === "object") {
    const code = el("code", "fm-code");
    try {
      code.textContent = JSON.stringify(value, null, 2);
    } catch (err) {
      code.textContent = String(value);
    }
    return code;
  }

  const span = el("span");
  span.textContent = scalarToString(value);
  return span;
}

function renderFrontmatter(doc) {
  els.frontmatter.replaceChildren();
  if (!doc) return;

  const data = doc.frontmatter;
  if (data && typeof data === "object" && !Array.isArray(data)) {
    const card = el("section", "fm-card");
    card.setAttribute("aria-label", "文档元数据");

    const heading = el("h2", "fm-title");
    heading.textContent = "元数据";

    const list = el("dl", "fm-list");
    for (const [key, value] of Object.entries(data)) {
      const dt = el("dt", "fm-key");
      dt.textContent = key;
      const dd = el("dd", "fm-val");
      dd.append(renderFmValue(key, value));
      list.append(dt, dd);
    }

    card.append(heading, list);
    els.frontmatter.append(card);
    return;
  }

  // frontmatter: null 但 frontmatterRaw 存在 → 用代码块展示原文（YAML 解析失败）
  if (typeof doc.frontmatterRaw === "string" && doc.frontmatterRaw.trim()) {
    const card = el("section", "fm-card fm-raw-card");
    card.setAttribute("aria-label", "原始 frontmatter");

    const heading = el("h2", "fm-title");
    heading.textContent = "元数据（原始）";

    const pre = el("pre", "frontmatter-raw");
    const code = el("code");
    code.textContent = doc.frontmatterRaw;
    pre.append(code);

    card.append(heading, pre);
    els.frontmatter.append(card);
  }
}

/* ==========================================================================
   正文增强：图片懒加载 / 代码高亮与复制
   ========================================================================== */

/**
 * 文档标题（doc.title）通常来自正文首个一级标题，正文里再出现一次会重复。
 * 只有在文本完全一致时才隐藏正文首个 h1，避免误删真正的章节标题。
 */
function stripDuplicateTitle(title) {
  const first = els.docBody.querySelector("h1");
  if (!first) return;
  const bodyText = (first.textContent || "").replace(/\s+/g, " ").trim();
  const docText = String(title || "").replace(/\s+/g, " ").trim();
  if (bodyText && docText && bodyText === docText) first.remove();
}

function makeImagesLazy() {
  els.docBody.querySelectorAll("img").forEach((img) => {
    img.loading = "lazy";
    img.decoding = "async";
  });
}

/**
 * 兼容不同形态的 highlight.js 全局导出：
 * - 经典 UMD：window.hljs.highlightElement(...)
 * - esbuild IIFE 打包 ESM 入口：window.hljs.default.highlightElement(...)
 * - 部分构建：window.hljs.HighlightJS.highlightElement(...)
 */
function getHljs() {
  const global = window.hljs;
  if (!global) return null;
  if (typeof global.highlightElement === "function") return global;
  if (global.default && typeof global.default.highlightElement === "function") {
    return global.default;
  }
  if (global.HighlightJS && typeof global.HighlightJS.highlightElement === "function") {
    return global.HighlightJS;
  }
  return null;
}

function enhanceCodeBlocks() {
  const hljs = getHljs();
  els.docBody.querySelectorAll("pre").forEach((pre) => {
    const code = pre.querySelector("code");
    // Mermaid 代码块稍后由 refreshMermaid 渲染成图，这里不做高亮。
    if (code && /(^|\s)language-(mermaid|mmd)(\s|$)/.test(code.className || "")) {
      return;
    }
    if (
      code &&
      hljs &&
      typeof hljs.highlightElement === "function" &&
      code.dataset.highlighted !== "yes"
    ) {
      try {
        hljs.highlightElement(code);
      } catch (err) {
        console.warn("[mdview] 代码高亮失败：", err);
      }
    }

    if (!pre.querySelector(".code-copy")) {
      const button = el("button", "code-copy");
      button.type = "button";
      button.textContent = "复制";
      button.setAttribute("aria-label", "复制代码");
      button.addEventListener("click", async () => {
        const target = pre.querySelector("code") || pre;
        const original = target.textContent || "";
        button.disabled = true;
        try {
          await copyText(original);
          button.textContent = "已复制";
          button.classList.add("is-copied");
        } catch (err) {
          button.textContent = "复制失败";
          button.classList.add("is-error");
        }
        window.setTimeout(() => {
          button.textContent = "复制";
          button.classList.remove("is-copied", "is-error");
          button.disabled = false;
        }, 1600);
      });
      pre.append(button);
    }
  });
}

/* ==========================================================================
   Mermaid 流程图 / 时序图 / 类图等
   ========================================================================== */

function getMermaid() {
  const m = window.mermaid;
  if (!m) return null;
  if (typeof m.initialize === "function" && typeof m.run === "function") return m;
  if (m.default && typeof m.default.initialize === "function") return m.default;
  return null;
}

/** 把 ```mermaid 代码块替换为 .mermaid 容器，并保留原始源码用于重绘。 */
function collectMermaidBlocks() {
  els.docBody
    .querySelectorAll("pre > code.language-mermaid, pre > code.language-mmd")
    .forEach((code) => {
      const pre = code.closest("pre");
      if (!pre) return;
      const div = document.createElement("div");
      div.className = "mermaid";
      div.dataset.src = code.textContent || "";
      div.textContent = div.dataset.src;
      pre.replaceWith(div);
    });
}

/**
 * 渲染文档中的全部 Mermaid 图。重复调用会先用原始源码重置，
 * 因此切换主题时可以按新配色重新渲染。
 */
/**
 * 渲染文档中的全部 Mermaid 图。用队列串行化，避免打开大文档时
 * 多次 refreshMermaid（切文档 / 切主题 / 脚本就绪）并发渲染导致报错。
 */
function refreshMermaid() {
  mermaidQueue = mermaidQueue
    .then(renderMermaidNow, renderMermaidNow)
    .catch((err) => {
      console.warn("[mdview] Mermaid 队列错误：", err);
    });
  return mermaidQueue;
}

/**
 * 窗口尺寸变化后，按新的正文列宽重画 mermaid。轻量防抖（200ms），
 * 且只在预览视图、当前文档存在 .mermaid 图时才触发，避免常驻高频开销。
 */
function scheduleMermaidReflow() {
  if (mermaidResizeTimer) clearTimeout(mermaidResizeTimer);
  mermaidResizeTimer = setTimeout(() => {
    mermaidResizeTimer = null;
    if (state.viewMode !== "preview") return;
    if (!els.docBody || !els.docBody.querySelector(".mermaid")) return;
    refreshMermaid();
  }, 200);
}

async function renderMermaidNow() {
  const body = els.docBody;
  if (!body) return;
  collectMermaidBlocks();
  const nodes = Array.from(body.querySelectorAll(".mermaid"));
  if (!nodes.length) return;

  const mermaid = getMermaid();
  if (!mermaid) return; // 脚本尚未就绪，等待 window load 后再试

  // 按正文阅读列宽自适应 flowchart。mermaid 12 对 flowchart 的默认是
  // wrappingWidth:120 / minNodeWidth:120，会把长中文标签切成一堆短行、
  // 节点被卡在 ~120px；这里用正文容器宽度推导换行宽度，标签只在真正
  // 超过可用宽度时才换行，节点与边标签随之撑到内容宽度。
  const bodyWidth = els.docBody && els.docBody.clientWidth ? els.docBody.clientWidth : 0;
  const wrapWidth = bodyWidth > 0 ? Math.max(280, Math.min(1200, bodyWidth - 80)) : 420;
  mermaid.initialize({
    startOnLoad: false,
    securityLevel: "strict",
    theme: resolveTheme() === "dark" ? "dark" : "default",
    fontFamily: "inherit",
    // 解析失败时不要向页面注入报错图形，交给下面的降级处理。
    suppressErrorRendering: true,
    // 节点/边标签按列宽换行；useMaxWidth 保证窄屏时整体缩放不溢出。
    flowchart: { wrappingWidth: wrapWidth, useMaxWidth: true }
  });

  for (const div of nodes) {
    const src = div.dataset.src || "";
    div.classList.remove("mermaid-error");
    div.removeAttribute("data-processed");
    try {
      // 每张图用全局自增 id，避免并发/重复渲染时 id 冲突。
      const id = `mmd-${(mermaidIdSeq += 1)}`;
      const { svg, bindFunctions } = await mermaid.render(id, src);
      div.innerHTML = svg;
      div.setAttribute("data-processed", "true");
      if (typeof bindFunctions === "function") bindFunctions(div);
    } catch (err) {
      console.warn("[mdview] Mermaid 渲染失败：", err);
      div.classList.add("mermaid-error");
      div.textContent = src;
    }
  }
}

/* ==========================================================================
   右侧 TOC
   ========================================================================== */

function setActiveToc(id) {
  for (const [key, link] of tocLinkById) {
    const active = key === id;
    link.classList.toggle("active", active);
    if (active) link.setAttribute("aria-current", "location");
    else link.removeAttribute("aria-current");
  }
}

/** 依据标题相对滚动容器顶部的位置，找到当前章节。 */
function updateActiveHeading() {
  if (!tocHeadings.length) return;
  const threshold = topbarHeight() + 24;
  let current = tocHeadings[0].id;
  for (const heading of tocHeadings) {
    if (heading.getBoundingClientRect().top <= threshold) current = heading.id;
    else break;
  }
  setActiveToc(current);
}

function observeToc() {
  if (tocObserver) {
    tocObserver.disconnect();
    tocObserver = null;
  }
  if (!tocHeadings.length) return;

  // IntersectionObserver 负责在标题进出可视区域时刷新高亮；
  // updateActiveHeading 的几何计算则覆盖“标题之间的大段空白”场景。
  if (typeof IntersectionObserver === "function") {
    tocObserver = new IntersectionObserver(
      () => updateActiveHeading(),
      {
        root: null,
        rootMargin: `-${topbarHeight() + 8}px 0px -55% 0px`,
        threshold: 0,
      }
    );
    tocHeadings.forEach((heading) => tocObserver.observe(heading));
  }

  window.requestAnimationFrame(updateActiveHeading);
}

/** 在指定根内按 id 找标题（避免预览正文与 diff DOM 的重复 id 干扰）。 */
function findHeadingById(root, id) {
  if (!root) return document.getElementById(id);
  if (root.id === id) return root;
  const nodes = root.querySelectorAll ? root.querySelectorAll("[id]") : [];
  for (const node of nodes) {
    if (node.getAttribute && node.getAttribute("id") === id) return node;
  }
  return null;
}

/**
 * 依据“更改后的内容”HTML 提取 h2–h4 标题（id + 文本，文档顺序），
 * 只保留在 scope（diff 根）中确实存在的 id，避免死锚。
 */
function buildTocFromHtml(html, scope) {
  const holder = document.createElement("div");
  holder.innerHTML = html == null ? "" : String(html);
  const items = [];
  const seen = new Set();
  holder.querySelectorAll("h2, h3, h4").forEach((heading) => {
    const id = heading.getAttribute ? heading.getAttribute("id") : "";
    if (!id || seen.has(id)) return;
    const text = (heading.textContent || "").replace(/\s+/g, " ").trim();
    if (!text) return;
    if (scope && !findHeadingById(scope, id)) return;
    seen.add(id);
    const depth = Number((heading.tagName || "H2").slice(1)) || 2;
    items.push({ id, text, depth });
  });
  return items;
}

/** 渲染右侧目录；scope 指定标题搜索结果所在根（默认整个 document）。 */
function renderToc(toc, path, scope) {
  tocLinkById = new Map();
  tocHeadings = [];
  els.toc.replaceChildren();
  const lookupRoot = scope || document;

  const items = (Array.isArray(toc) ? toc : []).filter(
    (item) => item && item.id && item.text
  );

  els.tocEmpty.hidden = items.length > 0;
  els.toc.hidden = items.length === 0;

  if (!items.length) {
    if (tocObserver) {
      tocObserver.disconnect();
      tocObserver = null;
    }
    return;
  }

  const list = el("ul", "toc-list");
  for (const item of items) {
    const depth = Math.min(4, Math.max(2, Number(item.depth) || 2));
    const li = el("li", `toc-item toc-depth-${depth}`);
    const link = el("a", "toc-link");
    link.href = `#${encodeURIComponent(item.id)}`;
    link.textContent = item.text;
    link.title = item.text;

    link.addEventListener("click", (event) => {
      event.preventDefault();
      const heading = findHeadingById(lookupRoot, item.id);
      if (heading) {
        heading.scrollIntoView({ behavior: "smooth", block: "start" });
        try {
          window.history.replaceState(null, "", `#${encodeURIComponent(item.id)}`);
        } catch (err) {
          /* ignore */
        }
        setActiveToc(item.id);
      }
    });

    li.append(link);
    list.append(li);
    tocLinkById.set(item.id, link);

    const heading = findHeadingById(lookupRoot, item.id);
    if (heading) tocHeadings.push(heading);
  }

  els.toc.append(list);
  observeToc();
}

/* ==========================================================================
   信息 / 热重载
   ========================================================================== */

async function loadInfo(options) {
  const opts = options || {};
  const info = await api("/api/info");
  state.info = info;

  // 静态站点：标记 body 并隐藏仅本地动态服务才有的视图切换 / 工作树选择器。
  if (info && info.options && info.options.static) {
    document.body.classList.add("is-static");
    if (els.viewSwitch) els.viewSwitch.hidden = true;
    if (els.wtSelect) els.wtSelect.hidden = true;
    state.viewMode = "preview";
  }

  const title = (info && typeof info.title === "string" && info.title.trim()) || "mdview";
  document.title = title;
  renderWorktreeSelector();

  const worktrees = info && Array.isArray(info.worktrees) ? info.worktrees : [];
  const route = opts.initial ? readRoute() : null;
  if (route) {
    state.viewMode = route.view;
    state.selectedCommit = route.commit;
  }
  let id = state.worktreeId;
  if (
    opts.initial &&
    route &&
    route.wt !== null &&
    worktrees.some((worktree) => worktree.id === route.wt)
  ) {
    id = route.wt;
  }
  if (id == null || !worktrees.some((worktree) => worktree.id === id)) {
    const currentId = info ? info.currentWorktreeId : null;
    id = worktrees.some((worktree) => worktree.id === currentId)
      ? currentId
      : worktrees.length
        ? worktrees[0].id
        : null;
  }

  if (id == null) {
    state.worktreeId = null;
    state.tree = [];
    renderTree();
    showEmptyDoc(
      "未找到可用的工作树",
      "请确认启动目录位于一个 Git 工作树内，或使用 --root 指定导航目录。"
    );
    return;
  }

  if (opts.initial || state.loadedWorktreeId !== id) {
    await loadWorktree(
      id,
      opts.initial
        ? {
            path: route ? route.path : null,
            view: route ? route.view : null,
            commit: route ? route.commit : null,
          }
        : {}
    );
  } else {
    state.worktreeId = id;
    renderWorktreeSelector();
  }

  // 首次加载后，如果用户没有手动选择过主题，则采信服务端 /api/info 的 options.theme。
  if (!themePreference) applyTheme();
}

async function refreshTree() {
  const worktreeId = state.worktreeId;
  if (worktreeId == null) return;
  try {
    const result = await api(`/api/tree?wt=${encodeURIComponent(worktreeId)}`);
    if (state.worktreeId !== worktreeId) return;
    state.tree = result && Array.isArray(result.tree) ? result.tree : [];
    state.treeRoot = result && typeof result.root === "string" ? result.root : "";
    renderTree();

    if (state.currentPath && !fileExists(state.tree, state.currentPath)) {
      const next = pickDefaultPath(state.tree);
      if (next) openDoc(next);
      else showEmptyDoc();
    }
  } catch (err) {
    console.warn("[mdview] 刷新目录失败：", err);
  }
}

async function refreshInfo() {
  try {
    await loadInfo({ initial: false });
  } catch (err) {
    console.warn("[mdview] 刷新工作树失败：", err);
  }
}

function setLiveStatus(status) {
  if (!els.liveStatus) return;
  const labels = {
    open: "实时更新已连接",
    connecting: "正在连接实时更新…",
    reconnecting: "实时更新重连中…",
    off: "实时更新不可用",
    idle: "实时更新未连接",
  };
  els.liveStatus.dataset.state = status;
  els.liveStatus.textContent = labels[status] || labels.idle;
}

function handleServerEvent(data) {
  if (!data || typeof data !== "object") return;
  if (data.type === "doc") {
    if (data.wt === state.worktreeId && data.path === state.currentPath) {
      if (state.viewMode === "diff") loadDiff();
      else if (state.viewMode === "history") loadHistory({ commit: state.selectedCommit });
      else reloadCurrentDoc();
    }
  } else if (data.type === "tree") {
    if (data.wt === state.worktreeId) refreshTree();
  } else if (data.type === "worktrees") {
    refreshInfo();
  }
}

function connectEvents() {
  if (STATIC) {
    // 静态托管无实时更新端点，直接置为不可用状态。
    setLiveStatus("off");
    return;
  }
  if (typeof EventSource !== "function") {
    setLiveStatus("off");
    return;
  }
  if (state.eventSource) return;

  // 静态快照 / 截图场景可用 ?nolive=1 关闭实时连接。
  if (typeof location !== "undefined" && new URLSearchParams(location.search).has("nolive")) {
    setLiveStatus("off");
    return;
  }

  setLiveStatus("connecting");
  let source;
  try {
    source = new EventSource("/api/events");
  } catch (err) {
    setLiveStatus("off");
    return;
  }
  state.eventSource = source;

  source.addEventListener("open", () => setLiveStatus("open"));
  source.addEventListener("error", () => setLiveStatus("reconnecting"));
  source.addEventListener("message", (event) => {
    setLiveStatus("open");
    if (!event.data) return;
    let data = null;
    try {
      data = JSON.parse(event.data);
    } catch (err) {
      return;
    }
    handleServerEvent(data);
  });
}

/* ==========================================================================
   侧栏（窄屏）
   ========================================================================== */

function closeSidebar() {
  if (!document.body.classList.contains("sidebar-open")) return;
  document.body.classList.remove("sidebar-open");
  if (els.sidebarToggle) els.sidebarToggle.setAttribute("aria-expanded", "false");
}

/* ==========================================================================
   侧栏宽度拖拽（左右两栏）
   ========================================================================== */

function readStoredWidth(key, fallback) {
  try {
    const raw = localStorage.getItem(key);
    const value = Number.parseFloat(raw);
    return Number.isFinite(value) ? value : fallback;
  } catch (err) {
    return fallback;
  }
}

function layoutWidth() {
  if (!els.layout) return 0;
  return els.layout.getBoundingClientRect().width;
}

/** 从 CSS 变量解析某侧当前像素宽度，失败回退默认值。 */
function currentWidth(side) {
  const varName = side === "left" ? "--sidebar-w" : "--toc-w";
  const raw = els.layout ? getComputedStyle(els.layout).getPropertyValue(varName) : "";
  const value = Number.parseFloat(raw);
  return Number.isFinite(value) ? value : RESIZE_DEFAULT[side];
}

/** 约束宽度：MIN 优先，同时保证另一栏与正文仍有空间。 */
function clampWidth(side, w) {
  const min = RESIZE_MIN[side];
  const otherSide = side === "left" ? "right" : "left";
  // 布局总宽减去另一栏与正文最小宽度、两条分隔条，即本侧可用的额外上限。
  const extraMax = layoutWidth() - currentWidth(otherSide) - CONTENT_MIN - 2 * RESIZER_W;
  const max = Math.max(min, Math.min(RESIZE_MAX[side], extraMax));
  const clamped = Math.min(Math.max(w, min), max);
  return Math.round(clamped);
}

function setWidth(side, w) {
  if (!els.layout) return;
  const value = clampWidth(side, w);
  els.layout.style.setProperty(side === "left" ? "--sidebar-w" : "--toc-w", value + "px");
  const handle = side === "left" ? els.resizerLeft : els.resizerRight;
  if (handle) handle.setAttribute("aria-valuenow", String(value));
}

/** 应用某一侧宽度：有存储值才写内联变量，否则移除内联变量让 CSS/媒体查询默认生效。 */
function applySideWidth(side, key) {
  if (!els.layout) return;
  const varName = side === "left" ? "--sidebar-w" : "--toc-w";
  const stored = readStoredWidth(key, null);
  if (stored == null) {
    els.layout.style.removeProperty(varName);
    const handle = side === "left" ? els.resizerLeft : els.resizerRight;
    if (handle) handle.setAttribute("aria-valuenow", String(Math.round(currentWidth(side))));
  } else {
    setWidth(side, stored);
  }
}

/** 启动时应用持久化的宽度（先左后右，右侧约束会用到左栏宽）。 */
function applyStoredWidths() {
  applySideWidth("left", WIDTH_LEFT_KEY);
  applySideWidth("right", WIDTH_RIGHT_KEY);
}

/** 读取两侧目录是否折叠（localStorage）。 */
function readSidesCollapsed() {
  try {
    return localStorage.getItem(SIDES_COLLAPSED_KEY) === "1";
  } catch (err) {
    return false;
  }
}

/** 应用两侧目录折叠状态：切换 body 类与按钮图标/aria。 */
function applySidesCollapsed(collapsed) {
  document.body.classList.toggle("sides-collapsed", Boolean(collapsed));
  if (els.sidesToggle) {
    els.sidesToggle.setAttribute("aria-pressed", String(Boolean(collapsed)));
    const label = collapsed ? "展开两侧目录" : "收起两侧目录";
    els.sidesToggle.setAttribute("aria-label", label);
    els.sidesToggle.setAttribute("title", label);
    const icon = els.sidesToggle.querySelector(".icon");
    if (icon) {
      icon.innerHTML = iconInner(collapsed ? "chevrons-right-left" : "chevrons-left-right");
      refreshIcons();
    }
  }
}

/** 点击折叠按钮：切换左右两侧目录的显隐并记忆。 */
function toggleSides() {
  const next = !document.body.classList.contains("sides-collapsed");
  applySidesCollapsed(next);
  try {
    localStorage.setItem(SIDES_COLLAPSED_KEY, next ? "1" : "0");
  } catch (err) {
    /* 忽略隐私模式下的存储失败 */
  }
}

function bindResizer(handle, side, key) {
  if (!handle) return;
  let dragging = false;
  let startX = 0;
  let startW = 0;

  const onMove = (event) => {
    if (!dragging) return;
    const dx = event.clientX - startX;
    const w = side === "left" ? startW + dx : startW - dx;
    setWidth(side, w);
  };

  const stopDrag = (event) => {
    if (!dragging) return;
    dragging = false;
    if (handle.hasPointerCapture && handle.hasPointerCapture(event.pointerId)) {
      handle.releasePointerCapture(event.pointerId);
    }
    handle.classList.remove("dragging");
    document.body.classList.remove("is-resizing");
    try {
      localStorage.setItem(key, String(currentWidth(side)));
    } catch (err) {
      /* 忽略无痕模式下的存储失败 */
    }
    handle.removeEventListener("pointermove", onMove);
    handle.removeEventListener("pointerup", stopDrag);
    handle.removeEventListener("pointercancel", stopDrag);
  };

  handle.addEventListener("pointerdown", (event) => {
    event.preventDefault();
    dragging = true;
    startX = event.clientX;
    startW = currentWidth(side);
    handle.setPointerCapture(event.pointerId);
    handle.classList.add("dragging");
    document.body.classList.add("is-resizing");
    handle.addEventListener("pointermove", onMove);
    handle.addEventListener("pointerup", stopDrag);
    handle.addEventListener("pointercancel", stopDrag);
  });

  // 双击恢复默认宽度。
  handle.addEventListener("dblclick", () => {
    try {
      localStorage.removeItem(key);
    } catch (err) {
      /* 忽略 */
    }
    setWidth(side, RESIZE_DEFAULT[side]);
  });

  // 键盘微调：左栏 ← 减 / → 增；右栏 ← 增 / → 减；Home/End 到极值。
  handle.addEventListener("keydown", (event) => {
    const cur = currentWidth(side);
    let next = null;
    if (event.key === "Home") next = RESIZE_MIN[side];
    else if (event.key === "End") next = RESIZE_MAX[side];
    else if (event.key === "ArrowLeft") next = side === "left" ? cur - RESIZE_STEP : cur + RESIZE_STEP;
    else if (event.key === "ArrowRight") next = side === "left" ? cur + RESIZE_STEP : cur - RESIZE_STEP;
    if (next == null) return;
    event.preventDefault();
    setWidth(side, next);
    try {
      localStorage.setItem(key, String(currentWidth(side)));
    } catch (err) {
      /* 忽略 */
    }
  });
}

/* ==========================================================================
   字体选择
   ========================================================================== */

const FONT_KEY = "mdview.fontFamily";
const DEFAULT_FONT_STACK =
  '"Maple Mono NF CN", "LXGW WenKai Mono", "Maple Mono NF", "Maple Mono", "SFMono-Regular", "Cascadia Code", Consolas, "Liberation Mono", Menlo, "Sarasa Mono SC", "Noto Sans Mono CJK SC", "Noto Sans CJK SC", monospace';

let fontFamilies = [];
let fontMonoOnly = true;
let fontFilterText = "";
let fontLoaded = false;
let fontLoading = false;
const fontMonoCache = new Map();
let fontMeasureCtx = null;

function fontMeasureContext() {
  if (fontMeasureCtx) return fontMeasureCtx;
  try {
    fontMeasureCtx = document.createElement("canvas").getContext("2d");
  } catch (err) {
    fontMeasureCtx = null;
  }
  return fontMeasureCtx;
}

/** 用 canvas 测宽判断字族是否等宽（CJK 等宽字体也能识别）。 */
function isMonospaceFont(family) {
  if (fontMonoCache.has(family)) return fontMonoCache.get(family);
  const ctx = fontMeasureContext();
  let mono = false;
  if (ctx) {
    const escaped = String(family).replace(/"/g, '\\"');
    const samples = ["mmmmmmmmmm", "iiiiiiiiii", "WWWWWWWWWW", "0000000000"];
    const widths = samples.map((sample) => {
      ctx.font = `16px "${escaped}", monospace`;
      return ctx.measureText(sample).width;
    });
    mono = Math.max(...widths) - Math.min(...widths) < 0.5;
  }
  fontMonoCache.set(family, mono);
  return mono;
}

function selectedFont() {
  try {
    return sessionStorage.getItem(FONT_KEY) || "";
  } catch (err) {
    return "";
  }
}

function applyFontFamily(family) {
  const root = document.documentElement;
  if (!family) {
    root.style.removeProperty("--font-sans");
    root.style.removeProperty("--font-mono");
    return;
  }
  const value = `"${family}", ${DEFAULT_FONT_STACK}`;
  root.style.setProperty("--font-sans", value);
  root.style.setProperty("--font-mono", value);
}

function setFontFamily(family) {
  try {
    if (family) sessionStorage.setItem(FONT_KEY, family);
    else sessionStorage.removeItem(FONT_KEY);
  } catch (err) {
    /* 忽略隐私模式存储失败 */
  }
  applyFontFamily(family);
}

function resetFontFamily() {
  setFontFamily("");
  renderFontList();
}

async function loadFontFamilies() {
  if (fontLoaded) return;
  fontLoading = true;
  let list = [];
  try {
    const data = await api("/api/fonts");
    if (data && Array.isArray(data.fonts)) list = data.fonts;
  } catch (err) {
    /* 服务端不可用时尝试浏览器 API */
  }
  if ((!list || !list.length) && typeof window.queryLocalFonts === "function") {
    try {
      const fonts = await window.queryLocalFonts();
      list = fonts.map((item) => item.family);
    } catch (err) {
      /* 用户拒绝或无权限 */
    }
  }
  const seen = new Set();
  fontFamilies = list
    .map((item) => String(item || "").trim())
    .filter((family) => {
      if (!family || seen.has(family)) return false;
      seen.add(family);
      return true;
    })
    .sort((a, b) => a.localeCompare(b, "zh"));
  fontLoaded = true;
  fontLoading = false;
}

function renderFontList() {
  if (!els.fontList) return;
  els.fontList.replaceChildren();
  if (fontLoading) {
    const loading = el("div", "font-list-empty");
    loading.textContent = "正在获取字体…";
    els.fontList.append(loading);
    return;
  }
  if (!fontFamilies.length) {
    const empty = el("div", "font-list-empty");
    empty.textContent = "无法获取字体列表，可继续使用默认字体。";
    els.fontList.append(empty);
    return;
  }
  const query = fontFilterText.trim().toLowerCase();
  const current = selectedFont();
  let shown = 0;
  for (const family of fontFamilies) {
    if (query && !family.toLowerCase().includes(query)) continue;
    if (fontMonoOnly && !isMonospaceFont(family)) continue;
    const option = el("button", "font-option");
    option.type = "button";
    option.setAttribute("role", "option");
    option.dataset.family = family;
    option.textContent = family;
    option.style.fontFamily = `"${family}", ${DEFAULT_FONT_STACK}`;
    if (family === current) option.setAttribute("aria-selected", "true");
    option.addEventListener("click", () => {
      setFontFamily(family);
      closeFontModal();
    });
    els.fontList.append(option);
    shown += 1;
  }
  if (!shown) {
    const empty = el("div", "font-list-empty");
    empty.textContent = "没有匹配的字体";
    els.fontList.append(empty);
  }
}

async function openFontModal() {
  if (!els.fontModal) return;
  fontFilterText = "";
  if (els.fontFilter) els.fontFilter.value = "";
  fontMonoOnly = true;
  if (els.fontMonoToggle) els.fontMonoToggle.setAttribute("aria-pressed", "true");
  els.fontModal.hidden = false;
  els.fontModal.setAttribute("aria-hidden", "false");
  refreshIcons();
  if (!fontLoaded) {
    fontLoading = true;
    renderFontList();
    await loadFontFamilies();
  }
  renderFontList();
  if (els.fontFilter) els.fontFilter.focus();
}

function closeFontModal() {
  if (!els.fontModal) return;
  els.fontModal.hidden = true;
  els.fontModal.setAttribute("aria-hidden", "true");
}

function toggleFontMonoOnly() {
  fontMonoOnly = !fontMonoOnly;
  if (els.fontMonoToggle) els.fontMonoToggle.setAttribute("aria-pressed", String(fontMonoOnly));
  renderFontList();
}

/* ==========================================================================
   启动
   ========================================================================== */

function cacheEls() {
  els = {
    sidebarToggle: $("sidebar-toggle"),
    sidesToggle: $("sides-toggle"),
    wtSelect: $("wt-select"),
    wtButton: $("wt-button"),
    wtLabel: $("wt-label"),
    wtBadge: $("wt-count"),
    wtMenu: $("wt-menu"),
    filter: $("tree-filter"),
    themeToggle: $("theme-toggle"),
    themeIcon: $("theme-icon"),
    themeLabel: $("theme-label"),
    hlLight: $("hljs-theme-light"),
    hlDark: $("hljs-theme-dark"),
    sidebar: $("sidebar"),
    tree: $("tree"),
    treeCount: $("tree-count"),
    treeExpandAll: $("tree-expand-all"),
    treeCollapseAll: $("tree-collapse-all"),
    treeLocateCurrent: $("tree-locate-current"),
    fontOpen: $("font-open"),
    fontModal: $("font-modal"),
    fontClose: $("font-close"),
    fontMonoToggle: $("font-mono-toggle"),
    fontFilter: $("font-filter"),
    fontList: $("font-list"),
    fontReset: $("font-reset"),
    main: $("main"),
    doc: $("doc"),
    docTitle: $("doc-title"),
    docHead: document.querySelector(".doc-head"),
    frontmatter: $("frontmatter"),
    docBody: $("doc-body"),
    opContext: $("op-context"),
    opPrimary: $("op-primary"),
    opNav: $("op-nav"),
    viewSwitch: document.querySelector(".view-switch"),
    viewTabs: Array.prototype.slice.call(document.querySelectorAll(".view-tab")),
    diffPanel: $("diff-panel"),
    historyPanel: $("history-panel"),
    commitDiff: $("commit-diff"),
    docState: $("doc-state"),
    liveStatus: $("live-status"),
    toc: $("toc"),
    tocEmpty: $("toc-empty"),
    layout: document.querySelector(".layout"),
    resizerLeft: $("resizer-left"),
    resizerRight: $("resizer-right"),
  };
}

function bindEvents() {
  els.themeToggle.addEventListener("click", toggleTheme);
  els.docBody.addEventListener("click", onDocLinkClick);
  window.addEventListener("popstate", onPopState);

  if (els.sidesToggle) els.sidesToggle.addEventListener("click", toggleSides);
  if (els.treeExpandAll) els.treeExpandAll.addEventListener("click", expandAllDirs);
  if (els.treeCollapseAll) els.treeCollapseAll.addEventListener("click", collapseAllDirs);
  if (els.treeLocateCurrent) els.treeLocateCurrent.addEventListener("click", locateCurrentDoc);
  if (els.fontOpen) els.fontOpen.addEventListener("click", openFontModal);
  if (els.fontClose) els.fontClose.addEventListener("click", closeFontModal);
  if (els.fontModal) {
    els.fontModal.addEventListener("click", (event) => {
      if (event.target && event.target.dataset && event.target.dataset.fontClose) closeFontModal();
    });
  }
  if (els.fontMonoToggle) els.fontMonoToggle.addEventListener("click", toggleFontMonoOnly);
  if (els.fontFilter) {
    els.fontFilter.addEventListener("input", () => {
      fontFilterText = els.fontFilter.value;
      renderFontList();
    });
  }
  if (els.fontReset) els.fontReset.addEventListener("click", resetFontFamily);

  if (els.viewSwitch) {
    els.viewSwitch.addEventListener("click", (event) => {
      const btn = event.target.closest ? event.target.closest(".view-tab") : null;
      if (!btn || !els.viewSwitch.contains(btn)) return;
      switchView(btn.dataset.view);
    });
    els.viewSwitch.addEventListener("keydown", onViewSwitchKeydown);
  }

  els.filter.addEventListener("input", debounceFilter);
  els.filter.addEventListener("search", () => {
    state.filter = els.filter.value;
    renderTree();
  });

  window.addEventListener(
    "scroll",
    () => {
      scheduleSaveCurrentScroll();
      if (tocScrollPending) return;
      tocScrollPending = true;
      window.requestAnimationFrame(() => {
        tocScrollPending = false;
        if (tocHeadings.length) updateActiveHeading();
        // diff/历史提交 diff 的变更导航随滚动联动（与 TOC 无关，始终触发）。
        if (activeDiffNav) activeDiffNav.sync();
      });
    },
    { passive: true }
  );

  els.wtButton.addEventListener("click", (event) => {
    event.stopPropagation();
    toggleWtMenu();
  });
  els.wtMenu.addEventListener("keydown", onWtMenuKeydown);

  els.sidebarToggle.addEventListener("click", (event) => {
    event.stopPropagation();
    const open = document.body.classList.toggle("sidebar-open");
    els.sidebarToggle.setAttribute("aria-expanded", String(open));
  });

  document.addEventListener("click", (event) => {
    if (!els.wtSelect.contains(event.target)) closeWtMenu();
    if (activeHistoryPicker && !activeHistoryPicker.wrap.contains(event.target)) closeHistoryMenu();
    if (
      document.body.classList.contains("sidebar-open") &&
      !els.sidebar.contains(event.target) &&
      !els.sidebarToggle.contains(event.target)
    ) {
      closeSidebar();
    }
  });

  document.addEventListener("keydown", (event) => {
    if (event.key === "Escape") {
      closeWtMenu();
      closeHistoryMenu();
      closeSidebar();
      closeFontModal();
    }
  });

  if (window.matchMedia) {
    const media = window.matchMedia("(prefers-color-scheme: dark)");
    const onChange = () => {
      if (!themePreference) applyTheme();
    };
    if (typeof media.addEventListener === "function") media.addEventListener("change", onChange);
    else if (typeof media.addListener === "function") media.addListener(onChange);
  }

  bindResizer(els.resizerLeft, "left", WIDTH_LEFT_KEY);
  bindResizer(els.resizerRight, "right", WIDTH_RIGHT_KEY);
}

function boot() {
  cacheEls();
  try {
    if ("scrollRestoration" in window.history) window.history.scrollRestoration = "manual";
  } catch (err) {
    /* ignore */
  }
  syncTopbarHeightVar();
  const topbarEl = document.querySelector(".topbar");
  if (topbarEl && typeof ResizeObserver === "function") {
    new ResizeObserver(syncTopbarHeightVar).observe(topbarEl);
  }
  bindEvents();
  applyStoredWidths();
  applyTheme();
  applySidesCollapsed(readSidesCollapsed());
  const savedFont = selectedFont();
  if (savedFont) applyFontFamily(savedFont);
  refreshIcons();
  // Lucide 以 defer 加载；若启动时图标库尚未就绪，加载后再补一次。
  if (!window.lucide) {
    window.addEventListener("load", refreshIcons);
  }
  showTreeLoading();
  showDocLoading();
  setLiveStatus("idle");
  connectEvents();

  // 窗口尺寸变化后重新约束两侧宽度（避免正文被挤没）。
  window.addEventListener("resize", () => {
    applyStoredWidths();
    syncTopbarHeightVar();
    scheduleMermaidReflow();
  });

  loadInfo({ initial: true }).catch(showFatal);

  // highlight.js 以 defer 加载；若文档先渲染完，加载后补一次高亮。
  if (!getHljs()) {
    window.addEventListener("load", () => {
      if (getHljs()) enhanceCodeBlocks();
    });
  }

  // Mermaid 同理：脚本就绪后补渲染文档中的流程图等。
  if (!getMermaid()) {
    window.addEventListener("load", () => {
      if (getMermaid()) refreshMermaid();
    });
  }
}

boot();
