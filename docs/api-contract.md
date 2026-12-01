# mdview API 契约（前后端共同依据）

本文件由 Lead 定稿。后端 `src/*` 与前端 `web/*` 必须严格按此实现，任何改动先改本文件。

## 1. 常量

- 默认端口 `4317`；`--port 0` 表示自动选择空闲端口。
- 默认绑定 `127.0.0.1`。
- 版本号从 `package.json` 的 `version` 读取。

## 2. 数据结构

### Worktree
```json
{
  "id": 0,
  "path": "/abs/path/to/worktree",
  "label": "main",
  "branch": "main",
  "head": "926553d0d7b6",
  "isCurrent": true,
  "isMain": true
}
```
- `id`：数组下标，稳定编号；客户端只用 id。
- `label`：分支名；detached 时 `(detached 926553d)`；重名时追加路径末段区分。
- `branch`：短分支名，detached/bare 为 `null`。
- `head`：HEAD 短 SHA（≥7 位）。
- `isCurrent`：启动目录落在该 worktree 内（最长前缀匹配）。
- `isMain`：`git worktree list` 的首个条目。

### TreeNode
```json
{ "type": "dir", "name": "graph", "path": "graph", "count": 127, "children": [ /* TreeNode[] */ ] }
{ "type": "file", "name": "资源管理方式.md", "path": "graph/资源管理方式.md" }
```
- `path`：相对工作树根、POSIX 分隔符（`/`），不含前导 `./`。根节点不出现。
- 目录优先，其次按 `Intl.Collator('zh')` 名称排序。
- 只保留「自身或子孙含至少一个 .md 文件」的目录；其余目录与文件剔除。
- `count`：该目录子树内 md 文件总数。

### Doc
```json
{
  "worktreeId": 0,
  "path": "graph/资源管理方式.md",
  "title": "资源管理方式",
  "frontmatter": { "name": "资源管理方式", "summary": "..." },
  "frontmatterRaw": "name: 资源管理方式\nsummary: ...",
  "html": "<h2 id=\"...\">...</h2>...",
  "toc": [ { "depth": 2, "text": "三层模型", "id": "三层模型" } ],
  "mtime": "2026-11-15T09:00:00.000Z",
  "branch": "main"
}
```
- `title` 优先级：`frontmatter.name` → 首个一级标题 → 文件名（去扩展名）。
- `frontmatter` / `frontmatterRaw`：无 frontmatter 时为 `null`；YAML 解析失败时 `frontmatter=null` 且 `frontmatterRaw` 保留原文（前端以代码块展示）。
- `html`：已渲染并做基础清洗的正文 HTML（见 §7）。标题带稳定 `id`。
- `toc`：收录 depth 2–4 的标题；`id` 与 html 中标题 id 一致。

### Diff
```json
{
  "worktreeId": 0,
  "path": "graph/x.md",
  "gitRepo": true,
  "status": "modified|added|untracked|none",
  "hasChanges": true,
  "oldHtml": "<旧版本渲染后的 HTML>",
  "newHtml": "<新版本渲染后的 HTML>"
}
```
- `status`：`untracked`（未被 git 跟踪）、`added` / `modified`（已跟踪文件相对 HEAD 的差异）、`none`（无变化）。
- `hasChanges`：`status !== "none"`。
- `oldHtml`：HEAD 版本经 `renderMarkdown(...).html` 渲染；文件不在 HEAD（未跟踪 / 新增）时为空字符串 `""`。
- `newHtml`：工作区当前文件经 `renderMarkdown(...).html` 渲染。
- 无未提交变化（clean）时仍返回两者，且 `oldHtml === newHtml`、`hasChanges:false`。
- 非 git 目录：HTTP 200，`gitRepo:false`、`hasChanges:false`、`status:"none"`、`oldHtml:""`、`newHtml:""`。
- 已移除旧字段 `diff` / `isBinary` / `truncated`。

