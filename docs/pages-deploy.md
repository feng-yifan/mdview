# 发布为静态网站（GitHub Pages / GitLab Pages）

`mdview build` 把仓库中的 Markdown 预编译为一个纯静态站点：产物只有 HTML/CSS/JS 与 JSON 数据，无需 Node 服务，可直接托管在 GitHub Pages、GitLab Pages 或任意静态文件服务器上。

- 全部资源使用**相对路径**，因此可部署在仓库子路径（如 `https://user.github.io/repo/`）或自定义域名下；
- 文档选择使用查询参数 `?doc=<相对路径>`（如 `index.html?doc=docs/guide.md`），**不使用 hash 路由**，以免与正文标题锚点（`#id`）冲突；
- 静态模式下隐藏「未提交变更 / 历史」视图与工作树切换；
- 构建会自动生成 `.nojekyll`，GitHub Pages 无需额外配置。

构建命令：

```bash
node bin/mdview.js build --out dist
# 或
npx @feng-yifan/mdview build --out dist
# 或使用 package.json 脚本
npm run build:site -- --out dist
```

---

## GitHub Actions

在仓库中新建 `.github/workflows/pages.yml`：

```yaml
name: Deploy mdview to GitHub Pages

on:
  push:
    branches: [main]
  workflow_dispatch:

permissions:
  contents: read
  pages: write
  id-token: write

concurrency:
  group: pages
  cancel-in-progress: true

jobs:
  build:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4

      - uses: actions/setup-node@v4
        with:
          node-version: 20
          cache: npm

      - run: npm ci

      - name: Build static site
        run: node bin/mdview.js build --out dist

      - uses: actions/upload-pages-artifact@v3
        with:
          path: dist

  deploy:
    needs: build
    runs-on: ubuntu-latest
    environment:
      name: github-pages
      url: ${{ steps.deployment.outputs.page_url }}
    steps:
      - id: deployment
        uses: actions/deploy-pages@v4
```

首次使用前，在仓库 **Settings → Pages → Build and deployment** 中把 Source 设为 **GitHub Actions**。

---

## GitLab CI

在仓库根目录新建 `.gitlab-ci.yml`：

```yaml
pages:
  image: node:20
  stage: deploy
  script:
    - npm ci
    - node bin/mdview.js build --out public
  artifacts:
    paths:
      - public
  rules:
    - if: $CI_COMMIT_BRANCH == $CI_DEFAULT_BRANCH
```

GitLab Pages 约定从名为 `public` 的产物目录发布站点，因此输出目录用 `--out public`。作业运行后，站点地址可在 **Settings → Pages** 查看（形如 `https://<namespace>.gitlab.io/<project>/`）。

---

## 自定义域名与子路径

- **仓库子路径**：相对资源路径使站点在 `https://user.github.io/repo/` 这类子路径下可直接工作，无需修改构建产物；
- **自定义域名**：按对应平台的要求配置 CNAME / DNS 即可，无需改动 `mdview build` 的输出；
- 由于路由使用 `?doc=` 查询参数而非路径，静态托管无需为每个文档配置 rewrite 规则。
