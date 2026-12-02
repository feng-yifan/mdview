import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

function readWeb(name) {
  return readFileSync(new URL(`../web/${name}`, import.meta.url), 'utf8');
}

test('web/index.html: 含左右分隔条标记', () => {
  const html = readWeb('index.html');
  assert.match(html, /id="resizer-left"/);
  assert.match(html, /id="resizer-right"/);
  assert.match(html, /role="separator"/);
  assert.match(html, /aria-orientation="vertical"/);
});

test('web/app.css: 含自定义属性与分隔条样式', () => {
  const css = readWeb('app.css');
  assert.match(css, /var\(--sidebar-w/);
  assert.match(css, /var\(--toc-w/);
  assert.match(css, /\.resizer/);
  assert.match(css, /body\.is-resizing/);
});

test('web/app.js: 含宽度持久化键', () => {
  const js = readWeb('app.js');
  assert.match(js, /mdview\.sidebarWidth/);
  assert.match(js, /mdview\.tocWidth/);
});

test('web/index.html: header 内含视图切换与上下文插槽、diff/历史容器', () => {
  const html = readWeb('index.html');
  assert.match(html, /class="topbar"[\s\S]*class="view-switch"/);
  assert.match(html, /class="topbar"[\s\S]*id="op-context"/);
  assert.match(html, /id="op-primary"/);
  assert.match(html, /id="op-nav"/);
  const navPos = html.indexOf("id=\"op-nav\"");
  const primaryPos = html.indexOf("id=\"op-primary\"");
  assert.ok(navPos >= 0 && primaryPos > navPos, "#op-nav 应在 #op-primary 之前");
  assert.match(html, /class="view-switch"/);
  assert.match(html, /role="group"/);
  assert.match(html, /aria-label="切换文档视图"/);
  assert.match(html, /data-view="preview"/);
  assert.match(html, /data-view="diff"/);
  assert.match(html, /data-view="history"/);
  assert.match(html, /aria-pressed=/);
  assert.match(html, /id="diff-panel"/);
  assert.match(html, /id="history-panel"/);
  assert.match(html, /id="commit-diff"/);
  assert.doesNotMatch(html, /id="history-list"/);
  assert.doesNotMatch(html, /content-toolbar/);
});

test('web/app.js: 含 header 上下文两槽与历史提交选择器', () => {
  const js = readWeb('app.js');
  assert.match(js, /op-context|opContext/);
  assert.match(js, /op-primary|opPrimary/);
  assert.match(js, /op-nav|opNav/);
  assert.match(js, /history-select/);
  assert.match(js, /renderHistorySelector/);
  assert.match(js, /buildDiffNav/);
  assert.match(js, /formatOption/);
  assert.match(js, /commit\.author/);
  assert.match(js, /commit\.date/);
});

test('web/app.css: 含 header 视图切换/上下文插槽样式', () => {
  const css = readWeb('app.css');
  assert.match(css, /\.topbar \.view-switch/);
  assert.match(css, /\.op-context/);
  assert.match(css, /\.op-primary/);
  assert.match(css, /\.op-nav/);
  // 触发按钮只显示短 sha，宽度自适应收窄
  assert.match(css, /\.history-select\s*\{[\s\S]*?width:\s*auto/);
  assert.doesNotMatch(css, /\.content-toolbar/);
  assert.doesNotMatch(css, /\.history-layout/);
  assert.doesNotMatch(css, /\.history-commit/);
});

test('web/app.js: 含 diff / 历史 / 提交 diff 接口与视图模式键', () => {
  const js = readWeb('app.js');
  assert.match(js, /\/api\/diff/);
  assert.match(js, /\/api\/history/);
  assert.match(js, /\/api\/commit-diff/);
  assert.match(js, /viewMode/);
  assert.match(js, /selectedCommit/);
  assert.match(js, /renderHtmlDiff/);
  assert.match(js, /oldHtml/);
  assert.match(js, /newHtml/);
});

test('web/app.js: 含两块的增/减差异（删除块 + 新增块）', () => {
  const js = readWeb('app.js');
  assert.match(js, /diffSides/);
  assert.match(js, /diffContainerSides/);
  assert.match(js, /alignChangeUnits/);
  assert.match(js, /diff-del-block/);
  assert.match(js, /diff-add-block/);
});

test('web/app.js: 含块内变化词的词级强高亮', () => {
  const js = readWeb('app.js');
  assert.match(js, /diff-token-add/);
  assert.match(js, /diff-token-del/);
  assert.match(js, /tokenizeInline/);
  assert.match(js, /isPureTextBlock/);
});

test('web/app.js: 含变更导航', () => {
  const js = readWeb('app.js');
  assert.match(js, /diff-nav/);
  assert.match(js, /diff-nav-btn/);
  assert.match(js, /diff-change-active/);
});

test('web/app.js: 不含源码式统一 diff 或旧高亮/徽标残留', () => {
  const js = readWeb('app.js');
  assert.doesNotMatch(js, /function renderDiff\b/);
  assert.doesNotMatch(js, /diffLineRow/);
  assert.doesNotMatch(js, /diffMetaRow/);
  assert.doesNotMatch(js, /info\.diff\b/);
  assert.doesNotMatch(js, /diff-add-hl|diff-del-hl|diff-hl-add|diff-hl-del|diff-hl-block-add|diff-hl-block-del/);
  assert.doesNotMatch(js, /diff-item-add|diff-item-del|diff-item-marker|diff-badge/);
  assert.doesNotMatch(js, /diff-block-add|diff-block-del|diff-block-mod/);
});

test('web/app.css: 含两块样式、词级强高亮与明暗令牌', () => {
  const css = readWeb('app.css');
  assert.match(css, /\.diff-del-block/);
  assert.match(css, /\.diff-add-block/);
  assert.match(css, /\.diff-token-add/);
  assert.match(css, /\.diff-token-del/);
  assert.match(css, /--diff-add-hl-bg/);
  assert.match(css, /--diff-del-hl-bg/);
  assert.match(css, /--surface:/);
  assert.match(css, /--accent:/);
  assert.match(css, /prefers-color-scheme: dark/);
  assert.match(css, /\[data-theme="dark"\]/);
});

test('web/app.css: 含变更导航样式且无删除线', () => {
  const css = readWeb('app.css');
  assert.match(css, /\.diff-nav\b/);
  assert.match(css, /\.diff-nav-btn/);
  assert.match(css, /\.diff-change-active/);
  assert.doesNotMatch(css, /line-through/);
  assert.doesNotMatch(css, /\.diff-add-hl|\.diff-del-hl|\.diff-hl-add|\.diff-hl-del|\.diff-hl-block/);
});

test('web/app.js: 含按更改后内容重建右侧目录', () => {
  const js = readWeb('app.js');
  assert.match(js, /buildTocFromHtml/);
  assert.match(js, /findHeadingById/);
});

test('web/app.css: token 无水平间隙且 diff 列表紧凑', () => {
  const css = readWeb('app.css');
  assert.match(css, /\.diff-token-del\s*\{[\s\S]*?padding:\s*0[\s;}]/);
  assert.match(css, /\.diff-token-add\s*\{[\s\S]*?padding:\s*0[\s;}]/);
  assert.doesNotMatch(css, /padding:\s*0\s+0\.12em/);
  assert.match(css, /\.diff-blocks li > p\s*\{\s*margin:\s*0/);
  assert.match(css, /\.diff-blocks ul,/);
  assert.match(css, /\.diff-blocks li \+ li/);
});

test('web/index.html: 移除面包屑与页脚、实时状态置于侧栏底部', () => {
  const html = readWeb('index.html');
  assert.doesNotMatch(html, /id="breadcrumb"/);
  assert.doesNotMatch(html, /footer-meta/);
  assert.doesNotMatch(html, /class="page-footer"/);
  assert.match(html, /class="sidebar-foot"/);
  const sideStart = html.indexOf('class="sidebar"');
  const sideEnd = html.indexOf("</aside>", sideStart);
  const live = html.indexOf('id="live-status"');
  assert.ok(sideStart >= 0 && sideEnd > sideStart && live > sideStart && live < sideEnd, '#live-status 应位于 aside.sidebar 内');
});

test('web/app.js: diff 不再渲染状态 chip / 提交头部 / 面包屑页脚', () => {
  const js = readWeb('app.js');
  assert.doesNotMatch(js, /diff-status-/);
  assert.doesNotMatch(js, /DIFF_STATUS_LABELS/);
  assert.doesNotMatch(js, /function diffStatusMeta/);
  assert.doesNotMatch(js, /commit-head/);
  assert.doesNotMatch(js, /function renderBreadcrumb/);
  assert.doesNotMatch(js, /function updateFooter/);
});

test('web/app.js: 非预览模式隐藏 .doc-head 标题避免与正文 H1 重复', () => {
  const js = readWeb('app.js');
  assert.match(js, /els\.docHead\.hidden\s*=\s*!preview/);
  assert.match(js, /docHead:\s*document\.querySelector\("\.doc-head"\)/);
});

test('web/app.js: diff 不精简内容（容器内相等子项两侧保留）', () => {
  const js = readWeb('app.js');
  assert.match(js, /function diffSides\(oldNodes, newNodes\) \{/);
  assert.match(js, /function diffContainerSides\(oldContainer, newContainer\) \{/);
  assert.match(js, /delNodes\.push\(cloneFull\(oldList\[group\.oldIndex\], false\)\)/);
  assert.match(js, /addNodes\.push\(cloneFull\(newList\[group\.newIndex\], true\)\)/);
  assert.doesNotMatch(js, /CONTEXT_CONTAINERS/);
  assert.doesNotMatch(js, /keepAll/);
});

test('web/app.css: diff 引用末段无底部外边距（避免多余空白）', () => {
  const css = readWeb('app.css');
  assert.match(
    css,
    /\.diff-blocks blockquote > :last-child,\s*\.diff-blocks blockquote p:last-of-type\s*\{\s*margin-bottom: 0;/
  );
});

test('web/app.js: 纯增删块不高亮纯空白文本节点（避免引用/列表多余空行）', () => {
  const js = readWeb('app.js');
  assert.match(js, /if \(!text \|\| !text\.trim\(\)\) continue;/);
});

test('web/app.css: 提交选择器自适应宽度，避免把顶栏控件挤到下一行', () => {
  const css = readWeb('app.css');
  // .op-context 不再按内容宽度撑开（flex-basis: 0），改为占满剩余空间
  assert.match(css, /\.op-context\s*\{[^}]*flex:\s*1 1 0;/);
  assert.doesNotMatch(css, /\.op-context\s*\{[^}]*flex:\s*1 1 auto;/);
  // 提交下拉可收缩，宽度随容器自适应
  assert.match(css, /\.history-select\s*\{[^}]*min-width:\s*0/);
});

test('web/app.js: 工作树选项点击切换时把当前文件路径带过去', () => {
  const js = readWeb('app.js');
  // 切换到不同工作树时传入当前路径，避免 loadWorktree 回退到默认文件（README.md）
  assert.match(js, /selectWorktree\(\s*worktree\.id\s*,\s*\{\s*path:\s*state\.currentPath\s*\}\s*\)/);
  // 不得再出现只传 id 的旧调用形态
  assert.doesNotMatch(js, /selectWorktree\(\s*worktree\.id\s*\)/);
});

test('web/app.js: 含行内标记的块也做词级高亮（保留行内结构）', () => {
  const js = readWeb('app.js');
  // 新增的三个内联 token 辅助函数必须存在
  assert.match(js, /function buildInlineTokens\(/);
  assert.match(js, /function inlineElSignature\(/);
  assert.match(js, /function buildInlineSideFragment\(/);
  // renderTokenSide 必须调用新的内联侧片段生成器
  assert.match(js, /function renderTokenSide\(oldNode, newNode, side\) \{[\s\S]*?buildInlineSideFragment\(oldNode, newNode, side\)/);
  // renderTokenSide 不得再出现「非纯文本即整块克隆」的提前返回
  assert.doesNotMatch(
    js,
    /if \(!isPureTextBlock\(oldNode\) \|\| !isPureTextBlock\(newNode\)\)\s*\{\s*return cloneFull/
  );
});

/* ---------- 静态站点导出（mdview build） ---------- */

test('web/static-runtime.js: 存在并实现 API 静态重定向与 base64url', () => {
  const runtime = readWeb('static-runtime.js');
  assert.ok(runtime.length > 0, 'web/static-runtime.js 应为非空文件');
  assert.match(runtime, /__MDVIEW_STATIC__/);
  assert.match(runtime, /api\/doc\//);
  assert.match(runtime, /base64url|b64url/);
  assert.match(runtime, /EventSource/);
  // 静态模式下 diff / history / commit-diff 走合成 JSON 兜底
  assert.match(runtime, /commit-diff/);
  assert.match(runtime, /new Response\(/);
});

test('web/app.js: 含静态模式守卫与查询参数路由', () => {
  const js = readWeb('app.js');
  assert.match(js, /__MDVIEW_STATIC__/);
  assert.match(js, /const STATIC\b/);
  assert.match(js, /is-static/);
  // readRoute/writeRoute 在静态模式改用 ?doc= 查询参数路由
  assert.match(js, /\?doc=/);
  assert.match(js, /searchParams|URLSearchParams/);
});

test('web/app.css: 含 body.is-static 隐藏本地功能样式', () => {
  const css = readWeb('app.css');
  assert.match(css, /body\.is-static/);
  assert.match(css, /body\.is-static\s+\.view-switch/);
  assert.match(css, /body\.is-static\s+#wt-select/);
});

test('web/app.css: 主滚动交回文档根，顶栏 sticky 且以 --topbar-h 固定高度偏移', () => {
  const css = readWeb('app.css');
  // 顶栏高度以自定义属性承载，供各粘性栏位统一引用
  assert.match(css, /--topbar-h/);
  // .topbar 主规则改为粘性吸顶（避免误匹配 .topbar-controls 等）
  assert.match(css, /\.topbar\s*\{[^}]*position:\s*sticky/);
  assert.match(css, /\.topbar\s*\{[^}]*top:\s*0\b/);
});

test('web/app.css: .content 主规则不再自建滚动、body 主规则不再裁剪溢出', () => {
  const css = readWeb('app.css');
  // .content 主规则不得再出现 overflow-y: auto / overscroll-behavior（[^}]* 限定在单条规则内，不误伤打印段）
  assert.doesNotMatch(css, /\.content\s*\{[^}]*overflow-y:\s*auto/);
  assert.doesNotMatch(css, /\.content\s*\{[^}]*overscroll-behavior/);
  assert.match(css, /\.content\s*\{[^}]*overflow:\s*visible/);
  // body 主规则不再用 overflow: hidden 裁剪整页
  assert.doesNotMatch(css, /body\s*\{[^}]*overflow:\s*hidden/);
  // body 改为 min-height: 100vh，不再锁定 100vh 高（(?<!min-) 排除 min-height 的误伤）
  assert.match(css, /body\s*\{[^}]*min-height:\s*100vh/);
  assert.doesNotMatch(css, /(?<!min-)height:\s*100vh/);
});

test('web/app.js: 用 sessionStorage 记住并恢复每个文档的滚动位置', () => {
  const js = readWeb('app.js');
  // 依赖 sessionStorage 做按文档的滚动位置记忆
  assert.match(js, /sessionStorage/);
  // 三个核心工具函数
  assert.match(js, /function saveCurrentScroll\s*\(/);
  assert.match(js, /function readSavedScroll\s*\(/);
  assert.match(js, /function scrollToSaved\s*\(/);
  // 关闭浏览器原生滚动恢复，改为手动控制
  assert.match(js, /scrollRestoration\s*=\s*["']manual["']/);
  // openDoc 渲染前读取本档已保存的滚动位置
  assert.match(js, /readSavedScroll\(\s*worktreeId\s*,\s*path\s*\)/);
});

/* ---------- Lucide 图标入库与 UI 重构 ---------- */

test('web/index.html: 引入 Lucide 且含新增控件与图标占位', () => {
  const html = readWeb('index.html');
  assert.match(html, /vendor\/lucide\.min\.js/);
  assert.match(html, /id="sides-toggle"/);
  assert.match(html, /id="tree-expand-all"/);
  assert.match(html, /id="tree-collapse-all"/);
  assert.match(html, /id="tree-locate-current"/);
  assert.match(html, /data-lucide="file-text"/);
  assert.match(html, /data-lucide="file-diff"/);
  assert.match(html, /data-lucide="git-graph"/);
  assert.match(html, /data-lucide="chevrons-left-right"/);
  assert.match(html, /data-lucide="chevrons-up-down"/);
  assert.match(html, /data-lucide="chevrons-down-up"/);
  assert.doesNotMatch(html, /class="brand"/);
});

test('web/app.js: Lucide 集成与两侧折叠/目录操作函数', () => {
  const js = readWeb('app.js');
  assert.match(js, /createIcons/);
  assert.match(js, /function refreshIcons\s*\(/);
  assert.match(js, /function toggleSides\s*\(/);
  assert.match(js, /sides-collapsed/);
  assert.match(js, /chevrons-right-left/);
  assert.match(js, /function expandAllDirs\s*\(/);
  assert.match(js, /function collapseAllDirs\s*\(/);
  assert.match(js, /function locateCurrentDoc\s*\(/);
});

test('web/index.html: 两侧折叠按钮位于工作树选择左侧', () => {
  const html = readWeb('index.html');
  assert.match(html, /class="topbar-controls"[\s\S]*id="sides-toggle"[\s\S]*id="wt-select"/);
});

test('web/app.css: 变更导航为整体组件、历史下拉面板够宽', () => {
  const css = readWeb('app.css');
  assert.match(css, /\.diff-nav\s*\{[^}]*border-radius:\s*var\(--radius-pill\)/);
  assert.match(css, /\.diff-nav\s*\{[^}]*background:\s*var\(--surface\)/);
  assert.match(css, /\.history-menu\s*\{[^}]*width:\s*max-content/);
  assert.match(css, /\.history-menu\s*\{[^}]*min-width:\s*min\(92vw, 640px\)/);
  assert.match(css, /\.history-menu\s*\{[^}]*max-width:\s*min\(96vw, 1100px\)/);
});

test('web/app.js: 变更导航为 chevron 左右 + 当前/总数（无变更 N/A）', () => {
  const js = readWeb('app.js');
  assert.match(js, /chevron-left/);
  assert.match(js, /chevron-right/);
  assert.match(js, /N\/A/);
});

test('web/app.css: 双侧折叠/目录操作/居中空态/历史下拉样式，TOC 无竖线', () => {
  const css = readWeb('app.css');
  assert.match(css, /body\.sides-collapsed/);
  assert.match(css, /\.tree-action/);
  assert.match(css, /\.sidebar-actions/);
  assert.match(css, /\.panel-centered/);
  assert.match(css, /\.history-menu/);
  assert.doesNotMatch(css, /\.toc-list\s*\{[^}]*border-left/);
});

test('package.json: lucide 作为开发依赖入库', () => {
  const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
  assert.ok(pkg.devDependencies && pkg.devDependencies.lucide, 'devDependencies 应包含 lucide');
});

test('web/app.css: 全局统一使用等宽字体（优先 Maple Mono NF CN）', () => {
  const css = readWeb('app.css');
  assert.match(css, /--font-sans:\s*"Maple Mono NF CN"[^;]*monospace/);
  assert.match(css, /--font-mono:\s*"Maple Mono NF CN"[^;]*monospace/);
});

test('web/app.js: 提交时间格式为 yyyy/mm/dd HH:MM 且零补位、无年月日', () => {
  const js = readWeb('app.js');
  assert.match(js, /function formatMtime[\s\S]*padStart\(2,\s*"0"\)/);
  assert.match(js, /\$\{y\}\/\$\{mo\}\/\$\{d\}/);
  assert.doesNotMatch(js, /dateStyle:\s*"medium"/);
});

/* ---------- 字体选择功能 ---------- */

test('web/app.css: 默认字体第二家族为 LXGW WenKai Mono', () => {
  const css = readWeb('app.css');
  assert.match(css, /--font-sans:\s*"Maple Mono NF CN",\s*"LXGW WenKai Mono"/);
  assert.match(css, /--font-mono:\s*"Maple Mono NF CN",\s*"LXGW WenKai Mono"/);
});

test('web/index.html: 含字体选择入口与弹窗结构', () => {
  const html = readWeb('index.html');
  assert.match(html, /id="font-open"/);
  assert.match(html, /data-lucide="a-large-small"/);
  assert.match(html, /id="font-modal"/);
  assert.match(html, /id="font-mono-toggle"/);
  assert.match(html, /data-lucide="letter-spacing"/);
  assert.match(html, /id="font-filter"/);
  assert.match(html, /id="font-list"/);
});

test('web/app.js: 含字体选择逻辑（枚举/等宽判断/应用/持久化）', () => {
  const js = readWeb('app.js');
  assert.match(js, /function openFontModal\s*\(/);
  assert.match(js, /function applyFontFamily\s*\(/);
  assert.match(js, /function isMonospaceFont\s*\(/);
  assert.match(js, /mdview\.fontFamily/);
  assert.match(js, /queryLocalFonts/);
  assert.match(js, /\/api\/fonts/);
});

test('web/app.css: 含字体弹窗样式且静态站隐藏入口', () => {
  const css = readWeb('app.css');
  assert.match(css, /\.font-modal\b/);
  assert.match(css, /\.font-list\b/);
  assert.match(css, /\.font-option\b/);
  assert.match(css, /body\.is-static #font-open/);
});

test('web/app.js: diff 导航单处变更不禁用（仅 0 处禁用）', () => {
  const js = readWeb('app.js');
  assert.match(js, /const disabled = total === 0;/);
  assert.doesNotMatch(js, /total <= 1/);
});

test('web/app.js: diff 导航随滚动同步当前改动', () => {
  const js = readWeb('app.js');
  assert.match(js, /let activeDiffNav = null;/);
  assert.match(js, /activeDiffNav = \{ sync \};/);
  assert.match(js, /activeDiffNav\.sync\(\)/);
  assert.match(js, /window\.innerHeight \* 0\.5/);
});

/* ---------- 未提交 diff 被提交后自动跟随到对应提交 ---------- */

test('web/app.js: diff 视图轮询检查文件是否已被提交', () => {
  const js = readWeb('app.js');
  assert.match(js, /function startDiffFollowWatch\s*\(/);
  assert.match(js, /function stopDiffFollowWatch\s*\(/);
  assert.match(js, /setInterval\(checkCommittedDiff/);
});

test('web/app.js: 以最新提交的 newHtml 比对识别「刚提交」', () => {
  const js = readWeb('app.js');
  assert.match(js, /\/api\/commit-diff\?wt=/);
  assert.match(js, /lastDiffSnapshot/);
  assert.match(js, /cd\.newHtml === snapshot\.newHtml/);
});

test('web/app.js: 自动跟随到提交并恢复阅读位置', () => {
  const js = readWeb('app.js');
  assert.match(js, /switchView\("history"\)/);
  assert.match(js, /pendingFollowScroll/);
  assert.match(js, /scrollToSaved\(/);
});

test('web/app.js: clearOpContext 内停止 diff 跟随轮询', () => {
  const js = readWeb('app.js');
  assert.match(js, /function clearOpContext\(\)\s*\{[\s\S]*?stopDiffFollowWatch\(\)/);
});

/* ---------- Mermaid flowchart 按正文列宽自适应 ---------- */

test('web/app.js: mermaid 按正文列宽计算 flowchart wrappingWidth', () => {
  const js = readWeb('app.js');
  // 换行宽度由正文容器的 clientWidth 推导，且有上下限兜底（窄屏 280、宽屏封顶 1200）。
  assert.match(js, /els\.docBody && els\.docBody\.clientWidth/);
  assert.match(js, /Math\.max\(280, Math\.min\(1200, bodyWidth - 80\)\)/);
  // 计算出的 wrapWidth 真正传入 flowchart 配置，并保留 useMaxWidth 以在窄屏整体缩放不溢出。
  assert.match(
    js,
    /flowchart:\s*\{\s*wrappingWidth:\s*wrapWidth,\s*useMaxWidth:\s*true\s*\}/
  );
  // flowchart 配置里不硬编码 120（改用推导出的 wrapWidth）。
  assert.doesNotMatch(js, /flowchart:\s*\{\s*wrappingWidth:\s*120\b/);
});

test('web/app.js: 窗口 resize 防抖后按新列宽重画 mermaid（仅预览且有图时）', () => {
  const js = readWeb('app.js');
  assert.match(js, /function scheduleMermaidReflow\s*\(/);
  // 轻量防抖：先清旧定时器，200ms 后再重画。
  assert.match(
    js,
    /function scheduleMermaidReflow\s*\(\)\s*\{[\s\S]*?clearTimeout\(mermaidResizeTimer\)[\s\S]*?\}, 200\);/
  );
  // 仅在预览视图且存在 .mermaid 图时才重画。
  assert.match(js, /state\.viewMode !== "preview"\) return;/);
  assert.match(js, /els\.docBody\.querySelector\("\.mermaid"\)/);
  // resize 监听里接入防抖重画。
  assert.match(js, /addEventListener\("resize"[\s\S]{0,200}?scheduleMermaidReflow\(\)/);
});
