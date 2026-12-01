import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import {
  mkdtempSync,
  mkdirSync,
  writeFileSync,
  rmSync,
  symlinkSync
} from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { startServer } from '../src/server.js';

let root;
let webDir;
let outsideDir;
let server;
let baseUrl;

function q(params) {
  return new URLSearchParams(params).toString();
}

before(async () => {
  root = mkdtempSync(path.join(os.tmpdir(), 'mdview-server-root-'));
  webDir = mkdtempSync(path.join(os.tmpdir(), 'mdview-server-web-'));
  outsideDir = mkdtempSync(path.join(os.tmpdir(), 'mdview-server-out-'));

  mkdirSync(path.join(root, 'sub', 'deep'), { recursive: true });
  writeFileSync(path.join(root, 'a.md'), '# Alpha\n\n## Sec One\n\nbody\n');
  writeFileSync(path.join(root, 'b.md'), '# B\n');
  writeFileSync(path.join(root, 'note.txt'), 'not markdown');
  writeFileSync(path.join(root, 'sub', 'c.md'), '# C\n');
  writeFileSync(path.join(root, 'sub', 'deep', 'd.md'), '# D\n');

  // 越界符号链接：指向 root 之外的 md 文件
  const outsideFile = path.join(outsideDir, 'secret.md');
  writeFileSync(outsideFile, '# outside\n');
  symlinkSync(outsideFile, path.join(root, 'escape.md'));

  writeFileSync(path.join(webDir, 'index.html'), '<!doctype html><title>x</title>');
  writeFileSync(path.join(webDir, 'app.js'), '// app');
  writeFileSync(path.join(webDir, 'app.css'), '/* css */');
  mkdirSync(path.join(webDir, 'vendor'));
  writeFileSync(path.join(webDir, 'vendor', 'highlight.min.js'), '// hljs');

  const worktrees = [
    {
      id: 0,
      path: root,
      label: 'root',
      branch: null,
      head: null,
      isCurrent: true,
      isMain: true,
      available: true
    }
  ];

  const started = await startServer({
    version: '9.9.9',
    launchDir: root,
    isGitRepo: false,
    worktrees,
    title: 'Test',
    webDir,
    options: { theme: 'auto', worktreesEnabled: true }
  });
  server = started.server;
  baseUrl = started.url.replace(/\/$/, '');
});

after(async () => {
  try {
    server?.closeAllConnections?.();
    await new Promise((resolve) => server?.close(() => resolve()));
  } catch {
    /* ignore */
  }
  rmSync(root, { recursive: true, force: true });
  rmSync(webDir, { recursive: true, force: true });
  rmSync(outsideDir, { recursive: true, force: true });
});

test('GET /api/info 返回契约结构', async () => {
  const res = await fetch(`${baseUrl}/api/info`);
  assert.equal(res.status, 200);
  assert.equal(res.headers.get('content-type'), 'application/json; charset=utf-8');
  const body = await res.json();
  assert.equal(body.version, '9.9.9');
  assert.equal(body.launchDir, root);
  assert.equal(body.isGitRepo, false);
  assert.equal(body.worktrees.length, 1);
  assert.equal(body.worktrees[0].path, root);
  assert.equal(body.currentWorktreeId, 0);
  assert.equal(body.title, 'Test');
  assert.deepEqual(body.options, { theme: 'auto', worktreesEnabled: true });
});

test('安全响应头存在', async () => {
  const res = await fetch(`${baseUrl}/api/info`);
  assert.equal(res.headers.get('x-content-type-options'), 'nosniff');
  const csp = res.headers.get('content-security-policy');
  assert.match(csp, /default-src 'self'/);
  assert.match(csp, /script-src 'self'/);
  assert.match(csp, /img-src 'self' data:/);
});

test('GET /api/tree 返回节点树与 count', async () => {
  const res = await fetch(`${baseUrl}/api/tree?${q({ wt: '0' })}`);
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(body.worktreeId, 0);
  assert.equal(body.root, '.');
  assert.ok(Array.isArray(body.tree));

  const sub = body.tree.find((n) => n.name === 'sub');
  assert.ok(sub);
  assert.equal(sub.type, 'dir');
  assert.equal(sub.count, 2);
  const files = body.tree.filter((n) => n.type === 'file').map((n) => n.name);
  assert.deepEqual(files, ['a.md', 'b.md', 'escape.md']);
});

test('GET /api/tree wt 缺失/越界 → 400', async () => {
  for (const p of ['/api/tree', `/api/tree?${q({ wt: 'abc' })}`, `/api/tree?${q({ wt: '9' })}`]) {
    const res = await fetch(`${baseUrl}${p}`);
    assert.equal(res.status, 400, p);
    assert.equal((await res.json()).code, 'BAD_REQUEST');
  }
});

test('GET /api/doc 正常返回 Doc', async () => {
  const res = await fetch(`${baseUrl}/api/doc?${q({ wt: '0', path: 'a.md' })}`);
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(body.worktreeId, 0);
  assert.equal(body.path, 'a.md');
  assert.equal(body.title, 'Alpha');
  assert.equal(body.frontmatter, null);
  assert.equal(body.branch, null);
  assert.match(body.mtime, /^\d{4}-\d{2}-\d{2}T.*Z$/);
  assert.match(body.html, /<h1 id="alpha">Alpha<\/h1>/);
  assert.deepEqual(body.toc, [{ depth: 2, text: 'Sec One', id: 'sec-one' }]);
});

