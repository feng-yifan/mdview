// Git 工作树解析。非 Git 目录返回单个伪工作树。
import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { statSync } from 'node:fs';

/**
 * 解析 `git worktree list --porcelain` 输出（纯函数，便于测试）。
 * 可用性（available）依据路径是否存在且为目录判断。
 * @param {string} text porcelain 输出
 * @param {string} launchDir 启动目录，用于最长前缀匹配 isCurrent
 * @returns {Array<object>} Worktree 数组
 */
export function parseWorktreePorcelain(text, launchDir) {
  const launch = path.resolve(launchDir || process.cwd());
  const blocks = String(text)
    .replace(/\r\n/g, '\n')
    .split(/\n\s*\n/);

  const raw = [];
  for (const block of blocks) {
    const lines = block.split('\n').map((l) => l.trim()).filter(Boolean);
    if (!lines.length) continue;

    let wtPath = null;
    let head = null;
    let branch = null;
    let bare = false;
    let detached = false;

    for (const line of lines) {
      const sp = line.indexOf(' ');
      const key = sp === -1 ? line : line.slice(0, sp);
      const val = sp === -1 ? '' : line.slice(sp + 1).trim();
      switch (key) {
        case 'worktree':
          wtPath = val;
          break;
        case 'HEAD':
          head = val;
          break;
        case 'branch':
          branch = val.replace(/^refs\/heads\//, '');
          break;
        case 'detached':
          detached = true;
          break;
        case 'bare':
          bare = true;
          break;
        default:
          break;
      }
    }
    if (!wtPath) continue;

    // bare 仓库或路径不存在：列出但标记 unavailable。
    let available = false;
    if (!bare) {
      try {
        available = statSync(wtPath).isDirectory();
      } catch {
        available = false;
      }
    }
    raw.push({ path: wtPath, head: head || null, branch: branch || null, bare, detached, available });
  }

  const worktrees = raw.map((w, i) => ({
    id: i,
    path: path.resolve(w.path),
    label: buildLabel(w),
    branch: w.branch,
    head: w.head ? w.head.slice(0, 12) : null,
    isCurrent: false,
    isMain: i === 0,
    available: w.available
  }));

  return markCurrent(worktrees, launch);
}

/** 最长前缀匹配，标记 isCurrent。返回同一数组（就地更新）。 */
export function markCurrent(worktrees, launchDir) {
  const launch = path.resolve(launchDir || process.cwd());
  let bestIdx = -1;
  let bestLen = -1;
  worktrees.forEach((wt, i) => {
    const wp = path.resolve(wt.path);
    const inside = launch === wp || launch.startsWith(wp + path.sep);
    if (inside && wp.length > bestLen) {
      bestLen = wp.length;
      bestIdx = i;
    }
  });
  worktrees.forEach((wt, i) => {
    wt.isCurrent = i === bestIdx;
  });
  return worktrees;
}

function buildLabel(w) {
  if (w.bare) return '(bare)';
  if (w.branch) return w.branch;
  if (w.detached) return `(detached ${(w.head || '').slice(0, 7) || '?'})`;
  return path.basename(w.path) || w.path;
}

/** `git -C dir rev-parse --show-toplevel`，失败返回 null。 */
export function resolveGitRoot(dir) {
  try {
    const out = execFileSync('git', ['-C', dir, 'rev-parse', '--show-toplevel'], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore']
    });
    const p = out.trim();
    return p || null;
  } catch {
    return null;
  }
}

export function isGitRepo(dir) {
  return resolveGitRoot(dir) != null;
}

function pseudoWorktree(launchDir) {
  const p = path.resolve(launchDir || process.cwd());
  return {
    id: 0,
    path: p,
    label: path.basename(p) || p,
    branch: null,
    head: null,
    isCurrent: true,
    isMain: true,
    available: true
  };
}

/**
 * 列出 dir 所属仓库的全部工作树。非 Git 时返回单个伪工作树。
 * @param {string} dir
 * @returns {Array<object>}
 */
export function listWorktrees(dir) {
  const launch = path.resolve(dir || process.cwd());
  if (!resolveGitRoot(launch)) return [pseudoWorktree(launch)];

  let text;
  try {
    text = execFileSync('git', ['-C', launch, 'worktree', 'list', '--porcelain'], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore']
    });
  } catch {
    return [pseudoWorktree(launch)];
  }

  const list = parseWorktreePorcelain(text, launch);
  return list.length ? list : [pseudoWorktree(launch)];
}
