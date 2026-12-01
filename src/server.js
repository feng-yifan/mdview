// HTTP 服务：静态资源 + API + SSE，含路径安全校验与安全响应头。
import { createServer as createHttpServer } from 'node:http';
import { readFile, stat } from 'node:fs/promises';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { DEFAULT_HOST, DEFAULT_PORT, isMarkdownPath } from './config.js';
import { scanTree } from './scan.js';
import { renderMarkdown } from './render.js';
import {
  GitError,
  getCommitDiff,
  getFileContentAt,
  getFileHistory,
  getWorkingTreeDiff
} from './git.js';
import { getVersion, isPathInside, realpathOrNull, toPosix } from './util.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const PKG_WEB_DIR = path.resolve(HERE, '..', 'web');
const execFileAsync = promisify(execFile);

const SECURITY_HEADERS = {
  'X-Content-Type-Options': 'nosniff',
  'Content-Security-Policy':
    "default-src 'self'; style-src 'self' 'unsafe-inline'; script-src 'self'; img-src 'self' data:"
};

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.map': 'application/json; charset=utf-8',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2'
};

function mimeFor(file) {
  return MIME[path.extname(file).toLowerCase()] || 'application/octet-stream';
}

function applySecurityHeaders() {
  return { ...SECURITY_HEADERS };
}

function sendJson(res, status, body) {
  const payload = JSON.stringify(body);
  res.writeHead(status, {
    ...applySecurityHeaders(),
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(payload)
  });
  res.end(payload);
}

function sendError(res, status, code, message) {
  sendJson(res, status, { error: message, code });
}

function notFound(res) {
  sendError(res, 404, 'NOT_FOUND', '未找到');
}

function badRequest(res, message = '请求参数无效') {
  sendError(res, 400, 'BAD_REQUEST', message);
}

async function serveFile(res, filePath, status = 200) {
  let data;
  try {
    data = await readFile(filePath);
  } catch {
    return notFound(res);
  }
  res.writeHead(status, {
    ...applySecurityHeaders(),
    'Content-Type': mimeFor(filePath),
    'Content-Length': data.length
  });
  res.end(data);
}

function publicWorktree(wt) {
  return {
    id: wt.id,
    path: wt.path,
    label: wt.label,
    branch: wt.branch ?? null,
    head: wt.head ?? null,
    isCurrent: Boolean(wt.isCurrent),
    isMain: Boolean(wt.isMain),
    available: wt.available !== false
  };
}

/** 枚举本机字体族（fc-list；不可用时返回空数组，由前端降级）。 */
async function handleFonts(res) {
  try {
    const { stdout } = await execFileAsync('fc-list', ['--format', '%{family}\n'], {
      timeout: 5000,
      maxBuffer: 8 * 1024 * 1024
    });
    // 每个字体可能带多个别名（如「霞鹜文楷等宽, LXGW WenKai Mono」）；
    // 优先取 ASCII 别名，便于搜索与在 CSS 中按英文名引用。
    const seen = new Set();
    const fonts = [];
    for (const line of String(stdout).split('\n')) {
      const names = line
        .split(',')
        .map((name) => name.trim())
        .filter(Boolean);
      if (!names.length) continue;
      const chosen = names.find((name) => /^[\x20-\x7E]+$/.test(name)) || names[0];
      if (seen.has(chosen)) continue;
      seen.add(chosen);
      fonts.push(chosen);
    }
    fonts.sort((a, b) => a.localeCompare(b, 'zh'));
    return sendJson(res, 200, { fonts });
  } catch {
    return sendJson(res, 200, { fonts: [] });
  }
}

function buildInfo(state) {
  const worktrees = state.worktrees.map(publicWorktree);
  let currentWorktreeId = worktrees.findIndex((w) => w.isCurrent);
  if (currentWorktreeId < 0) currentWorktreeId = worktrees.length ? 0 : -1;
  return {
    version: state.version,
    launchDir: state.launchDir,
    isGitRepo: Boolean(state.isGitRepo),
    worktrees,
    currentWorktreeId,
    title: state.title,
    options: {
      theme: state.options.theme,
      worktreesEnabled: state.options.worktreesEnabled
    }
  };
}

