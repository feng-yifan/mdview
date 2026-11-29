import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import os from 'node:os';
import path from 'node:path';
import { startServer } from '../src/server.js';

let root;
let webDir;
let gitRepo;
let plainDir;
let server;
let baseUrl;
let firstSha;
let headSha;

function q(params) {
  return new URLSearchParams(params).toString();
}

function git(...args) {
  return execFileSync('git', ['-C', gitRepo, ...args], { encoding: 'utf8' });
}

before(async () => {
  root = mkdtempSync(path.join(os.tmpdir(), 'mdview-git-root-'));
  webDir = mkdtempSync(path.join(os.tmpdir(), 'mdview-git-web-'));
  gitRepo = path.join(root, 'repo');
  plainDir = path.join(root, 'plain');
  mkdirSync(gitRepo, { recursive: true });
  mkdirSync(plainDir, { recursive: true });
  writeFileSync(path.join(webDir, 'index.html'), '<!doctype html><title>x</title>');

  // 初始化临时 git 仓库（禁用签名，避免依赖本机 GPG 配置）。
  git('init', '-q');
  git('config', 'user.name', 'Test User');
  git('config', 'user.email', 'test@example.com');
  git('config', 'commit.gpgsign', 'false');
  git('config', 'core.quotepath', 'false');

  // 首次提交：a.md + clean.md。
  writeFileSync(path.join(gitRepo, 'a.md'), '# A\n\nalpha line\n');
  writeFileSync(path.join(gitRepo, 'clean.md'), '# Clean\n');
  writeFileSync(path.join(gitRepo, 'note.txt'), 'not markdown\n');
  git('add', '-A');
  git('commit', '-q', '-m', 'feat: add a');
  firstSha = git('rev-parse', 'HEAD').trim();

  // 第二次提交：a.md 追加 beta line。
  writeFileSync(path.join(gitRepo, 'a.md'), '# A\n\nalpha line\nbeta line\n');
  git('add', 'a.md');
  git('commit', '-q', '-m', 'fix: update a');
  headSha = git('rev-parse', 'HEAD').trim();

  // 工作区未提交改动（既有 + 也有 -）+ 未跟踪文件。
  writeFileSync(path.join(gitRepo, 'a.md'), '# A\n\nalpha modified\nbeta line\ngamma uncommitted\n');
  writeFileSync(path.join(gitRepo, 'new.md'), '# New untracked\n');

  // 非 git 目录（含一个正常 md）。
  writeFileSync(path.join(plainDir, 'doc.md'), '# Plain\n');

  const worktrees = [
    {
      id: 0,
      path: gitRepo,
      label: 'repo',
      branch: null,
      head: headSha.slice(0, 12),
      isCurrent: true,
      isMain: true,
      available: true
    },
    {
      id: 1,
      path: plainDir,
      label: 'plain',
      branch: null,
      head: null,
      isCurrent: false,
      isMain: false,
      available: true
    }
  ];

  const started = await startServer({
    version: '0.3.0',
    launchDir: gitRepo,
    isGitRepo: true,
    worktrees,
    title: 'GitTest',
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
});

// ---- /api/diff ----

test('GET /api/diff 已跟踪修改 → modified，oldHtml/newHtml 分别含旧/新内容', async () => {
  const res = await fetch(`${baseUrl}/api/diff?${q({ wt: '0', path: 'a.md' })}`);
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(body.worktreeId, 0);
  assert.equal(body.path, 'a.md');
  assert.equal(body.gitRepo, true);
  assert.equal(body.status, 'modified');
  assert.equal(body.hasChanges, true);
  // 旧字段 diff / isBinary / truncated 已移除
  assert.equal(body.diff, undefined);
  assert.equal(body.isBinary, undefined);
  assert.equal(body.truncated, undefined);
  // oldHtml = HEAD 版本；newHtml = 工作区当前版本
  assert.match(body.oldHtml, /alpha line/);
  assert.doesNotMatch(body.oldHtml, /alpha modified/);
  assert.match(body.newHtml, /alpha modified/);
  assert.match(body.newHtml, /gamma uncommitted/);
});

test('GET /api/diff 未跟踪 → untracked，oldHtml 为空', async () => {
  const res = await fetch(`${baseUrl}/api/diff?${q({ wt: '0', path: 'new.md' })}`);
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(body.gitRepo, true);
  assert.equal(body.status, 'untracked');
  assert.equal(body.hasChanges, true);
  // 文件不在 HEAD → 旧版本为空串
  assert.equal(body.oldHtml, '');
  assert.match(body.newHtml, /New untracked/);
});

test('GET /api/diff 无改动 → none，oldHtml === newHtml', async () => {
  const res = await fetch(`${baseUrl}/api/diff?${q({ wt: '0', path: 'clean.md' })}`);
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(body.gitRepo, true);
  assert.equal(body.status, 'none');
  assert.equal(body.hasChanges, false);
  // clean 时仍返回两者，且内容一致
  assert.ok(body.newHtml.length > 0);
  assert.equal(body.oldHtml, body.newHtml);
});

// ---- /api/history ----

test('GET /api/history 返回提交（新→旧、条数、字段正确）', async () => {
  const res = await fetch(`${baseUrl}/api/history?${q({ wt: '0', path: 'a.md' })}`);
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(body.worktreeId, 0);
  assert.equal(body.path, 'a.md');
  assert.equal(body.gitRepo, true);
  assert.equal(body.commits.length, 2);

  const [latest, older] = body.commits;
  assert.equal(latest.subject, 'fix: update a');
  assert.equal(older.subject, 'feat: add a');
  assert.equal(latest.sha, headSha);
  assert.equal(older.sha, firstSha);
  assert.equal(latest.shortSha, headSha.slice(0, 7));
  assert.match(latest.sha, /^[0-9a-f]{40}$/);
  assert.equal(latest.author, 'Test User');
  assert.equal(latest.authorEmail, 'test@example.com');
  assert.match(latest.date, /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:[+-]\d{2}:\d{2}|Z)$/);
});

// ---- /api/commit-diff ----

test('GET /api/commit-diff 返回父版本/提交版本 HTML 且两者不同', async () => {
  const res = await fetch(`${baseUrl}/api/commit-diff?${q({ wt: '0', path: 'a.md', sha: headSha })}`);
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(body.worktreeId, 0);
  assert.equal(body.path, 'a.md');
  assert.equal(body.sha, headSha);
  assert.equal(body.shortSha, headSha.slice(0, 7));
  assert.equal(body.subject, 'fix: update a');
  assert.equal(body.author, 'Test User');
  // 旧字段已移除
  assert.equal(body.diff, undefined);
  assert.equal(body.isBinary, undefined);
  assert.equal(body.truncated, undefined);
  // oldHtml = 父提交版本（无 beta line）；newHtml = 提交版本（含 beta line）
  assert.match(body.oldHtml, /alpha line/);
  assert.doesNotMatch(body.oldHtml, /beta line/);
  assert.match(body.newHtml, /beta line/);
  assert.notEqual(body.oldHtml, body.newHtml);
});

test('GET /api/commit-diff 根提交 → oldHtml 为空', async () => {
  const res = await fetch(`${baseUrl}/api/commit-diff?${q({ wt: '0', path: 'a.md', sha: firstSha })}`);
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(body.sha, firstSha);
  assert.equal(body.oldHtml, '');
  assert.match(body.newHtml, /alpha line/);
});

test('GET /api/commit-diff 支持短 sha', async () => {
  const short = headSha.slice(0, 7);
  const res = await fetch(`${baseUrl}/api/commit-diff?${q({ wt: '0', path: 'a.md', sha: short })}`);
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(body.sha, headSha);
});

// ---- 非 git 降级 ----

test('非 git 目录：diff → gitRepo:false，oldHtml/newHtml 均为空', async () => {
  const res = await fetch(`${baseUrl}/api/diff?${q({ wt: '1', path: 'doc.md' })}`);
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(body.gitRepo, false);
  assert.equal(body.hasChanges, false);
  assert.equal(body.status, 'none');
  assert.equal(body.oldHtml, '');
  assert.equal(body.newHtml, '');
});

test('非 git 目录：history → commits:[]', async () => {
  const res = await fetch(`${baseUrl}/api/history?${q({ wt: '1', path: 'doc.md' })}`);
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(body.gitRepo, false);
  assert.deepEqual(body.commits, []);
});

test('非 git 目录：commit-diff → 400', async () => {
  const res = await fetch(`${baseUrl}/api/commit-diff?${q({ wt: '1', path: 'doc.md', sha: headSha })}`);
  assert.equal(res.status, 400);
  assert.equal((await res.json()).code, 'BAD_REQUEST');
});

// ---- 参数校验 ----

test('非法 sha → 400 BAD_REQUEST', async () => {
  for (const sha of ['xyz', '12', 'zzzzzz']) {
    const res = await fetch(`${baseUrl}/api/commit-diff?${q({ wt: '0', path: 'a.md', sha })}`);
    assert.equal(res.status, 400, sha);
    assert.equal((await res.json()).code, 'BAD_REQUEST');
  }
});

test('缺失 sha → 400 BAD_REQUEST', async () => {
  const res = await fetch(`${baseUrl}/api/commit-diff?${q({ wt: '0', path: 'a.md' })}`);
  assert.equal(res.status, 400);
  assert.equal((await res.json()).code, 'BAD_REQUEST');
});

test('../ 越界 → 400 BAD_REQUEST（diff/history/commit-diff）', async () => {
  const cases = [
    `/api/diff?${q({ wt: '0', path: '../a.md' })}`,
    `/api/history?${q({ wt: '0', path: '../a.md' })}`,
    `/api/commit-diff?${q({ wt: '0', path: '../a.md', sha: headSha })}`
  ];
  for (const p of cases) {
    const res = await fetch(baseUrl + p);
    assert.equal(res.status, 400, p);
    assert.equal((await res.json()).code, 'BAD_REQUEST');
  }
});

test('文件不存在 → 404 NOT_FOUND', async () => {
  const cases = [
    `/api/diff?${q({ wt: '0', path: 'nope.md' })}`,
    `/api/history?${q({ wt: '0', path: 'nope.md' })}`,
    `/api/commit-diff?${q({ wt: '0', path: 'nope.md', sha: headSha })}`
  ];
  for (const p of cases) {
    const res = await fetch(baseUrl + p);
    assert.equal(res.status, 404, p);
    assert.equal((await res.json()).code, 'NOT_FOUND');
  }
});

test('非 md 文件 → 404 NOT_FOUND', async () => {
  const res = await fetch(`${baseUrl}/api/diff?${q({ wt: '0', path: 'note.txt' })}`);
  assert.equal(res.status, 404);
  assert.equal((await res.json()).code, 'NOT_FOUND');
});

test('wt 缺失/越界 → 400 BAD_REQUEST', async () => {
  const cases = [
    `/api/diff?${q({ path: 'a.md' })}`,
    `/api/history?${q({ wt: '9', path: 'a.md' })}`,
    `/api/commit-diff?${q({ wt: 'abc', path: 'a.md', sha: headSha })}`
  ];
  for (const p of cases) {
    const res = await fetch(baseUrl + p);
    assert.equal(res.status, 400, p);
    assert.equal((await res.json()).code, 'BAD_REQUEST');
  }
});
