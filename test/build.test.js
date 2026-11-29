import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import {
  mkdtempSync,
  mkdirSync,
  writeFileSync,
  readFileSync,
  existsSync,
  rmSync
} from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { buildSite } from '../src/build.js';

let srcRoot;
let webDir;
let outDir;
let tmpDir;

const b64url = (p) => Buffer.from(p, 'utf8').toString('base64url');

function readJson(file) {
  return JSON.parse(readFileSync(file, 'utf8'));
}

before(() => {
  tmpDir = mkdtempSync(path.join(os.tmpdir(), 'mdview-build-'));
  srcRoot = path.join(tmpDir, 'site');
  mkdirSync(path.join(srcRoot, 'sub'), { recursive: true });

  writeFileSync(path.join(srcRoot, 'a.md'), '# Alpha\n\n## Sec One\n\nbody\n');
  writeFileSync(
    path.join(srcRoot, 'sub', 'c.md'),
    '---\nname: 子文档 C\n---\n# C Title\n\n```js\nconsole.log(1)\n```\n'
  );
  writeFileSync(path.join(srcRoot, 'note.txt'), 'not markdown');

  // 受控的前端资源目录：结构与真实 web/ 一致，便于断言相对化结果。
  webDir = path.join(tmpDir, 'web');
  mkdirSync(path.join(webDir, 'vendor'), { recursive: true });
  writeFileSync(
    path.join(webDir, 'index.html'),
    [
      '<!doctype html>',
      '<html lang="zh-CN">',
      '<head>',
      '<link rel="stylesheet" href="/vendor/highlight-light.css" />',
      '<link rel="stylesheet" href="/app.css" />',
      '<script defer src="/vendor/highlight.min.js"></script>',
      '<script type="module" src="/app.js"></script>',
      '</head>',
      '<body></body>',
      '</html>'
    ].join('\n')
  );
  writeFileSync(path.join(webDir, 'app.js'), '// app');
  writeFileSync(path.join(webDir, 'app.css'), '/* css */');
  writeFileSync(path.join(webDir, 'static-runtime.js'), '// static runtime');
  writeFileSync(path.join(webDir, 'vendor', 'highlight.min.js'), '// hljs');
  writeFileSync(path.join(webDir, 'vendor', 'highlight-light.css'), '/* light */');

  outDir = path.join(tmpDir, 'out');
});

after(() => {
  rmSync(tmpDir, { recursive: true, force: true });
});

test('buildSite 生成完整静态产物且 index.html 资源相对化', async () => {
  const result = await buildSite({ dir: srcRoot, outDir, webDir });
  assert.equal(result.docCount, 2);
  assert.equal(result.outDir, outDir);
  assert.equal(typeof result.bytes, 'number');
  assert.ok(result.bytes > 0);

  const indexPath = path.join(outDir, 'index.html');
  assert.ok(existsSync(indexPath), 'index.html 应存在');
  const html = readFileSync(indexPath, 'utf8');
  assert.match(html, /src="static-runtime\.js"/);
  assert.match(html, /href="app\.css"/);
  assert.match(html, /src="app\.js"/);
  assert.match(html, /src="vendor\//);
  assert.doesNotMatch(html, /src="\/app\.js"/);
  assert.doesNotMatch(html, /src="\/vendor\//);
  // static-runtime 必须位于模块脚本之前
  assert.ok(html.indexOf('static-runtime.js') < html.indexOf('type="module"'));

  // 标记文件与 .nojekyll
  assert.ok(existsSync(path.join(outDir, '.nojekyll')));
  const marker = readJson(path.join(outDir, '.mdview-static.json'));
  assert.equal(marker.mode, 'static');
  assert.equal(marker.docCount, 2);
  assert.ok(marker.builtAt);

  // api/info.json
  const info = readJson(path.join(outDir, 'api', 'info.json'));
  assert.equal(info.options.static, true);
  assert.equal(info.options.worktreesEnabled, false);
  assert.equal(info.isGitRepo, false);
  assert.equal(info.launchDir, '.');
  assert.equal(info.worktrees.length, 1);
  assert.equal(info.worktrees[0].path, '.');
  assert.equal(info.worktrees[0].label, info.title);
  assert.equal(info.worktrees[0].isCurrent, true);
  assert.equal(info.currentWorktreeId, 0);

  // api/tree.json
  const tree = readJson(path.join(outDir, 'api', 'tree.json'));
  assert.equal(tree.worktreeId, 0);
  assert.equal(tree.root, '.');
  assert.ok(Array.isArray(tree.tree));
  const sub = tree.tree.find((n) => n.name === 'sub');
  assert.ok(sub && sub.type === 'dir');
  const topFiles = tree.tree.filter((n) => n.type === 'file').map((n) => n.name);
  assert.deepEqual(topFiles, ['a.md']);

  // api/doc/<base64url>.json
  const docPath = path.join(outDir, 'api', 'doc', `${b64url('sub/c.md')}.json`);
  assert.ok(existsSync(docPath), '子目录文档 JSON 应存在');
  const doc = readJson(docPath);
  assert.equal(doc.path, 'sub/c.md');
  assert.equal(doc.title, '子文档 C');
  assert.equal(doc.worktreeId, 0);
  assert.equal(doc.branch, null);
  assert.match(doc.html, /<h1 id="c-title">C Title<\/h1>/);
  assert.match(doc.html, /language-js/);
  assert.match(doc.mtime, /^\d{4}-\d{2}-\d{2}T.*Z$/);

  // 资源复制
  assert.ok(existsSync(path.join(outDir, 'app.js')));
  assert.ok(existsSync(path.join(outDir, 'app.css')));
  assert.ok(existsSync(path.join(outDir, 'static-runtime.js')));
  assert.ok(existsSync(path.join(outDir, 'vendor', 'highlight.min.js')));
  assert.ok(existsSync(path.join(outDir, 'vendor', 'highlight-light.css')));
});

test('二次构建：带标记的旧产物被清空（陈旧文件被删除）', async () => {
  // 第一次构建已在上一测试生成 .mdview-static.json 标记。
  const stale = path.join(outDir, 'stale.txt');
  writeFileSync(stale, 'old');
  assert.ok(existsSync(stale));

  const result = await buildSite({ dir: srcRoot, outDir, webDir, clean: true });
  assert.equal(result.docCount, 2);
  assert.equal(existsSync(stale), false, '陈旧文件应被清除');
  assert.ok(existsSync(path.join(outDir, 'index.html')));
});

test('安全：outDir 等于源目录时拒绝构建', async () => {
  await assert.rejects(
    () => buildSite({ dir: srcRoot, outDir: srcRoot, webDir }),
    /输出目录不能等于或包含源目录/
  );
});

test('缺少 static-runtime.js 时报清晰错误', async () => {
  const brokenWeb = path.join(tmpDir, 'web-broken');
  mkdirSync(path.join(brokenWeb, 'vendor'), { recursive: true });
  writeFileSync(path.join(brokenWeb, 'index.html'), '<script type="module" src="/app.js"></script>');
  writeFileSync(path.join(brokenWeb, 'app.js'), '// app');
  writeFileSync(path.join(brokenWeb, 'app.css'), '/* css */');
  // 故意不创建 static-runtime.js
  await assert.rejects(
    () => buildSite({ dir: srcRoot, outDir: path.join(tmpDir, 'out-broken'), webDir: brokenWeb }),
    /static-runtime\.js/
  );
});