function parseWt(param) {
  if (param === null || param === undefined || param === '') return null;
  if (!/^\d+$/.test(String(param).trim())) return null;
  const n = Number(param);
  return Number.isInteger(n) ? n : null;
}

function effectiveRootFor(state, wt) {
  const base = path.resolve(wt.path);
  if (!state.root) return base;
  const resolved = path.resolve(base, state.root);
  return isPathInside(base, resolved) ? resolved : base;
}

async function handleTree(res, state, url) {
  const wtId = parseWt(url.searchParams.get('wt'));
  if (wtId === null || !state.worktrees[wtId]) return badRequest(res, 'wt 参数缺失或越界');
  const wt = state.worktrees[wtId];
  const root = effectiveRootFor(state, wt);
  const ignore = Array.isArray(state.ignore) ? state.ignore : [];
  const tree = scanTree(root, { ignore });
  const relRoot = toPosix(path.relative(path.resolve(wt.path), root)) || '.';
  sendJson(res, 200, { worktreeId: wtId, root: relRoot, tree });
}

/**
 * 解析并安全校验文档目标（/api/doc 与只读 git 接口共用）。
 * 行为与旧 handleDoc 等价：wt 校验 + realpath + 越界/404 判定 + md/真实文件判定。
 * @returns {Promise<object>} 失败返回 { error: { status, code, message } }；
 *   成功返回 { wt, wtId, rel, baseReal, real, st }。
 */
async function resolveDocTarget(state, wtId, rel) {
  if (wtId === null || !state.worktrees[wtId]) {
    return { error: { status: 400, code: 'BAD_REQUEST', message: 'wt 参数缺失或越界' } };
  }
  if (rel === null || rel === undefined || rel === '') {
    return { error: { status: 400, code: 'BAD_REQUEST', message: 'path 参数缺失' } };
  }
  if (rel.includes('\0')) {
    return { error: { status: 400, code: 'BAD_REQUEST', message: 'path 含非法字符' } };
  }
  if (path.isAbsolute(rel) || /^[a-zA-Z]:[\\/]/.test(rel)) {
    return { error: { status: 400, code: 'BAD_REQUEST', message: 'path 必须为相对路径' } };
  }

  const wt = state.worktrees[wtId];
  const baseReal = realpathOrNull(path.resolve(wt.path));
  if (!baseReal) {
    return { error: { status: 404, code: 'NOT_FOUND', message: '未找到' } };
  }

  const candidate = path.resolve(baseReal, rel);
  if (!isPathInside(baseReal, candidate)) {
    return { error: { status: 400, code: 'BAD_REQUEST', message: 'path 越出工作树根目录' } };
  }

  const real = realpathOrNull(candidate);
  if (!real) {
    return { error: { status: 404, code: 'NOT_FOUND', message: '未找到' } };
  }
  if (!isPathInside(baseReal, real)) {
    return { error: { status: 400, code: 'BAD_REQUEST', message: 'path 越出工作树根目录（符号链接）' } };
  }

  let st;
  try {
    st = await stat(real);
  } catch {
    return { error: { status: 404, code: 'NOT_FOUND', message: '未找到' } };
  }
  if (!st.isFile() || !isMarkdownPath(real)) {
    return { error: { status: 404, code: 'NOT_FOUND', message: '未找到' } };
  }

  return { wt, wtId, rel, baseReal, real, st };
}

function sendTargetError(res, error) {
  return sendError(res, error.status, error.code, error.message);
}

async function handleDoc(res, state, url) {
  const wtId = parseWt(url.searchParams.get('wt'));
  const rel = url.searchParams.get('path');
  const target = await resolveDocTarget(state, wtId, rel);
  if (target.error) return sendTargetError(res, target.error);

  let raw;
  try {
    raw = await readFile(target.real, 'utf8');
  } catch {
    return notFound(res);
  }

  const rendered = renderMarkdown(raw, { path: target.rel });
  sendJson(res, 200, {
    worktreeId: wtId,
    path: toPosix(target.rel),
    title: rendered.title,
    frontmatter: rendered.frontmatter,
    frontmatterRaw: rendered.frontmatterRaw,
    html: rendered.html,
    toc: rendered.toc,
    mtime: target.st.mtime.toISOString(),
    branch: target.wt.branch ?? null
  });
}

