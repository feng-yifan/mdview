import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { scanTree, clearScanCache } from '../src/scan.js';

function makeTree() {
  const root = mkdtempSync(path.join(os.tmpdir(), 'mdview-scan-'));
  mkdirSync(path.join(root, 'sub', 'deep'), { recursive: true });
  mkdirSync(path.join(root, 'empty'), { recursive: true });
  mkdirSync(path.join(root, 'node_modules'), { recursive: true });
  mkdirSync(path.join(root, '.agents'), { recursive: true });
  writeFileSync(path.join(root, 'b.md'), '# b');
  writeFileSync(path.join(root, 'a.markdown'), '# a');
  writeFileSync(path.join(root, 'ignore.txt'), 'x');
  writeFileSync(path.join(root, 'sub', 'c.md'), '# c');
  writeFileSync(path.join(root, 'sub', 'deep', 'd.md'), '# d');
  writeFileSync(path.join(root, 'empty', 'e.txt'), 'x');
  writeFileSync(path.join(root, 'node_modules', 'x.md'), '# x');
  writeFileSync(path.join(root, '.agents', 'y.md'), '# y');
  return root;
}

test('scanTree: 忽略规则、目录优先与 count', () => {
  const root = makeTree();
  try {
    const tree = scanTree(root);
    const names = tree.map((n) => n.name);
    // 只有 sub 目录（empty 无 md），目录优先，其余是顶层 md 文件（按名称排序）
    assert.deepEqual(names, ['sub', 'a.markdown', 'b.md']);
    assert.equal(tree[0].type, 'dir');
    assert.equal(tree[0].count, 2, 'sub 子树 md 数应为 2');
    assert.equal(tree[1].type, 'file');
    assert.equal(tree[1].path, 'a.markdown');

    const sub = tree[0];
    assert.deepEqual(
      sub.children.map((c) => c.name),
      ['deep', 'c.md']
    );
    assert.equal(sub.children[0].count, 1);
    assert.equal(sub.children[0].children[0].path, 'sub/deep/d.md');

    // node_modules / .agents 被默认忽略；empty 无 md 被剔除
    const flat = JSON.stringify(tree);
    assert.ok(!flat.includes('node_modules'));
    assert.ok(!flat.includes('.agents'));
    assert.ok(!flat.includes('empty'));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('scanTree: --ignore glob 过滤', () => {
  const root = makeTree();
  try {
    const tree = scanTree(root, { ignore: ['sub/**'] });
    assert.deepEqual(
      tree.map((n) => n.name),
      ['a.markdown', 'b.md']
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('scanTree: 空目录返回空数组', () => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'mdview-scan-empty-'));
  try {
    assert.deepEqual(scanTree(root), []);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('scanTree: 缓存命中与失效', () => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'mdview-scan-cache-'));
  try {
    writeFileSync(path.join(root, 'a.md'), '# a');
    const first = scanTree(root);
    const second = scanTree(root);
    assert.strictEqual(first, second, '相同参数应返回同一缓存对象');

    writeFileSync(path.join(root, 'b.md'), '# b');
    const cached = scanTree(root);
    assert.equal(cached.length, 1, '未失效前仍是缓存结果');

    clearScanCache(root);
    const refreshed = scanTree(root);
    assert.equal(refreshed.length, 2, '失效后应重新扫描到新文件');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
