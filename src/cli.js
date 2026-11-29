// CLI：参数解析、组装 info/options、启动服务与监听、打印 URL、TTY 下打开浏览器。
import { spawn } from 'node:child_process';
import { statSync } from 'node:fs';
import path from 'node:path';
import { normalizeOptions, THEMES } from './config.js';
import { isGitRepo, listWorktrees } from './worktrees.js';
import { startServer } from './server.js';
import { startWatch, closeWatch } from './watch.js';
import { buildSite } from './build.js';
import { getVersion } from './util.js';

class UsageError extends Error {}

/**
 * 解析 argv（不含 node 与脚本名）。
 * @param {string[]} argv
 */
export function parseArgs(argv = []) {
  const out = { _: [], ignore: [] };

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];

    if (arg === '--') {
      out._.push(...argv.slice(i + 1));
      break;
    }

    let name = arg;
    let inlineValue = null;
    if (arg.startsWith('--')) {
      const eq = arg.indexOf('=');
      if (eq !== -1) {
        name = arg.slice(0, eq);
        inlineValue = arg.slice(eq + 1);
      }
    }

    const takeValue = () => {
      if (inlineValue !== null) return inlineValue;
      const next = argv[i + 1];
      if (next === undefined || (next.startsWith('-') && next !== '-')) {
        throw new UsageError(`选项 ${name} 需要一个参数`);
      }
      i += 1;
      return next;
    };

    switch (name) {
      case '-p':
      case '--port':
        out.port = takeValue();
        break;
      case '-H':
      case '--host':
        out.host = takeValue();
        break;
      case '--open':
        out.open = true;
        break;
      case '--no-open':
        out.open = false;
        break;
      case '-r':
      case '--root':
        out.root = takeValue();
        break;
      case '--ignore':
        out.ignore.push(takeValue());
        break;
      case '--title':
        out.title = takeValue();
        break;
      case '--no-worktrees':
        out.worktreesEnabled = false;
        break;
      case '--theme':
        out.theme = takeValue();
        break;
      case '-o':
      case '--out':
        out.out = takeValue();
        break;
      case '-v':
      case '--version':
        out.version = true;
        break;
      case '-h':
      case '--help':
        out.help = true;
        break;
      default:
        if (name.startsWith('-')) throw new UsageError(`未知选项：${name}`);
        out._.push(arg);
        break;
    }
  }

  return out;
}

export function helpText() {
  return [
    'mdview — 本地 Markdown 浏览器',
    '',
    '用法:',
    '  mdview [dir] [options]',
    '  mdview build [dir] [options]   预编译为纯静态站点（用于 GitHub/GitLab Pages）',
    '',
    '选项:',
    '  -p, --port <n>        监听端口，默认 4317（被占用时自动顺延；0 = 随机）',
    '  -H, --host <addr>     监听地址，默认 127.0.0.1',
    '      --open / --no-open 启动后是否自动打开浏览器（默认 TTY 下打开）',
    '  -r, --root <path>     导航根目录（相对每个工作树）',
    '      --ignore <glob>   额外忽略规则（可重复）',
    '      --title <text>    页面标题',
    '      --no-worktrees    禁用工作树切换',
    `      --theme <${THEMES.join('|')}>  主题`,
    '  -o, --out <dir>       build 模式输出目录，默认 dist',
    '  -v, --version         显示版本号',
    '  -h, --help            显示帮助',
    '',
    '示例:',
    '  mdview .',
    '  mdview --port 0 --no-open --theme dark ./docs',
    '  mdview build --out dist',
    '  mdview build ./docs --title "项目文档"'
  ].join('\n');
}

function openBrowser(url) {
  const platform = process.platform;
  let cmd;
  let args;
  if (platform === 'darwin') {
    cmd = 'open';
    args = [url];
  } else if (platform === 'win32') {
    cmd = 'cmd';
    args = ['/c', 'start', '', url];
  } else {
    cmd = 'xdg-open';
    args = [url];
  }
  try {
    const child = spawn(cmd, args, { detached: true, stdio: 'ignore' });
    child.on('error', () => {
      console.error(`无法自动打开浏览器，请手动访问 ${url}`);
    });
    child.unref();
  } catch {
    console.error(`无法自动打开浏览器，请手动访问 ${url}`);
  }
}

function filterWorktrees(worktrees, options) {
  if (options.worktreesEnabled) return worktrees;
  const current = worktrees.find((w) => w.isCurrent) || worktrees[0];
  if (!current) return [];
  return [{ ...current, id: 0, isCurrent: true, isMain: true }];
}

/**
 * build 子命令：解析目录与选项，调用 buildSite。返回退出码。
 * @param {object} parsed parseArgs 结果（parsed._[0] === 'build'）
 * @returns {Promise<number>}
 */
