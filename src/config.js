// 默认选项、默认忽略规则、CLI 选项归一与校验。
export const DEFAULT_PORT = 4317;
export const DEFAULT_HOST = '127.0.0.1';
export const DEFAULT_TITLE = 'mdview';
export const DEFAULT_THEME = 'auto';
export const THEMES = ['auto', 'light', 'dark'];

// 默认忽略的目录名（任意层级命中即跳过）。
export const IGNORE_DIRS = [
  'node_modules',
  '.git',
  '.agents',
  'dist',
  'build',
  'out',
  '.next',
  '.cache',
  'coverage',
  '.venv',
  'vendor',
  '.idea',
  '.vscode'
];

const MD_EXTENSIONS = ['.md', '.markdown'];

export function defaultOptions() {
  return {
    port: DEFAULT_PORT,
    host: DEFAULT_HOST,
    open: false,
    root: null,
    ignore: [],
    title: DEFAULT_TITLE,
    theme: DEFAULT_THEME,
    worktreesEnabled: true
  };
}

/**
 * 归一化并校验选项。
 * @param {object} raw 原始（含 CLI 解析结果）选项
 * @param {{isTTY?: boolean}} [ctx] 上下文，isTTY 决定 --open 默认值
 */
export function normalizeOptions(raw = {}, ctx = {}) {
  const src = raw || {};
  const isTTY = ctx.isTTY !== undefined ? Boolean(ctx.isTTY) : Boolean(process.stdout.isTTY);

  const port = src.port === undefined || src.port === null || src.port === '' ? DEFAULT_PORT : Number(src.port);
  if (!Number.isInteger(port) || port < 0 || port > 65535) {
    throw new Error(`无效端口：${src.port}（需为 0-65535 的整数）`);
  }

  const host = src.host === undefined || src.host === null || src.host === '' ? DEFAULT_HOST : String(src.host);
  if (!host.trim()) throw new Error('无效 host：不能为空');

  const theme = src.theme === undefined || src.theme === null || src.theme === '' ? DEFAULT_THEME : String(src.theme);
  if (!THEMES.includes(theme)) {
    throw new Error(`无效 theme：${theme}（可选 ${THEMES.join('|')}）`);
  }

  let open;
  if (src.open !== undefined && src.open !== null) open = Boolean(src.open);
  else open = isTTY;

  let ignore = [];
  if (Array.isArray(src.ignore)) ignore = src.ignore.filter((g) => typeof g === 'string' && g);
  else if (typeof src.ignore === 'string' && src.ignore) ignore = [src.ignore];

  const root = src.root === undefined || src.root === null || src.root === '' ? null : String(src.root);

  const title = src.title === undefined || src.title === null || src.title === '' ? DEFAULT_TITLE : String(src.title);

  let worktreesEnabled;
  if (src.worktreesEnabled !== undefined && src.worktreesEnabled !== null) {
    worktreesEnabled = Boolean(src.worktreesEnabled);
  } else {
    worktreesEnabled = !src.noWorktrees;
  }

  return { port, host, open, root, ignore, title, theme, worktreesEnabled };
}

export function isMarkdownPath(p) {
  const lower = String(p).toLowerCase();
  return MD_EXTENSIONS.some((ext) => lower.endsWith(ext));
}