const SHA_RE = /^[0-9a-fA-F]{4,40}$/;

async function handleDiff(res, state, url) {
  const wtId = parseWt(url.searchParams.get('wt'));
  const rel = url.searchParams.get('path');
  const target = await resolveDocTarget(state, wtId, rel);
  if (target.error) return sendTargetError(res, target.error);

  // 仅用其判定 gitRepo / status / hasChanges（diff 文本自身不再返回）。
  const statusInfo = await getWorkingTreeDiff({
    repoDir: target.baseReal,
    relPath: target.rel
  });

  // 非 git：按契约降级，oldHtml / newHtml 均为空串。
  if (!statusInfo.gitRepo) {
    return sendJson(res, 200, {
      worktreeId: wtId,
      path: toPosix(target.rel),
      gitRepo: false,
      status: 'none',
      hasChanges: false,
      oldHtml: '',
      newHtml: ''
    });
  }

  // 新版本：工作区当前文件内容渲染为 HTML。
  let newContent;
  try {
    newContent = await readFile(target.real, 'utf8');
  } catch {
    return notFound(res);
  }
  const newHtml = renderMarkdown(newContent, { path: target.rel }).html;

  // 旧版本：HEAD 中该文件内容渲染；文件不在 HEAD（新增 / 未跟踪）→ 空串。
  const oldContent = await getFileContentAt({
    repoDir: target.baseReal,
    relPath: target.rel,
    rev: 'HEAD'
  });
  const oldHtml = oldContent != null ? renderMarkdown(oldContent, { path: target.rel }).html : '';

  sendJson(res, 200, {
    worktreeId: wtId,
    path: toPosix(target.rel),
    gitRepo: true,
    status: statusInfo.status,
    hasChanges: statusInfo.hasChanges,
    oldHtml,
    newHtml
  });
}

async function handleHistory(res, state, url) {
  const wtId = parseWt(url.searchParams.get('wt'));
  const rel = url.searchParams.get('path');
  const target = await resolveDocTarget(state, wtId, rel);
  if (target.error) return sendTargetError(res, target.error);

  const result = await getFileHistory({
    repoDir: target.baseReal,
    relPath: target.rel,
    limit: 200
  });
  sendJson(res, 200, {
    worktreeId: wtId,
    path: toPosix(target.rel),
    gitRepo: result.gitRepo,
    commits: result.commits
  });
}

async function handleCommitDiff(res, state, url) {
  const wtId = parseWt(url.searchParams.get('wt'));
  const rel = url.searchParams.get('path');
  const sha = url.searchParams.get('sha');

  // sha 先校验格式；非法直接 400（不进入路径校验）。
  if (sha === null || !SHA_RE.test(sha)) {
    return badRequest(res, 'sha 参数缺失或格式无效');
  }

  const target = await resolveDocTarget(state, wtId, rel);
  if (target.error) return sendTargetError(res, target.error);

  try {
    // 复用 getCommitDiff 取完整 sha 与元信息（其 diff 文本不再使用）。
    const meta = await getCommitDiff({
      repoDir: target.baseReal,
      relPath: target.rel,
      sha
    });

    // 新版本 = 该提交中该文件内容；旧版本 = 父提交中的内容。
    const newContent = await getFileContentAt({
      repoDir: target.baseReal,
      relPath: target.rel,
      rev: meta.sha
    });
    const oldContent = await getFileContentAt({
      repoDir: target.baseReal,
      relPath: target.rel,
      rev: `${meta.sha}^`
    });

    // 缺失（根提交 / 文件在当时不存在）→ 渲染空串。
    const newHtml = newContent != null ? renderMarkdown(newContent, { path: target.rel }).html : '';
    const oldHtml = oldContent != null ? renderMarkdown(oldContent, { path: target.rel }).html : '';

    sendJson(res, 200, {
      worktreeId: wtId,
      path: toPosix(target.rel),
      sha: meta.sha,
      shortSha: meta.shortSha,
      subject: meta.subject,
      author: meta.author,
      date: meta.date,
      oldHtml,
      newHtml
    });
  } catch (err) {
    if (err instanceof GitError) {
      return sendError(res, err.status, err.code, err.message);
    }
    throw err;
  }
}

