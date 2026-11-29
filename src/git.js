// Git 只读辅助：工作区差异、文件历史、单提交文件差异。
// 一律使用 execFile + 参数数组（绝不拼 shell 字符串），统一加 `-c core.quotepath=false`。
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import path from 'node:path';
import { resolveGitRoot } from './worktrees.js';

const execFileAsync = promisify(execFile);

// git 输出缓冲上限（真正展示前按 maxBytes 截断，此处仅防溢出）。
const GIT_MAX_BUFFER = 32 * 1024 * 1024;

// diff 默认截断阈值：1 MiB。
export const DEFAULT_DIFF_MAX_BYTES = 1024 * 1024;

/**
 * 结构化 git 失败：server 依 status/code 转 400/404，避免 500。
 */
export class GitError extends Error {
  constructor(code, message, status = 400) {
    super(message);
    this.name = 'GitError';
    this.code = code;
    this.status = status;
  }
}

// 统一前缀：-c core.quotepath=false -C <repoDir> <args...>
function gitArgs(repoDir, args) {
  return ['-c', 'core.quotepath=false', '-C', repoDir, ...args];
}

/**
 * 执行 git 命令。allowCodes 内的退出码按正常结果返回（不抛错）。
 * 其它非预期失败（含 git 缺失）降级为结构化 GitError，不抛 500。
 * @returns {Promise<{code:number, stdout:string}>}
 */
async function runGit(repoDir, args, { allowCodes = [0] } = {}) {
  try {
    const { stdout } = await execFileAsync('git', gitArgs(repoDir, args), {
      encoding: 'utf8',
      maxBuffer: GIT_MAX_BUFFER
    });
    return { code: 0, stdout: stdout ?? '' };
  } catch (err) {
    const code = typeof err.code === 'number' ? err.code : null;
    if (code !== null && allowCodes.includes(code)) {
      return { code, stdout: err.stdout != null ? String(err.stdout) : '' };
    }
    throw new GitError('BAD_REQUEST', 'git 命令执行失败', 400);
  }
}

/** 按字节截断文本（不超 maxBytes），返回 { text, truncated }。 */
function truncateText(text, maxBytes) {
  if (!text) return { text: '', truncated: false };
  const size = Number.isFinite(maxBytes) && maxBytes > 0 ? maxBytes : DEFAULT_DIFF_MAX_BYTES;
  const buf = Buffer.from(text, 'utf8');
  if (buf.length <= size) return { text, truncated: false };
  return { text: buf.subarray(0, size).toString('utf8'), truncated: true };
}

/** 是否为二进制差异（git 输出 Binary files / GIT binary patch）。 */
function detectBinary(diff) {
  return /^Binary files .*differ\r?$/m.test(diff) || /^GIT binary patch\r?$/m.test(diff);
}

/** 由已跟踪文件的 diff 文本推断状态。 */
function statusForTrackedDiff(diff) {
  if (!diff.trim()) return 'none';
  if (/^new file mode /m.test(diff)) return 'added';
  if (/^deleted file mode /m.test(diff)) return 'deleted';
  if (/^rename from /m.test(diff)) return 'renamed';
  return 'modified';
}

/** 解析 `git log --format` 单行（字段以 0x1f 分隔）。 */
function parseHistoryLine(line) {
  const parts = String(line).split('\x1f');
  if (parts.length < 6) return null;
  const [sha, shortSha, author, authorEmail, date] = parts;
  const subject = parts.slice(5).join('\x1f');
  return { sha, shortSha, author, authorEmail, date, subject };
}

/** 解析 `git show -s --format` 元信息（字段以 0x1f 分隔）。 */
function parseCommitMeta(stdout) {
  const line = String(stdout)
    .split('\n')
    .find((l) => l.includes('\x1f'));
  if (!line) return { sha: '', shortSha: '', subject: '', author: '', date: '' };
  const parts = line.split('\x1f');
  if (parts.length < 5) return { sha: parts[0] || '', shortSha: parts[1] || '', subject: '', author: '', date: '' };
  const sha = parts[0];
  const shortSha = parts[1];
  const author = parts[parts.length - 2];
  const date = parts[parts.length - 1];
  // subject 可含分隔符：夹在 shortSha 与末尾 author/date 之间的全部内容。
  const subject = parts.slice(2, parts.length - 2).join('\x1f');
  return { sha, shortSha, subject, author, date };
}

/**
 * 取工作区单文件差异（含暂存 + 未暂存；未跟踪走 --no-index）。
 * 非 git 目录降级返回 gitRepo:false，不抛错。
 * @param {{repoDir:string, relPath:string, maxBytes?:number}} opts
 * @returns {Promise<{gitRepo:boolean,status:string,hasChanges:boolean,isBinary:boolean,truncated:boolean,diff:string}>}
 */
