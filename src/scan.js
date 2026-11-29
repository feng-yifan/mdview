// 目录扫描：忽略过滤、构建仅含 Markdown 的导航树、按 zh 排序并统计。
import { readdirSync, statSync } from 'node:fs';
import path from 'node:path';
import { IGNORE_DIRS } from './config.js';
import { toPosix } from './util.js';

const MD_EXTENSIONS = new Set(['.md', '.markdown']);
const collator = new Intl.Collator('zh');

/** 把简单 glob（* / ** / ?）转成正则。 */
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

/** 构建忽略判定器。 */
function makeIgnorer(options = {}) {
  const extra = (options.ignore || []).map((g) => globToRegExp(g));
  return function isIgnored(relPosix) {
    if (!relPosix) return false;
    const parts = relPosix.split('/');
    for (const part of parts) {
      if (IGNORE_DIRS.includes(part)) return true;
    }
    for (const re of extra) {
      if (re.test(relPosix)) return true;
    }
    // 额外 glob 也可能只匹配某个祖先目录，逐级试探。
    const segs = parts;
    for (let i = 1; i < segs.length; i++) {
      const prefix = segs.slice(0, i).join('/');
      for (const re of extra) {
        if (re.test(prefix)) return true;
      }
    }
    return false;
  };
}

function isMarkdownFile(name) {
  return MD_EXTENSIONS.has(path.extname(name).toLowerCase());
}

/**
 * 递归构建某个目录下的树。
 * @returns {{mdCount:number, node:object|null}}
 */
function buildDir(absDir, relDir, isIgnored) {
  let entries;
  try {
    entries = readdirSync(absDir, { withFileTypes: true });
  } catch {
    return { mdCount: 0, node: null };
  }

  const dirs = [];
  const files = [];

  for (const entry of entries) {
    const name = entry.name;
    const relPath = relDir ? `${relDir}/${name}` : name;

    let isDir = entry.isDirectory();
    let isFile = entry.isFile();
    if (entry.isSymbolicLink()) {
      // 符号链接：仅当指向普通文件且为 md 时纳入，目录链接跳过以避免环。
      try {
        const st = statSync(path.join(absDir, name));
        isDir = false;
        isFile = st.isFile();
      } catch {
        continue;
      }
    }

    if (isDir) {
      if (isIgnored(relPath)) continue;
      dirs.push({ name, relPath });
    } else if (isFile) {
      if (!isMarkdownFile(name)) continue;
      if (isIgnored(relPath)) continue;
      files.push({ name, relPath });
    }
  }

  dirs.sort((a, b) => collator.compare(a.name, b.name));
  files.sort((a, b) => collator.compare(a.name, b.name));

  const children = [];
  let mdCount = files.length;

  for (const d of dirs) {
    const sub = buildDir(path.join(absDir, d.name), d.relPath, isIgnored);
    if (sub.mdCount > 0 && sub.node) {
      children.push({
        type: 'dir',
        name: d.name,
        path: toPosix(d.relPath),
        count: sub.mdCount,
        children: sub.node.children
      });
      mdCount += sub.mdCount;
    }
  }

  for (const f of files) {
    children.push({ type: 'file', name: f.name, path: toPosix(f.relPath) });
  }

  return {
    mdCount,
    node: {
      type: 'dir',
      name: path.basename(absDir),
      path: toPosix(relDir),
      count: mdCount,
      children
    }
  };
}

const cache = new Map();

function cacheKey(rootAbs, options) {
  return rootAbs + '\u0000' + JSON.stringify({ ignore: options.ignore || [] });
}

/** 清空扫描缓存；传 root 时只清该根的条目。 */
export function clearScanCache(root) {
  if (root === undefined) {
    cache.clear();
    return;
  }
  const rootAbs = path.resolve(root);
  for (const key of cache.keys()) {
    if (key.startsWith(rootAbs + '\u0000')) cache.delete(key);
  }
}

/**
 * 扫描 root，返回顶层 TreeNode 数组（只保留自身或子孙含 md 的目录）。
 * 结果带简单缓存，可通过 clearScanCache 失效。
 */
export function scanTree(root, options = {}) {
  const rootAbs = path.resolve(root);
  const key = cacheKey(rootAbs, options);
  if (cache.has(key)) return cache.get(key);

  let tree = [];
  try {
    const st = statSync(rootAbs);
    if (st.isDirectory()) {
      const isIgnored = makeIgnorer(options);
      const built = buildDir(rootAbs, '', isIgnored);
      tree = built.node ? built.node.children : [];
    }
  } catch {
    tree = [];
  }

  cache.set(key, tree);
  return tree;
}
