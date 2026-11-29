// 通用小工具：路径处理、日志、读包信息。
import { existsSync, readFileSync, statSync, realpathSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const PKG_PATH = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'package.json');

let cachedPkg = null;

/** 读取并缓存 package.json 内容。 */
export function readPackageInfo() {
  if (cachedPkg) return cachedPkg;
  try {
    cachedPkg = JSON.parse(readFileSync(PKG_PATH, 'utf8'));
  } catch {
    cachedPkg = {};
  }
  return cachedPkg;
}

/** 包版本号。 */
export function getVersion() {
  return readPackageInfo().version || '0.0.0';
}

/** 把任意平台路径分隔符统一成 POSIX 的 `/`。 */
export function toPosix(p) {
  return String(p).replace(/\\/g, '/');
}

/** child 是否位于 parent 之内（含相等）。纯词法判断，不做 realpath。 */
export function isPathInside(parent, child) {
  const rel = path.relative(path.resolve(parent), path.resolve(child));
  if (rel === '') return true;
  return !rel.startsWith('..' + path.sep) && rel !== '..' && !path.isAbsolute(rel);
}

export function exists(p) {
  return existsSync(p);
}

export function isDirectory(p) {
  try {
    return statSync(p).isDirectory();
  } catch {
    return false;
  }
}

export function realpathOrNull(p) {
  try {
    return realpathSync(p);
  } catch {
    return null;
  }
}

/** 安全读取文本文件，失败返回 null。 */
export function safeReadText(file) {
  try {
    return readFileSync(file, 'utf8');
  } catch {
    return null;
  }
}
