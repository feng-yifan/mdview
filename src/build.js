// 静态站点构建：把 Markdown 预编译为纯静态站点，供 GitHub/GitLab Pages 等静态托管发布。
// 产物契约见 docs/api-contract.md §10。全部同步写盘，风格与项目其它模块一致。
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  writeFileSync
} from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { listWorktrees } from './worktrees.js';
import { scanTree } from './scan.js';
import { renderMarkdown } from './render.js';
import { getVersion, isPathInside, toPosix } from './util.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const PKG_WEB_DIR = path.resolve(HERE, '..', 'web');

// 输出目录内用于识别「本工具生成、可安全清空」的标记文件。
const MARKER = '.mdview-static.json';

/** UTF-8 相对路径 → base64url（无填充、+→-、/→_）。 */
function base64url(p) {
  return Buffer.from(String(p), 'utf8').toString('base64url');
}

/** 递归复制目录（保留文件；跳过非常规条目）。 */
function copyDirSync(src, dest) {
  mkdirSync(dest, { recursive: true });
  for (const entry of readdirSync(src, { withFileTypes: true })) {
    const from = path.join(src, entry.name);
    const to = path.join(dest, entry.name);
    if (entry.isDirectory()) {
      copyDirSync(from, to);
    } else if (entry.isFile()) {
      copyFileSync(from, to);
    } else if (entry.isSymbolicLink()) {
      // 跟随符号链接，只复制普通文件。
      try {
        if (statSync(from).isFile()) copyFileSync(from, to);
      } catch {
        /* 断链忽略 */
      }
    }
  }
}

/** 递归统计目录内文件总字节数。 */
function dirSizeSync(dir) {
  let total = 0;
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, entry.name);
    if (entry.isDirectory()) total += dirSizeSync(p);
    else if (entry.isFile()) total += statSync(p).size;
  }
  return total;
}

/** 递归收集树中所有 file 节点。 */
function collectFileNodes(nodes, out = []) {
  for (const node of nodes) {
    if (!node) continue;
    if (node.type === 'file') {
      out.push(node);
    } else if (node.type === 'dir' && Array.isArray(node.children)) {
      collectFileNodes(node.children, out);
    }
  }
  return out;
}

/** 计算导航根：root 相对 base，越界则退回 base（对齐 server.js effectiveRootFor）。 */
function effectiveRoot(base, root) {
  if (!root) return base;
  const resolved = path.resolve(base, root);
  return isPathInside(base, resolved) ? resolved : base;
}

