# mdview

> [English](./README.en.md)

把当前项目里的 Markdown 变成可浏览的网页：左侧按目录结构导航、右侧精美渲染，自动识别并切换 Git 工作树，适合在本地翻阅文档库、知识库、README 与笔记。

## 特性

**浏览与渲染**

- 目录树导航，只展示含 Markdown 的目录与文件
- GFM 渲染：表格、任务列表、删除线、标题锚点与右侧大纲
- YAML frontmatter 渲染为元数据卡片
- 代码块语法高亮 + 一键复制
- 内置 Mermaid：流程图、时序图、类图、状态图等直接绘制
- 修改 Markdown 后浏览器自动刷新（热重载）

**Git 集成**

- 识别与切换 Git 工作树，显示 `N 个工作树`
- **未提交变更 diff**：把新旧版本渲染成 HTML 后按块比较，拆成「删除块（软红底）+ 新增块（软绿底）」，只显示变化内容、不重复未变内容（均无删除线）；块内再对变化的词做强高亮；标题、列表、表格、引用等按块类型分别成对比较
- **文件 Git 历史与提交 diff**：用提交选择器（`短SHA · 提交信息 · 作者 · 时间`，新→旧）切换，全宽展示当次「删除块 + 新增块」差异
- 右侧目录随视图（预览 / 未提交变更 / 历史）重建，可点击跳转到对应标题

**界面与主题**

- 简洁阅读页：去掉冗杂的面包屑与页脚信息；顶部 header 固定操作区，常驻视图切换与「上一处 / 下一处」
- 浅色 / 深色主题，默认跟随设备、可手动切换；强调色为中性黑白灰，语义色只用于表意
- 正文宽度自适应，随窗口铺满中间区域
- 左右两侧目录宽度可拖拽调整并自动记忆，双击分隔条恢复默认

**静态导出**

- `build` 子命令把 Markdown 预编译为纯静态站点，可托管到 GitHub Pages / GitLab Pages 或任意静态文件服务器

## 安装

需要 Node.js 20 或更高版本。

```bash
# 全局安装
npm install -g @feng-yifan/mdview

# 或免安装直接运行
npx @feng-yifan/mdview
```

安装后即可在任意目录使用 `mdview`。

## 使用

```bash
mdview                 # 浏览当前目录
mdview ~/notes         # 浏览指定目录
mdview --port 4317     # 指定端口
mdview --no-open       # 不自动打开浏览器
```

可在不同目录同时启动多个实例：默认端口 `4317` 被占用时会自动顺延到下一个空闲端口，启动日志会提示实际使用的端口。

常用参数：

| 参数 | 说明 |
|------|------|
| `-p, --port <n>` | 端口，默认 `4317`；被占用时自动顺延到下一个空闲端口；`0` 表示随机端口 |
| `-H, --host <addr>` | 绑定地址，默认 `127.0.0.1`（仅本机访问） |
| `--open` / `--no-open` | 是否自动打开浏览器（默认在终端下打开） |
| `-r, --root <path>` | 导航根目录（相对各工作树） |
| `--ignore <glob>` | 追加忽略规则，可重复 |
| `--title <text>` | 顶栏标题 |
| `--no-worktrees` | 关闭工作树切换，仅浏览当前目录 |
| `--theme <auto\|light\|dark>` | 初始主题 |
| `-o, --out <dir>` | `build` 模式输出目录，默认 `dist`（相对当前工作目录） |
| `-v, --version` / `-h, --help` | 版本 / 帮助 |

## 静态站点导出

`mdview` 可以把 Markdown 预编译为一个**纯静态站点**，无需 Node 服务即可发布到 GitHub Pages / GitLab Pages 或任意静态文件服务器。

```bash
npx @feng-yifan/mdview build          # 输出到 ./dist
mdview build ./docs --title "项目文档" --out dist
```

产物结构：

```
dist/
  index.html
  app.js  app.css  static-runtime.js
  vendor/
  api/info.json  api/tree.json  api/doc/<base64url(相对路径)>.json
  .nojekyll
  .mdview-static.json
```

- 所有资源引用均为相对路径，可部署在仓库子路径（如 `https://user.github.io/repo/`）或自定义域名下；
- 文档选择使用查询参数 `?doc=<相对路径>`（如 `index.html?doc=docs/guide.md`），**不使用 hash**（避免与正文标题锚点冲突）；
- 静态模式下隐藏「未提交变更 / 历史」视图与工作树切换；
- 构建会自动生成 `.nojekyll`，GitHub Pages 无需额外配置。

完整的 GitHub Actions / GitLab CI 示例见 [docs/pages-deploy.md](docs/pages-deploy.md)。

## 工作树

在 Git 仓库中启动时，`mdview` 会读取 `git worktree list`：

- 顶部显示 `N 个工作树`，默认选中你启动时所在的工作树；
- 下拉可切换到任意工作树，每个工作树使用各自的目录树与文档；切换工作树时保留当前文件（目标工作树无该文件时回退默认文件）；
- 位于主仓库内的 `.agents/worktrees/*` 等其它工作树不会在主树导航中重复出现，而是作为独立工作树列出。

## 安全

- 默认只绑定 `127.0.0.1`，仅本机可访问；
- 只读浏览，不修改任何文件，无任何外发网络请求；
- 只提供工作树根目录内的 Markdown 文件，路径穿越（`../`）一律拒绝。

## 许可证

MIT，见 [LICENSE](LICENSE)。