### History
```json
{
  "worktreeId": 0,
  "path": "graph/x.md",
  "gitRepo": true,
  "commits": [
    {
      "sha": "40 位完整 SHA",
      "shortSha": "7 位短 SHA",
      "author": "Name",
      "authorEmail": "a@b",
      "date": "2026-11-16T09:00:00+08:00",
      "subject": "feat: ..."
    }
  ]
}
```
- `git log --follow`，新→旧排列，最多 200 条。
- 非 git 目录：`gitRepo:false`、`commits:[]`。
- 文件无历史（或空仓库）：`commits:[]`。

### CommitDiff
```json
{
  "worktreeId": 0,
  "path": "graph/x.md",
  "sha": "40 位完整 SHA",
  "shortSha": "7 位短 SHA",
  "subject": "...",
  "author": "...",
  "date": "2026-11-16T09:00:00+08:00",
  "oldHtml": "<父版本渲染后的 HTML>",
  "newHtml": "<提交版本渲染后的 HTML>"
}
```
- `sha` 必须匹配 `/^[0-9a-fA-F]{4,40}$/`，并经 `git rev-parse --verify <sha>^{commit}` 解析为完整 SHA。
- `newHtml` = 该提交中该文件内容经 `renderMarkdown(...).html` 渲染。
- `oldHtml` = 其父提交中该文件内容渲染；根提交 / 文件在当时不存在 → `""`。
- 已移除旧字段 `diff` / `isBinary` / `truncated`。

### 错误响应
```json
{ "error": "message", "code": "BAD_REQUEST" | "NOT_FOUND" | "FORBIDDEN" }
```
- 非法参数 / 越界路径 → HTTP 400 `BAD_REQUEST`。
- 文件不存在 / 非 .md → HTTP 404 `NOT_FOUND`。

## 3. HTTP 接口

| 方法 | 路径 | 响应 |
|---|---|---|
| GET | `/` | `index.html`（应用外壳，`Content-Type: text/html`） |
| GET | `/app.js` | 前端脚本，`text/javascript` |
| GET | `/app.css` | 前端样式，`text/css` |
| GET | `/vendor/*` | 内置 vendor 资源（如 highlight.js），按需从依赖解析；未知 → 404 |
| GET | `/api/info` | `Info`（见下） |
| GET | `/api/tree?wt=<id>` | `{ worktreeId, root, tree: TreeNode[] }` |
| GET | `/api/doc?wt=<id>&path=<rel>` | `Doc` |
| GET | `/api/diff?wt=<id>&path=<rel>` | `Diff` |
| GET | `/api/history?wt=<id>&path=<rel>` | `History` |
| GET | `/api/commit-diff?wt=<id>&path=<rel>&sha=<sha>` | `CommitDiff` |
| GET | `/api/fonts` | `{ fonts: string[] }`（本机字体族） |
| GET | `/api/events` | SSE 事件流 |

### Info
```json
{
  "version": "0.1.0",
  "launchDir": "/abs/launch/dir",
  "isGitRepo": true,
  "worktrees": [ /* Worktree[] */ ],
  "currentWorktreeId": 0,
  "title": "mdview 标题",
  "options": { "theme": "auto", "worktreesEnabled": true }
}
```

### `/api/tree`
- `wt` 缺失或越界 → 400。
- 返回该工作树（或 `--root` 收窄后）的导航树。
- 无 md：`tree: []`。

### `/api/doc`
- 校验：`wt` 合法；`path` 必须为相对路径、解析后位于 `realpath(worktreeRoot)` 内、且以 `.md`/`.markdown` 结尾、且为真实文件（跟随符号链接后仍需在根内）。
- 否则按 §2 错误响应返回。
- `mtime` 取文件 `mtime` ISO 字符串。
- `branch` 取所属 worktree 的 `branch`。

