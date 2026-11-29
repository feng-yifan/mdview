# mdview

> [中文](./README.md)

Turn every Markdown file in your project into a browsable website: a directory tree on the left, beautifully rendered content on the right, with automatic Git worktree detection and switching. Great for reading docs, knowledge bases, READMEs and notes locally.

## Features

**Browsing & rendering**

- Directory-tree navigation, showing only folders and files that contain Markdown
- GFM rendering: tables, task lists, strikethrough, heading anchors and a right-hand outline
- YAML frontmatter rendered as a metadata card
- Syntax highlighting for code blocks with one-click copy
- Built-in Mermaid: flowcharts, sequence/class/state diagrams and more
- Live reload when Markdown files change

**Git integration**

- Detects Git worktrees and lets you switch between them (`N worktrees`)
- **Uncommitted-changes diff**: renders old and new versions to HTML and compares them block by block, splitting each change into a "removed block (soft red)" + "added block (soft green)"; shows only changed content, without strikethrough; changed words are strongly highlighted; headings, lists, tables and quotes are compared as matching block types
- **File Git history and per-commit diff**: pick a commit (`short SHA · message · author · time`, newest first) to see a full-width removed/added diff
- The right-hand outline is rebuilt for each view (preview / uncommitted / history) and jump-links to headings

**Interface & theme**

- Clean reading page: no cluttered breadcrumbs or footer; a fixed header toolbar keeps view switching and "previous / next change" controls always visible
- Light/dark theme that follows the system by default and can be toggled; the accent is neutral black/white/grey, semantic colors are used only meaningfully
- Content width auto-fits and fills the middle area
- Left/right sidebars are resizable by dragging and remember their width; double-click a divider to reset

**Static export**

- The `build` subcommand precompiles Markdown into a pure static site, hostable on GitHub Pages / GitLab Pages or any static file server

## Installation

Requires Node.js 20 or later.

```bash
# Global install
npm install -g @feng-yifan/mdview

# Or run without installing
npx @feng-yifan/mdview
```

After installation, use `mdview` in any directory.

## Usage

```bash
mdview                 # browse the current directory
mdview ~/notes         # browse a specific directory
mdview --port 4317     # set the port
mdview --no-open       # don't open the browser automatically
```

You can run multiple instances in different directories: if the default port `4317` is taken, it automatically falls back to the next free port and prints the actual port in the startup log.

Options:

| Option | Description |
|--------|-------------|
| `-p, --port <n>` | Port, default `4317`; falls back to the next free port if taken; `0` picks a random port |
| `-H, --host <addr>` | Bind address, default `127.0.0.1` (local access only) |
| `--open` / `--no-open` | Whether to open the browser (opens automatically in a terminal) |
| `-r, --root <path>` | Navigation root (relative to each worktree) |
| `--ignore <glob>` | Add ignore rules; repeatable |
| `--title <text>` | Header title |
| `--no-worktrees` | Disable worktree switching; browse the current directory only |
| `--theme <auto\|light\|dark>` | Initial theme |
| `-o, --out <dir>` | Output directory for `build` mode, default `dist` (relative to the current directory) |
| `-v, --version` / `-h, --help` | Version / help |

## Static site export

`mdview` can precompile Markdown into a **pure static site**, no Node server required, hostable on GitHub Pages / GitLab Pages or any static file server.

```bash
npx @feng-yifan/mdview build          # output to ./dist
mdview build ./docs --title "Project docs" --out dist
```

Output structure:

```
dist/
  index.html
  app.js  app.css  static-runtime.js
  vendor/
  api/info.json  api/tree.json  api/doc/<base64url(relative path)>.json
  .nojekyll
  .mdview-static.json
```

- All asset references are relative, so the site works under a repository subpath (e.g. `https://user.github.io/repo/`) or a custom domain;
- Documents are selected with the `?doc=<relative path>` query parameter (e.g. `index.html?doc=docs/guide.md`), **not hash routing** (to avoid clashing with heading anchors);
- The "uncommitted changes / history" views and worktree switching are hidden in static mode;
- A `.nojekyll` file is generated automatically, so GitHub Pages needs no extra configuration.

See [docs/pages-deploy.md](docs/pages-deploy.md) for complete GitHub Actions / GitLab CI examples.

## Worktrees

When started inside a Git repository, `mdview` reads `git worktree list`:

- The header shows `N worktrees`, with the one you started in selected by default;
- Use the dropdown to switch to any worktree; each uses its own tree and documents, and the current file is kept when switching (falling back to a default file if the target worktree doesn't have it);
- Other worktrees inside the main repo, such as `.agents/worktrees/*`, are not duplicated in the main tree but listed as separate worktrees.

## Security

- Binds to `127.0.0.1` by default — local access only;
- Read-only browsing: never modifies files, makes no outbound network requests;
- Serves only Markdown files within the worktree root; path traversal (`../`) is rejected.

## License

MIT. See [LICENSE](LICENSE).