test('GET /api/doc 子目录文件', async () => {
  const res = await fetch(`${baseUrl}/api/doc?${q({ wt: '0', path: 'sub/c.md' })}`);
  assert.equal(res.status, 200);
  assert.equal((await res.json()).path, 'sub/c.md');
});

test('GET /api/doc 越界 ../ → 400 BAD_REQUEST', async () => {
  const res = await fetch(`${baseUrl}/api/doc?${q({ wt: '0', path: '../secret.md' })}`);
  assert.equal(res.status, 400);
  assert.equal((await res.json()).code, 'BAD_REQUEST');
});

test('GET /api/doc 绝对路径 → 400', async () => {
  const res = await fetch(`${baseUrl}/api/doc?${q({ wt: '0', path: '/etc/passwd' })}`);
  assert.equal(res.status, 400);
  assert.equal((await res.json()).code, 'BAD_REQUEST');
});

test('GET /api/doc 符号链接逃逸 → 400', async () => {
  const res = await fetch(`${baseUrl}/api/doc?${q({ wt: '0', path: 'escape.md' })}`);
  assert.equal(res.status, 400);
  assert.equal((await res.json()).code, 'BAD_REQUEST');
});

test('GET /api/doc 不存在 → 404', async () => {
  const res = await fetch(`${baseUrl}/api/doc?${q({ wt: '0', path: 'nope.md' })}`);
  assert.equal(res.status, 404);
  assert.equal((await res.json()).code, 'NOT_FOUND');
});

test('GET /api/doc 非 md → 404', async () => {
  const res = await fetch(`${baseUrl}/api/doc?${q({ wt: '0', path: 'note.txt' })}`);
  assert.equal(res.status, 404);
  assert.equal((await res.json()).code, 'NOT_FOUND');
});

test('GET /api/doc path 缺失 → 400', async () => {
  const res = await fetch(`${baseUrl}/api/doc?${q({ wt: '0' })}`);
  assert.equal(res.status, 400);
  assert.equal((await res.json()).code, 'BAD_REQUEST');
});

test('静态资源：/app.js、/app.css、/vendor/*', async () => {
  const js = await fetch(`${baseUrl}/app.js`);
  assert.equal(js.status, 200);
  assert.match(js.headers.get('content-type'), /text\/javascript/);

  const css = await fetch(`${baseUrl}/app.css`);
  assert.equal(css.status, 200);
  assert.match(css.headers.get('content-type'), /text\/css/);

  const vendor = await fetch(`${baseUrl}/vendor/highlight.min.js`);
  assert.equal(vendor.status, 200);

  const unknownVendor = await fetch(`${baseUrl}/vendor/unknown.js`);
  assert.equal(unknownVendor.status, 404);
});

test('SPA 路由兜底：文档路径返回 index.html', async () => {
  for (const p of ['/w/0/a.md', '/a.md', '/sub/deep/d.md']) {
    const res = await fetch(baseUrl + p);
    assert.equal(res.status, 200, `${p} 应返回 200`);
    assert.match(res.headers.get('content-type'), /text\/html/);
    const text = await res.text();
    assert.match(text, /<title>x<\/title>/);
  }
  const miss = await fetch(`${baseUrl}/note.txt`);
  assert.equal(miss.status, 404);
});

test('未知路由 → 404', async () => {
  const res = await fetch(`${baseUrl}/nope`);
  assert.equal(res.status, 404);
});

test('SSE：连接后可收到广播首帧', async () => {
  const controller = new AbortController();
  const res = await fetch(`${baseUrl}/api/events`, { signal: controller.signal });
  assert.equal(res.status, 200);
  assert.match(res.headers.get('content-type'), /text\/event-stream/);
  assert.equal(res.headers.get('cache-control'), 'no-cache');

  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  const readFrame = (async () => {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) throw new Error('SSE 流提前结束');
      const text = decoder.decode(value, { stream: true });
      if (text.includes('data:')) return text;
    }
  })();
  const timeout = new Promise((_, reject) =>
    setTimeout(() => reject(new Error('SSE 等待超时')), 5000)
  );

  // 等客户端注册完毕再广播
  await new Promise((resolve) => setTimeout(resolve, 120));
  server.broadcast({ type: 'tree', wt: 0 });

  const frame = await Promise.race([readFrame, timeout]);
  assert.match(frame, /data: \{"type":"tree","wt":0\}\n\n/);

  controller.abort();
  try {
    await reader.cancel();
  } catch {
    /* ignore */
  }
});

test('GET /api/fonts 返回字体数组', async () => {
  const res = await fetch(`${baseUrl}/api/fonts`);
  assert.equal(res.status, 200);
  assert.equal(res.headers.get('content-type'), 'application/json; charset=utf-8');
  const body = await res.json();
  assert.ok(Array.isArray(body.fonts), 'fonts 应为数组');
});