### `/api/diff`
- 校验同 `/api/doc`（`wt` 合法；`path` 相对、`realpath` 后仍在工作树内、以 `.md`/`.markdown` 结尾、且为真实文件）：越界 → 400 `BAD_REQUEST`；不存在 / 非 md → 404 `NOT_FOUND`。
- 返回旧版本（HEAD）与工作区新版本各自渲染后的 HTML（见 §2 `Diff`），由前端做块级内联高亮；含行内标记的块（如 `<code>`/`<strong>`）也做词级高亮，保留行内结构。
- 非 git 目录按 §2 `Diff` 降级（`gitRepo:false`）。
- 仅 `GET`。

### `/api/history`
- 校验同 `/api/doc`。
- `git log --follow --no-color` 取该文件历史，新→旧，最多 200 条。
- 非 git → `gitRepo:false`、`commits:[]`；无历史 → `commits:[]`。
- 仅 `GET`。

### `/api/commit-diff`
- 校验同 `/api/doc`；`sha` 缺失或不匹配 `/^[0-9a-fA-F]{4,40}$/`、或无法解析为提交 → 400 `BAD_REQUEST`；非 git → 400；文件非法 → 404。
- 返回父版本与该提交版本各自渲染后的 HTML（见 §2 `CommitDiff`）。
- 仅 `GET`。

### `/api/fonts`
- 返回本机已安装的字体族列表：`{ "fonts": ["Family", …] }`（去重、按中文排序）。
- 实现用 `fc-list`；命令不可用或非 fontconfig 环境返回 `{ "fonts": [] }`，前端会降级到浏览器 `queryLocalFonts`（Chromium）或提示无法获取。
- 仅字体名，不含敏感信息；仅 `GET`。

### `/api/events`（SSE）
- 响应头：`Content-Type: text/event-stream`、`Cache-Control: no-cache`、`Connection: keep-alive`。
- 每条事件：`data: <JSON>\n\n`，JSON 形如：
  - `{ "type": "doc", "wt": 0, "path": "graph/x.md" }` —— 文件内容变化。
  - `{ "type": "tree", "wt": 0 }` —— 目录内 md 增删或重命名。
  - `{ "type": "worktrees" }` —— 工作树列表变化。
- 每 20s 发送一行注释 `: ping\n\n` 心跳。
- 客户端断线自动重连（浏览器 EventSource 默认行为）。

## 4. 静态资源解析

- `web/` 内文件从包目录静态读取：`/` → `web/index.html`，`/app.js` → `web/app.js`，`/app.css` → `web/app.css`。
- `/vendor/*` 直接从 `web/vendor/` 静态读取，已知文件：
  - `/vendor/highlight.min.js`（已打包的 highlight.js UMD，全局名 `hljs`）
  - `/vendor/highlight-light.css`、`/vendor/highlight-dark.css`（代码高亮浅色/深色主题）
  - `/vendor/mermaid.min.js`（官方预构建 Mermaid UMD，全局名 `mermaid`）
  - 未知 `/vendor/*` → 404。
- 前端在 `hljs` / `mermaid` 不可用时优雅降级（分别为无高亮、保留源码块）。
- SPA 路由兜底：`/w/*` 与任意 `*.md` 路径返回 `index.html`，由前端解析并走 `/api/doc` 取正文；`/api/*`、`/app.js`、`/app.css`、`/vendor/*` 仍按各自路由处理。

## 5. 忽略规则（后端 scan 默认）

忽略目录名：`node_modules`、`.git`、`.agents`、`dist`、`build`、`out`、`.next`、`.cache`、`coverage`、`.venv`、`vendor`、`.idea`、`.vscode`。
忽略文件：非 `.md`/`.markdown`。
支持 CLI `--ignore <glob>` 追加（相对路径 glob，命中目录或文件即跳过）。
`--no-worktrees` 时只保留当前工作树。

## 6. 工作树解析

- `git -C <launchDir> rev-parse --show-toplevel` 判定是否 Git 仓库。
- `git -C <launchDir> worktree list --porcelain` 解析块：`worktree <path>` / `HEAD <sha>` / `branch refs/heads/<name>` / `detached` / `bare`。
- 非 Git：返回单个伪工作树 `{id:0, path:launchDir, label:basename, branch:null, head:null, isCurrent:true, isMain:true}`，`isGitRepo:false`。
- bare 或路径不存在的工作树：仍列出但标记 `available:false`（客户端置灰）。

