import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { parseWorktreePorcelain, listWorktrees, isGitRepo } from '../src/worktrees.js';

const sha = (ch) => ch.repeat(40);

test('parseWorktreePorcelain: 多个普通工作树', () => {
  const text = [
    'worktree /repo/main',
    `HEAD ${sha('a')}`,
    'branch refs/heads/main',
    '',
    'worktree /repo/feature',
    `HEAD ${sha('b')}`,
    'branch refs/heads/feature',
    ''
  ].join('\n');

  const list = parseWorktreePorcelain(text, '/repo/feature/src');
  assert.equal(list.length, 2);

  assert.equal(list[0].id, 0);
  assert.equal(list[0].label, 'main');
  assert.equal(list[0].branch, 'main');
  assert.equal(list[0].head, 'aaaaaaaaaaaa');
  assert.equal(list[0].isMain, true);
  assert.equal(list[0].isCurrent, false);

  assert.equal(list[1].id, 1);
  assert.equal(list[1].label, 'feature');
  assert.equal(list[1].branch, 'feature');
  assert.equal(list[1].isCurrent, true);
  assert.equal(list[1].isMain, false);
});

test('parseWorktreePorcelain: detached worktree', () => {
  const text = ['worktree /repo/detached', `HEAD ${sha('c')}`, 'detached', ''].join('\n');
  const list = parseWorktreePorcelain(text, '/repo/detached');
  assert.equal(list.length, 1);
  assert.equal(list[0].branch, null);
  assert.equal(list[0].label, '(detached ccccccc)');
  assert.equal(list[0].head, 'cccccccccccc');
});

test('parseWorktreePorcelain: bare 仓库', () => {
  const text = ['worktree /srv/repo.git', 'bare', ''].join('\n');
  const list = parseWorktreePorcelain(text, '/srv/repo.git');
  assert.equal(list.length, 1);
  assert.equal(list[0].branch, null);
  assert.equal(list[0].label, '(bare)');
  assert.equal(list[0].available, false, 'bare 工作树不可浏览');
});

test('parseWorktreePorcelain: isCurrent 使用最长前缀匹配', () => {
  const text = [
    'worktree /repo/main',
    `HEAD ${sha('a')}`,
    'branch refs/heads/main',
    '',
    'worktree /repo/main-feature',
    `HEAD ${sha('b')}`,
    'branch refs/heads/main-feature',
    ''
  ].join('\n');
  const list = parseWorktreePorcelain(text, '/repo/main-feature/sub/dir');
  assert.equal(list[0].isCurrent, false, 'main 不应因前缀相近被误判');
  assert.equal(list[1].isCurrent, true);
});

test('listWorktrees: 真实 git 仓库 + 额外工作树', () => {
  const base = mkdtempSync(path.join(os.tmpdir(), 'mdview-wt-'));
  const repo = path.join(base, 'repo');
  const feature = path.join(base, 'feature');
  try {
    const git = (args, cwd) => execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
    execFileSync('git', ['init', '-b', 'main', repo], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
    git(['config', 'user.email', 'test@example.com'], repo);
    git(['config', 'user.name', 'tester'], repo);
    writeFileSync(path.join(repo, 'README.md'), '# hello\n');
    git(['add', '.'], repo);
    git(['commit', '-m', 'init'], repo);
    git(['worktree', 'add', '-b', 'feature', feature], repo);

    assert.equal(isGitRepo(repo), true);
    assert.equal(isGitRepo(feature), true);

    const fromMain = listWorktrees(repo);
    assert.equal(fromMain.length, 2);
    assert.equal(fromMain[0].isMain, true);
    assert.equal(fromMain[0].isCurrent, true);
    assert.equal(fromMain[1].isMain, false);
    assert.equal(fromMain[1].isCurrent, false);
    assert.equal(fromMain[1].branch, 'feature');

    const fromFeature = listWorktrees(feature);
    const feat = fromFeature.find((w) => w.branch === 'feature');
    const main = fromFeature.find((w) => w.branch === 'main');
    assert.equal(feat.isCurrent, true);
    assert.equal(main.isCurrent, false);
    assert.equal(main.isMain, true);
  } finally {
    rmSync(base, { recursive: true, force: true });
  }
});

test('listWorktrees: 非 Git 目录返回单个伪工作树', () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'mdview-nogit-'));
  try {
    assert.equal(isGitRepo(dir), false);
    const list = listWorktrees(dir);
    assert.equal(list.length, 1);
    assert.equal(list[0].id, 0);
    assert.equal(list[0].path, dir);
    assert.equal(list[0].branch, null);
    assert.equal(list[0].isCurrent, true);
    assert.equal(list[0].isMain, true);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