/** 把 index.html 的绝对资源引用改为相对，并注入静态运行时脚本。 */
function transformIndexHtml(html) {
  let out = String(html)
    .replace(/href="\/vendor\//g, 'href="vendor/')
    .replace(/src="\/vendor\//g, 'src="vendor/')
    .replace(/href="\/app\.css"/g, 'href="app.css"')
    .replace(/src="\/app\.js"/g, 'src="app.js"');

  const moduleTag = /<script type="module" src="app\.js"><\/script>/;
  if (!moduleTag.test(out)) {
    throw new Error('无法在 index.html 中定位 <script type="module" src="app.js">，无法注入 static-runtime.js');
  }
  out = out.replace(
    moduleTag,
    '<script src="static-runtime.js"></script>\n  <script type="module" src="app.js"></script>'
  );
  return out;
}

function writeJson(file, value) {
  writeFileSync(file, JSON.stringify(value, null, 2) + '\n');
}

/**
 * 校验并准备输出目录。
 * - outDir 不得等于或包含源目录（防误删）。
 * - 非空目录必须先有 .mdview-static.json 标记才允许 clean 清空。
 */
function prepareOutDir(outAbs, sourceDirs, clean) {
  for (const src of sourceDirs) {
    if (isPathInside(outAbs, src)) {
      throw new Error(`输出目录不能等于或包含源目录，已拒绝：${outAbs}`);
    }
  }

  if (existsSync(outAbs)) {
    let st;
    try {
      st = statSync(outAbs);
    } catch {
      st = null;
    }
    if (!st || !st.isDirectory()) {
      throw new Error(`输出路径已存在且不是目录：${outAbs}`);
    }
    if (clean) {
      const entries = readdirSync(outAbs);
      if (entries.length > 0) {
        const markerPath = path.join(outAbs, MARKER);
        if (!existsSync(markerPath)) {
          throw new Error(
            `输出目录非空且不含 ${MARKER} 标记，拒绝清空（请更换 --out 或手动清理）：${outAbs}`
          );
        }
        rmSync(outAbs, { recursive: true, force: true });
      }
    }
  }

  mkdirSync(outAbs, { recursive: true });
}

/**
 * 构建静态站点。
 * @param {object} [opts]
 * @param {string} [opts.dir] 源目录（缺省 cwd）
 * @param {string} [opts.outDir] 输出目录（缺省 dist，相对 cwd）
 * @param {string|null} [opts.root] 导航根（相对当前工作树）
 * @param {string[]} [opts.ignore] 额外忽略 glob
 * @param {string|null} [opts.title] 站点标题（缺省导航根目录名）
 * @param {string} [opts.theme] 主题
 * @param {boolean} [opts.clean] 是否清空已有产物（默认 true）
 * @param {string} [opts.webDir] 前端资源目录覆盖（测试用，缺省包内 web/）
 * @returns {Promise<{outDir:string, docCount:number, bytes:number, title:string}>}
 */
export async function buildSite({
  dir,
  outDir = 'dist',
  root = null,
  ignore = [],
  title = null,
  theme = 'auto',
  clean = true,
  webDir = null
} = {}) {
  const launchDir = path.resolve(dir || process.cwd());
  let dirStat;
  try {
    dirStat = statSync(launchDir);
  } catch {
    throw new Error(`目录不存在：${launchDir}`);
  }
  if (!dirStat.isDirectory()) {
    throw new Error(`不是目录：${launchDir}`);
  }

  // 取当前工作树作为基准目录（无标记时退回首个）。
  const worktrees = listWorktrees(launchDir);
  const current = worktrees.find((w) => w.isCurrent) || worktrees[0];
  const base = path.resolve(current ? current.path : launchDir);
  const effRoot = effectiveRoot(base, root);

  const siteTitle =
    title && String(title).trim() ? String(title) : path.basename(effRoot) || 'mdview';

  const webDirAbs = webDir ? path.resolve(webDir) : PKG_WEB_DIR;
  const runtimeSrc = path.join(webDirAbs, 'static-runtime.js');
  if (!existsSync(runtimeSrc)) {
    throw new Error(`缺少静态运行时脚本：${runtimeSrc}（请先由前端提供 web/static-runtime.js）`);
  }

  const outAbs = path.resolve(outDir);
  prepareOutDir(outAbs, [launchDir, base, effRoot], clean);

  // 扫描并渲染全部 Markdown。
  const tree = scanTree(effRoot, { ignore });
  const fileNodes = collectFileNodes(tree);

  const docs = [];
  for (const node of fileNodes) {
    const relPath = toPosix(node.path);
    const abs = path.join(effRoot, node.path);
    const raw = readFileSync(abs, 'utf8');
    const rendered = renderMarkdown(raw, { path: relPath });
    const st = statSync(abs);
    docs.push({
      relPath,
      data: {
        worktreeId: 0,
        path: relPath,
        title: rendered.title,
        frontmatter: rendered.frontmatter,
        frontmatterRaw: rendered.frontmatterRaw,
        html: rendered.html,
        toc: rendered.toc,
        mtime: st.mtime.toISOString(),
        branch: null
      }
    });
  }

  // index.html + 静态资源。
  const indexHtml = transformIndexHtml(readFileSync(path.join(webDirAbs, 'index.html'), 'utf8'));
  writeFileSync(path.join(outAbs, 'index.html'), indexHtml);
  copyFileSync(path.join(webDirAbs, 'app.js'), path.join(outAbs, 'app.js'));
  copyFileSync(path.join(webDirAbs, 'app.css'), path.join(outAbs, 'app.css'));
  copyFileSync(runtimeSrc, path.join(outAbs, 'static-runtime.js'));
  copyDirSync(path.join(webDirAbs, 'vendor'), path.join(outAbs, 'vendor'));

  // api/info.json
  const info = {
    version: getVersion(),
    launchDir: '.',
    isGitRepo: false,
    worktrees: [
      {
        id: 0,
        path: '.',
        label: siteTitle,
        branch: null,
        head: null,
        isCurrent: true,
        isMain: true,
        available: true
      }
    ],
    currentWorktreeId: 0,
    title: siteTitle,
    options: { theme, worktreesEnabled: false, static: true }
  };

  const apiDir = path.join(outAbs, 'api');
  const docDir = path.join(apiDir, 'doc');
  mkdirSync(docDir, { recursive: true });

  writeJson(path.join(apiDir, 'info.json'), info);
  writeJson(path.join(apiDir, 'tree.json'), { worktreeId: 0, root: '.', tree });

  for (const doc of docs) {
    writeJson(path.join(docDir, `${base64url(doc.relPath)}.json`), doc.data);
  }

  // 标记与 .nojekyll。
  writeJson(path.join(outAbs, MARKER), {
    version: getVersion(),
    builtAt: new Date().toISOString(),
    docCount: docs.length,
    title: siteTitle,
    mode: 'static'
  });
  writeFileSync(path.join(outAbs, '.nojekyll'), '');

  return {
    outDir: outAbs,
    docCount: docs.length,
    bytes: dirSizeSync(outAbs),
    title: siteTitle
  };
}