## 7. 渲染与清洗

- 用 `marked` 渲染 GFM（表格、任务列表、删除线、自动链接）。
- 标题生成稳定 slug：`text` 去标签、转小写、空白转 `-`、去掉非字母数字中文与连字符；重复加 `-2`、`-3`。
- 外链 `<a>` 加 `target="_blank" rel="noopener noreferrer"`。
- 基础清洗：删除 `<script ...>...</script>`、`on\w+=` 内联事件属性、`javascript:` 协议。文档被视为本地可信内容，仅做兜底。
- 代码块由前端用 highlight.js 高亮（后端输出标准 `<pre><code class="language-xxx">`，marked 默认即为该结构）。

## 8. CLI 参数

```
mdview [dir]
  -p, --port <n>         default 4317; 被占用时自动顺延到下一个空闲端口; 0 = 随机端口
  -H, --host <addr>      default 127.0.0.1
      --open / --no-open default: open when TTY
  -r, --root <path>      nav root (relative to each worktree)
      --ignore <glob>    extra ignore (repeatable)
      --title <text>     header title
      --no-worktrees     disable worktree switching
      --theme <auto|light|dark>
  -v, --version
  -h, --help
```

## 9. 前端职责边界

- 只读消费上述接口，不直接读文件系统。
- 工作树选择器：读取 `/api/info`，显示 `N 个工作树`，下拉切换 → 重新 `/api/tree?wt=` 与首个文档。
- 目录树：渲染 `TreeNode`，目录可折叠，点击文件 → `/api/doc`。
- 正文：注入 `html`；渲染 frontmatter 卡片；右侧 TOC（来自 `toc`），滚动高亮。
- Mermaid：把 `pre > code.language-mermaid` 渲染为图（流程/时序/类/状态等）；切换文档、切换主题时按原始源码重绘；`mermaid` 不可用时保留源码块。
- 主题：三态循环「跟随设备 → 浅色 → 深色」（默认跟随设备），localStorage 记忆；跟随设备时随系统明暗变化。
- 路由：当前文档同步到地址栏路径——单工作树 `/<相对路径>`，多工作树 `/w/<id>/<相对路径>`。支持刷新恢复、浏览器前进/后退；正文中指向本地 `.md` 的链接在应用内跳转（不整页请求）、支持 `#锚点` 定位，外部链接（http/https/mailto）保持默认新窗口打开。
- 热重载：`EventSource('/api/events')`，`doc` 事件命中当前文档则重新拉取并保持滚动位置；`tree` 事件刷新当前树；`worktrees` 事件刷新 `/api/info`。
- 错误/空态提示。

## 10. 静态站点构建（mdview build）

`mdview build` 把 Markdown 预编译为**纯静态站点**，无需 Node 服务即可托管到 GitHub Pages / GitLab Pages 或任意静态文件服务器。产物按本节的静态数据契约生成，前端 `web/*` 必须据此实现「静态模式」。

### 10.1 CLI

```bash
mdview build [dir] [options]
  -o, --out <dir>        输出目录，默认 dist（相对当前工作目录）
  -r, --root <path>      导航根目录（相对当前工作树）
      --ignore <glob>    额外忽略规则（可重复）
      --title <text>     站点标题，默认取导航根目录名
      --theme <auto|light|dark>
  -v, --version
  -h, --help
```

- `dir` 缺省为当前目录；`dir` 不存在或不是目录 → 报错退出码 1。
- 构建成功打印产物目录与文档数量，退出码 0；不启动服务、不监听、不打开浏览器。
- 构建失败（输出目录安全校验拒绝等）打印错误，退出码 1。

### 10.2 产物目录结构