export async function getWorkingTreeDiff({ repoDir, relPath, maxBytes = DEFAULT_DIFF_MAX_BYTES } = {}) {
  const root = resolveGitRoot(repoDir);
  if (!root) {
    return { gitRepo: false, status: 'none', hasChanges: false, isBinary: false, truncated: false, diff: '' };
  }

  // 是否已被 git 跟踪（在索引中）：--error-unmatch 未命中退出码 1。
  const ls = await runGit(repoDir, ['ls-files', '--error-unmatch', '--', relPath], {
    allowCodes: [0, 1, 128]
  });
  const tracked = ls.code === 0;

  let diff = '';
  let status;
  if (!tracked) {
    // 未跟踪：与 /dev/null 做无索引 diff（预期退出码 1，需容忍）。
    const abs = path.resolve(repoDir, relPath);
    const res = await runGit(repoDir, ['diff', '--no-index', '--no-color', '--', '/dev/null', abs], {
      allowCodes: [0, 1]
    });
    diff = res.stdout;
    status = 'untracked';
  } else {
    // 已跟踪：相对 HEAD 的差异（含暂存 + 未暂存）。
    let res;
    try {
      res = await runGit(repoDir, ['diff', 'HEAD', '--no-color', '--', relPath]);
    } catch (err) {
      // 空仓库无 HEAD：退回工作区与索引对比，避免 500。
      if (err instanceof GitError) {
        res = await runGit(repoDir, ['diff', '--no-color', '--', relPath], { allowCodes: [0] });
      } else {
        throw err;
      }
    }
    diff = res.stdout;
    status = statusForTrackedDiff(diff);
  }

  const { text, truncated } = truncateText(diff, maxBytes);
  return {
    gitRepo: true,
    status,
    hasChanges: status !== 'none',
    isBinary: detectBinary(diff),
    truncated,
    diff: text
  };
}

/**
 * 取某一 revision 下指定文件的内容（用于渲染旧版本 HTML）。
 * `git -C repoDir show <rev>:<relPath>`；路径在该 rev 不存在、
 * 或父提交不存在（根提交的 `<rev>^`）→ 返回 null（不抛错）。
 * @param {{repoDir:string, relPath:string, rev:string}} opts
 * @returns {Promise<string|null>} 成功返回文本；失败返回 null。
 */
export async function getFileContentAt({ repoDir, relPath, rev } = {}) {
  const res = await runGit(repoDir, ['show', `${rev}:${relPath}`], { allowCodes: [0, 1, 128] });
  // 非 0 退出（路径不存在 / 非法修订）→ null；成功即使是空文件也返回 ''。
  if (res.code !== 0) return null;
  return res.stdout;
}

/**
 * 取文件历史：`git log --follow` 新→旧，最多 limit 条。
 * 非 git / 空仓库 / 无历史 → commits:[]（不抛错）。
 * @param {{repoDir:string, relPath:string, limit?:number}} opts
 * @returns {Promise<{gitRepo:boolean, commits:Array<object>}>}
 */
export async function getFileHistory({ repoDir, relPath, limit = 200 } = {}) {
  const root = resolveGitRoot(repoDir);
  if (!root) return { gitRepo: false, commits: [] };

  const format = ['%H', '%h', '%an', '%ae', '%aI', '%s'].join('%x1f');
  const maxCount = Number.isInteger(limit) && limit > 0 ? limit : 200;

  let stdout;
  try {
    const res = await runGit(repoDir, [
      'log',
      '--follow',
      '--no-color',
      `--format=${format}`,
      `--max-count=${maxCount}`,
      '--',
      relPath
    ]);
    stdout = res.stdout;
  } catch {
    return { gitRepo: true, commits: [] };
  }

  const commits = String(stdout)
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean)
    .map(parseHistoryLine)
    .filter(Boolean);

  return { gitRepo: true, commits };
}

/**
 * 取单提交对指定文件的差异。
 * 非 git → GitError 400；sha 无法解析为提交 → GitError 400。
 * @param {{repoDir:string, relPath:string, sha:string, maxBytes?:number}} opts
 * @returns {Promise<{sha:string,shortSha:string,subject:string,author:string,date:string,isBinary:boolean,truncated:boolean,diff:string}>}
 */
export async function getCommitDiff({ repoDir, relPath, sha, maxBytes = DEFAULT_DIFF_MAX_BYTES } = {}) {
  const root = resolveGitRoot(repoDir);
  if (!root) throw new GitError('BAD_REQUEST', '非 git 仓库，无法查看提交差异', 400);

  const verify = await runGit(repoDir, ['rev-parse', '--verify', `${sha}^{commit}`], {
    allowCodes: [0, 1, 128]
  });
  if (verify.code !== 0 || !verify.stdout.trim()) {
    throw new GitError('BAD_REQUEST', '无效的提交 sha', 400);
  }
  const fullSha = verify.stdout.trim().split('\n')[0];

  const metaFormat = ['%H', '%h', '%s', '%an', '%aI'].join('%x1f');
  const metaRes = await runGit(repoDir, ['show', '-s', '--no-color', `--format=${metaFormat}`, fullSha]);
  const meta = parseCommitMeta(metaRes.stdout);

  const diffRes = await runGit(repoDir, [
    'show',
    '--no-color',
    '--format=',
    '--patch',
    '--find-renames',
    fullSha,
    '--',
    relPath
  ]);
  const diff = diffRes.stdout;
  const { text, truncated } = truncateText(diff, maxBytes);

  return {
    sha: fullSha,
    shortSha: meta.shortSha,
    subject: meta.subject,
    author: meta.author,
    date: meta.date,
    isBinary: detectBinary(diff),
    truncated,
    diff: text
  };
}