function handleSse(req, res, server) {
  res.writeHead(200, {
    ...applySecurityHeaders(),
    'Content-Type': 'text/event-stream; charset=utf-8',
    'Cache-Control': 'no-cache',
    Connection: 'keep-alive',
    'X-Accel-Buffering': 'no'
  });
  res.flushHeaders?.();

  server.sseClients.add(res);

  // Send an initial comment immediately so the browser's EventSource fires `open`
  // without waiting for the first real event or the 20s heartbeat.
  try {
    res.write(': connected\n\n');
  } catch {
    /* ignore */
  }

  const timer = setInterval(() => {
    try {
      res.write(': ping\n\n');
    } catch {
      /* ignore */
    }
  }, 20000);
  if (typeof timer.unref === 'function') timer.unref();

  const cleanup = () => {
    clearInterval(timer);
    server.sseClients.delete(res);
  };
  req.on('close', cleanup);
  req.on('error', cleanup);
  res.on('error', cleanup);
}

async function handleRequest(req, res, state, server) {
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    return sendError(res, 405, 'BAD_REQUEST', '仅支持 GET');
  }

  let url;
  try {
    url = new URL(req.url, 'http://localhost');
  } catch {
    return badRequest(res);
  }

  const pathname = url.pathname;

  try {
    if (pathname === '/api/info') return sendJson(res, 200, buildInfo(state));
    if (pathname === '/api/tree') return await handleTree(res, state, url);
    if (pathname === '/api/doc') return await handleDoc(res, state, url);
    if (pathname === '/api/diff') return await handleDiff(res, state, url);
    if (pathname === '/api/history') return await handleHistory(res, state, url);
    if (pathname === '/api/commit-diff') return await handleCommitDiff(res, state, url);
    if (pathname === '/api/fonts') return await handleFonts(res);
    if (pathname === '/api/events') return handleSse(req, res, server);

    if (pathname === '/') return await serveFile(res, path.join(state.webDir, 'index.html'));
    if (pathname === '/app.js') return await serveFile(res, path.join(state.webDir, 'app.js'));
    if (pathname === '/app.css') return await serveFile(res, path.join(state.webDir, 'app.css'));

    // SPA 路由兜底：文档路径（/w/<id>/... 或任意 *.md）返回应用外壳，由前端解析。
    if (pathname.startsWith('/w/') || /\.(md|markdown)$/i.test(pathname)) {
      return await serveFile(res, path.join(state.webDir, 'index.html'));
    }

    if (pathname.startsWith('/vendor/')) {
      let rel;
      try {
        rel = decodeURIComponent(pathname.slice('/vendor/'.length));
      } catch {
        return notFound(res);
      }
      const vendorDir = path.join(state.webDir, 'vendor');
      const target = path.resolve(vendorDir, rel);
      if (!isPathInside(vendorDir, target)) return notFound(res);
      return await serveFile(res, target);
    }

    return notFound(res);
  } catch (err) {
    // 已写出的响应不能再改，避免二次写头。
    if (!res.headersSent) {
      sendError(res, 500, 'INTERNAL', '服务器内部错误');
    } else {
      try {
        res.end();
      } catch {
        /* ignore */
      }
    }
    return undefined;
  }
}

/** 构建内部状态（对测试与 CLI 都友好）。 */
function buildState(opts = {}) {
  const options = opts.options || {};
  return {
    version: opts.version || getVersion(),
    launchDir: path.resolve(opts.launchDir || process.cwd()),
    isGitRepo: opts.isGitRepo !== undefined ? Boolean(opts.isGitRepo) : false,
    worktrees: Array.isArray(opts.worktrees) ? opts.worktrees : [],
    title: opts.title || 'mdview',
    options: {
      theme: options.theme || 'auto',
      worktreesEnabled: options.worktreesEnabled !== undefined ? Boolean(options.worktreesEnabled) : true
    },
    root: opts.root !== undefined ? opts.root : options.root ?? null,
    ignore: Array.isArray(opts.ignore) ? opts.ignore.slice() : options.ignore || [],
    webDir: opts.webDir ? path.resolve(opts.webDir) : PKG_WEB_DIR
  };
}

