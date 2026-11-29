// 基于 chokidar 的文件监听：内容变化发 doc 事件，增删/重命名发 tree 事件，工作树变化发 worktrees。
import { existsSync, statSync } from 'node:fs';
import path from 'node:path';
import chokidar from 'chokidar';
import { IGNORE_DIRS } from './config.js';
import { clearScanCache } from './scan.js';
import { toPosix } from './util.js';

const MD_RE = /\.(md|markdown)$/i;

function globToRegExp(glob) {
  const src = String(glob).replace(/\\/g, '/');
  let re = '';
  for (let i = 0; i < src.length; i++) {
    const c = src[i];
    if (c === '*') {
      if (src[i + 1] === '*') {
        i++;
        if (src[i + 1] === '/') {
          i++;
          re += '(?:.*/)?';
        } else {
          re += '.*';
        }
      } else {
        re += '[^/]*';
      }
    } else if (c === '?') {
      re += '[^/]';
    } else if ('.+^$(){}|[]\\'.includes(c)) {
      re += '\\' + c;
    } else {
      re += c;
    }
  }
  return new RegExp('^' + re + '$');
}

function makeIgnored(root, ignoreGlobs) {
  return function ignored(absPath) {
    const rel = toPosix(path.relative(root, absPath));
    if (!rel) return false;
    const parts = rel.split('/');
    for (const part of parts) {
      if (IGNORE_DIRS.includes(part)) return true;
    }
    for (const re of ignoreGlobs) {
      if (re.test(rel)) return true;
    }
    return false;
  };
}

/**
 * 开始监听。
 * @param {{worktrees?: Array, broadcast?: Function, options?: object, onWorktrees?: Function}} params
 * @returns {{watchers: Array, close: Function}}
 */
export function startWatch({ worktrees = [], broadcast = () => {}, options = {}, onWorktrees } = {}) {
  const watchers = [];
  const ignoreGlobs = (options.ignore || []).map(globToRegExp);
  const treeTimers = new Map();

  const emitTree = (wtId) => {
    clearTimeout(treeTimers.get(wtId));
    treeTimers.set(
      wtId,
      setTimeout(() => {
        treeTimers.delete(wtId);
        clearScanCache();
        broadcast({ type: 'tree', wt: wtId });
      }, 80)
    );
  };

  for (const wt of worktrees) {
    if (!wt || wt.available === false) continue;
    let isDir = false;
    try {
      isDir = statSync(wt.path).isDirectory();
    } catch {
      isDir = false;
    }
    if (!isDir) continue;

    const root = path.resolve(wt.path);
    const watcher = chokidar.watch(root, {
      ignoreInitial: true,
      persistent: true,
      ignored: makeIgnored(root, ignoreGlobs),
      awaitWriteFinish: { stabilityThreshold: 60, pollInterval: 20 }
    });

    const relOf = (p) => toPosix(path.relative(root, p));

    watcher.on('change', (p) => {
      if (!MD_RE.test(p)) return;
      broadcast({ type: 'doc', wt: wt.id, path: relOf(p) });
    });
    watcher.on('add', (p) => {
      if (MD_RE.test(p)) emitTree(wt.id);
    });
    watcher.on('unlink', (p) => {
      if (MD_RE.test(p)) emitTree(wt.id);
    });
    watcher.on('addDir', (p) => {
      if (path.resolve(p) !== root) emitTree(wt.id);
    });
    watcher.on('unlinkDir', (p) => {
      if (path.resolve(p) !== root) emitTree(wt.id);
    });
    watcher.on('error', () => {
      /* 单个监听失败不影响其它工作树 */
    });

    watchers.push(watcher);
  }

  // 监听主仓库 .git/worktrees，工作树增删时广播。
  const main = worktrees.find((w) => w && w.isMain) || worktrees[0];
  if (main && main.path) {
    const gitWorktreesDir = path.join(main.path, '.git', 'worktrees');
    if (existsSync(gitWorktreesDir)) {
      const wtWatcher = chokidar.watch(gitWorktreesDir, {
        ignoreInitial: true,
        persistent: true,
        depth: 2
      });
      const onWorktreesEvent = () => {
        if (typeof onWorktrees === 'function') {
          try {
            onWorktrees();
          } catch {
            /* ignore */
          }
        }
        broadcast({ type: 'worktrees' });
      };
      wtWatcher.on('addDir', onWorktreesEvent);
      wtWatcher.on('unlinkDir', onWorktreesEvent);
      wtWatcher.on('add', onWorktreesEvent);
      wtWatcher.on('unlink', onWorktreesEvent);
      wtWatcher.on('error', () => {});
      watchers.push(wtWatcher);
    }
  }

  const close = () =>
    Promise.all(
      watchers.map((w) =>
        Promise.resolve()
          .then(() => w.close())
          .catch(() => {})
      )
    ).then(() => {
      for (const t of treeTimers.values()) clearTimeout(t);
      treeTimers.clear();
    });

  return { watchers, close };
}

/** 关闭监听句柄。兼容 startWatch 返回值和 watcher 数组。 */
export async function closeWatch(handle) {
  if (!handle) return;
  if (typeof handle.close === 'function') return handle.close();
  if (Array.isArray(handle)) {
    await Promise.all(handle.map((w) => Promise.resolve(w.close()).catch(() => {})));
  }
}