async function runBuild(parsed) {
  const launchDir = path.resolve(parsed._[1] || process.cwd());
  let dirStat;
  try {
    dirStat = statSync(launchDir);
  } catch {
    console.error(`目录不存在：${launchDir}`);
    return 1;
  }
  if (!dirStat.isDirectory()) {
    console.error(`不是目录：${launchDir}`);
    return 1;
  }

  const theme = parsed.theme === undefined || parsed.theme === null || parsed.theme === '' ? 'auto' : String(parsed.theme);
  if (!THEMES.includes(theme)) {
    console.error(`无效 theme：${theme}（可选 ${THEMES.join('|')}）`);
    return 2;
  }

  let result;
  try {
    result = await buildSite({
      dir: launchDir,
      outDir: parsed.out || 'dist',
      root: parsed.root || null,
      ignore: Array.isArray(parsed.ignore) ? parsed.ignore : [],
      title: parsed.title || null,
      theme
    });
  } catch (err) {
    console.error(`构建失败：${err && err.message ? err.message : err}`);
    return 1;
  }

  console.log(`mdview v${getVersion()} — 静态站点已构建`);
  console.log(`  产物目录: ${result.outDir}`);
  console.log(`  文档数量: ${result.docCount}`);
  console.log(`  总大小: ${(result.bytes / 1024).toFixed(1)} KB`);
  console.log('  发布提示: 见 docs/pages-deploy.md');
  return 0;
}

/**
 * CLI 主入口。
 * @param {string[]} argv
 * @returns {Promise<number|undefined>} 帮助/版本等立即返回退出码；服务模式返回 undefined 并保持运行。
 */
export async function main(argv = []) {
  let parsed;
  try {
    parsed = parseArgs(argv);
  } catch (err) {
    if (err instanceof UsageError) {
      console.error(err.message);
      console.error('使用 mdview --help 查看用法');
      return 2;
    }
    throw err;
  }

  if (parsed.help) {
    console.log(helpText());
    return 0;
  }
  if (parsed.version) {
    console.log(getVersion());
    return 0;
  }

  // build 子命令：预编译为纯静态站点，不启动服务、不监听、不打开浏览器。
  if (parsed._[0] === 'build') {
    return runBuild(parsed);
  }

  const launchDir = path.resolve(parsed._[0] || process.cwd());
  let dirStat;
  try {
    dirStat = statSync(launchDir);
  } catch {
    console.error(`目录不存在：${launchDir}`);
    return 1;
  }
  if (!dirStat.isDirectory()) {
    console.error(`不是目录：${launchDir}`);
    return 2;
  }

  let options;
  try {
    options = normalizeOptions(
      {
        port: parsed.port,
        host: parsed.host,
        open: parsed.open,
        root: parsed.root,
        ignore: parsed.ignore,
        title: parsed.title,
        theme: parsed.theme,
        worktreesEnabled: parsed.worktreesEnabled
      },
      { isTTY: Boolean(process.stdout.isTTY) }
    );
  } catch (err) {
    console.error(err.message);
    return 2;
  }

  const gitRepo = isGitRepo(launchDir);
  const computeWorktrees = () => filterWorktrees(listWorktrees(launchDir), options);
  const worktrees = computeWorktrees();

  // 未显式指定 --title 时，用当前工作树（或启动目录）的目录名作为标题。
  if (!parsed.title) {
    const currentTree = worktrees.find((w) => w.isCurrent) || worktrees[0];
    if (currentTree && currentTree.path) options.title = path.basename(currentTree.path);
  }

  let started;
  try {
    started = await startServer({
      version: getVersion(),
      launchDir,
      isGitRepo: gitRepo,
      worktrees,
      title: options.title,
      options: {
        theme: options.theme,
        worktreesEnabled: options.worktreesEnabled,
        root: options.root,
        ignore: options.ignore
      },
      root: options.root,
      ignore: options.ignore,
      port: options.port,
      host: options.host
    });
  } catch (err) {
    console.error(`启动服务失败：${err && err.message ? err.message : err}`);
    return 1;
  }

  console.log(`mdview v${getVersion()} — ${options.title}`);
  console.log(`  服务地址: ${started.url}`);
  if (started.requestedPort && started.requestedPort !== 0 && started.requestedPort !== started.port) {
    console.log(`  端口 ${started.requestedPort} 已被占用，已自动改用 ${started.port}`);
  }
  if (worktrees.length > 1) {
    console.log(`  工作树: ${worktrees.length} 个`);
  }
  console.log('  按 Ctrl+C 退出');

  let watchHandle = null;
  try {
    watchHandle = startWatch({
      worktrees,
      broadcast: started.broadcast,
      options: { ignore: options.ignore },
      onWorktrees: () => {
        try {
          started.server.updateWorktrees(computeWorktrees());
        } catch {
          /* ignore */
        }
      }
    });
  } catch (err) {
    console.error(`文件监听启动失败（服务仍可用）：${err && err.message ? err.message : err}`);
  }

  if (options.open) openBrowser(started.url);

  let closing = false;
  const shutdown = async () => {
    if (closing) return;
    closing = true;
    try {
      await closeWatch(watchHandle);
    } catch {
      /* ignore */
    }
    try {
      started.server.closeAllConnections?.();
      started.server.close();
    } catch {
      /* ignore */
    }
    process.exit(0);
  };
  process.once('SIGINT', shutdown);
  process.once('SIGTERM', shutdown);

  return undefined;
}