/** 创建 http.Server，附带 SSE 客户端集合与 broadcast 接口。 */
export function createServer(opts = {}) {
  const state = buildState(opts);
  const server = createHttpServer((req, res) => {
    handleRequest(req, res, state, server);
  });

  server.sseClients = new Set();
  server.state = state;

  /** 向全部 SSE 客户端广播；可传事件对象或已格式化的字符串。 */
  server.broadcast = (event) => {
    const frame = typeof event === 'string' ? event : `data: ${JSON.stringify(event)}\n\n`;
    for (const client of server.sseClients) {
      try {
        client.write(frame);
      } catch {
        /* ignore */
      }
    }
  };

  /** 运行时替换工作树列表（供 watch/CLI 刷新）。 */
  server.updateWorktrees = (worktrees) => {
    state.worktrees = Array.isArray(worktrees) ? worktrees : [];
  };

  return server;
}

// 默认端口被占用时最多向后尝试的端口数量（4317 → 4416）。
const MAX_PORT_ATTEMPTS = 100;

function listenOnce(server, port, host) {
  return new Promise((resolve, reject) => {
    const onError = (err) => {
      server.removeListener('listening', onListening);
      reject(err);
    };
    const onListening = () => {
      server.removeListener('error', onError);
      resolve();
    };
    server.once('error', onError);
    server.once('listening', onListening);
    server.listen(port, host);
  });
}

function describeUrl(host, port) {
  const displayHost = host === '0.0.0.0' || host === '::' ? '127.0.0.1' : host;
  const shownHost = displayHost.includes(':') ? `[${displayHost}]` : displayHost;
  return `http://${shownHost}:${port}/`;
}

/**
 * 启动服务。默认端口被占用时自动顺延到下一个空闲端口，
 * 因此可以在不同目录同时启动多个 mdview 实例。
 * 返回 { server, port, host, url, broadcast, requestedPort, autoSwitched }。
 * port 为 0 时使用系统分配的实际端口。
 */
export async function startServer(opts = {}) {
  const requestedPort = opts.port === undefined ? DEFAULT_PORT : Number(opts.port);
  const host = opts.host || DEFAULT_HOST;
  const autoPort = opts.autoPort !== false;
  const canIncrement = autoPort && requestedPort !== 0;
  const attempts = canIncrement ? MAX_PORT_ATTEMPTS : 1;
  let lastError;

  for (let i = 0; i < attempts; i += 1) {
    const tryPort = requestedPort === 0 ? 0 : requestedPort + i;
    if (tryPort > 65535) break;
    const server = createServer(opts);
    try {
      await listenOnce(server, tryPort, host);
    } catch (err) {
      lastError = err;
      try {
        server.close();
      } catch {
        /* ignore */
      }
      if (err && err.code === 'EADDRINUSE' && canIncrement) continue;
      throw err;
    }
    const addr = server.address();
    const actualPort = addr && typeof addr === 'object' ? addr.port : tryPort;
    return {
      server,
      port: actualPort,
      host,
      url: describeUrl(host, actualPort),
      broadcast: server.broadcast,
      requestedPort,
      autoSwitched: actualPort !== requestedPort
    };
  }

  // 请求的端口段全部被占用：退回到系统分配的随机端口，保证仍能启动。
  if (canIncrement) {
    const server = createServer(opts);
    await listenOnce(server, 0, host);
    const addr = server.address();
    const actualPort = addr && typeof addr === 'object' ? addr.port : 0;
    return {
      server,
      port: actualPort,
      host,
      url: describeUrl(host, actualPort),
      broadcast: server.broadcast,
      requestedPort,
      autoSwitched: actualPort !== requestedPort
    };
  }

  throw lastError || new Error('无法启动服务');
}