```
<outDir>/
  index.html                  # 由 web/index.html 派生（资源改为相对路径）
  app.js                      # 复制自 web/app.js
  app.css                     # 复制自 web/app.css
  static-runtime.js           # 复制自 web/static-runtime.js（静态模式运行时）
  vendor/                     # 复制自 web/vendor/（全部文件）
  api/
    info.json                 # 静态 Info
    tree.json                 # 静态导航树
    doc/
      <base64url(path)>.json  # 每个 Markdown 文件一份 Doc
  .nojekyll                   # 空文件（GitHub Pages 关闭 Jekyll）
  .mdview-static.json         # 构建标记与摘要
```

- `index.html` 相对化：`href="/vendor/` → `href="vendor/`、`src="/vendor/` → `src="vendor/`、`href="/app.css"` → `href="app.css"`、`src="/app.js"` → `src="app.js"`；并在 `<script type="module" src="app.js">` 之前插入 `<script src="static-runtime.js"></script>`（普通脚本，先于模块执行）。不添加 `<base>`。
- 构建时若缺少 `web/static-runtime.js`，必须报清晰错误并终止。

### 10.3 `/api/*` → 静态文件映射

| 运行时接口 | 静态文件 |
|---|---|
| `GET /api/info` | `api/info.json` |
| `GET /api/tree?wt=0` | `api/tree.json` |
| `GET /api/doc?wt=0&path=<rel>` | `api/doc/<base64url(rel)>.json` |
| `GET /api/diff`、`/api/history`、`/api/commit-diff`、`/api/fonts`、`/api/events` | 静态模式不提供（见 10.5） |

- `base64url`：对 UTF-8 编码的相对路径做 Base64URL 编码，**无填充**、`+`→`-`、`/`→`_`。后端等价实现：`Buffer.from(path, 'utf8').toString('base64url')`；前端用等价的浏览器实现由 `path` 反查文件名。
- 所有 `path` 字段（tree 节点与 doc）均**相对导航根**，前端可直接用 tree 中的 `path` 拼出 `api/doc/<base64url(path)>.json`。

### 10.4 静态数据契约

`api/info.json`：
```json
{
  "version": "0.3.3",
  "launchDir": ".",
  "isGitRepo": false,
  "worktrees": [
    { "id": 0, "path": ".", "label": "<站点标题>", "branch": null, "head": null, "isCurrent": true, "isMain": true, "available": true }
  ],
  "currentWorktreeId": 0,
  "title": "<站点标题>",
  "options": { "theme": "auto", "worktreesEnabled": false, "static": true }
}
```

`api/tree.json`：
```json
{ "worktreeId": 0, "root": ".", "tree": [ /* TreeNode[]，结构同 §2 */ ] }
```

`api/doc/<base64url(path)>.json`（形状同服务端 `/api/doc` 的 `Doc`）：
```json
{
  "worktreeId": 0,
  "path": "graph/资源管理方式.md",
  "title": "资源管理方式",
  "frontmatter": { "name": "资源管理方式" },
  "frontmatterRaw": "name: 资源管理方式",
  "html": "<h2 id=\"...\">...</h2>...",
  "toc": [ { "depth": 2, "text": "三层模型", "id": "三层模型" } ],
  "mtime": "2026-11-15T09:00:00.000Z",
  "branch": null
}
```

`.mdview-static.json`：
```json
{ "version": "0.3.3", "builtAt": "<ISO>", "docCount": 42, "title": "<站点标题>", "mode": "static" }
```

### 10.5 静态路由（前端）

- 文档选择用查询参数：`?doc=<相对路径>`（例如 `index.html?doc=graph/资源管理方式.md`）。
- **禁止使用 hash 路由**（`#...`）：正文标题锚点与目录跳转都需要占用 `#id`，hash 会与锚点冲突。
- 静态模式隐藏「未提交变更」「历史」视图与工作树切换（`info.options.static === true`、`worktreesEnabled === false`，且无 `/api/diff`、`/api/history`、`/api/events`）。
- 因资源为相对路径，站点可部署在仓库子路径（如 `https://user.github.io/repo/`）或自定义域名下，无需关心部署前缀。
