// Rebuild the packaged browser assets in web/vendor/ (highlight.js + mermaid).
// highlight.js ships ESM/CJS entry points that esbuild wraps in a namespace object,
// but the browser expects a plain `hljs` global with `highlightElement`. We bundle
// the common language set and expose the instance directly as `globalThis.hljs`.
// mermaid ships a prebuilt UMD bundle (dist/mermaid.min.js) that exposes `globalThis.mermaid`.
import { build } from 'esbuild';
import { copyFileSync, mkdirSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, '..');
const outDir = join(root, 'web', 'vendor');
mkdirSync(outDir, { recursive: true });

await build({
  entryPoints: [require.resolve('highlight.js/lib/common')],
  bundle: true,
  format: 'iife',
  globalName: '__hljsModule',
  minify: true,
  footer: { js: 'globalThis.hljs = __hljsModule.default || __hljsModule;' },
  outfile: join(outDir, 'highlight.min.js')
});

copyFileSync(require.resolve('highlight.js/styles/github.min.css'), join(outDir, 'highlight-light.css'));
copyFileSync(require.resolve('highlight.js/styles/github-dark.min.css'), join(outDir, 'highlight-dark.css'));

// mermaid：直接复制官方预构建的 UMD 包（自包含，离线可用）。
const mermaidRoot = dirname(dirname(require.resolve('mermaid')));
copyFileSync(join(mermaidRoot, 'dist', 'mermaid.min.js'), join(outDir, 'mermaid.min.js'));

// lucide：复制官方 vanilla 版 UMD 包（暴露 globalThis.lucide.createIcons，离线可用）。
let lucideFile;
try {
  lucideFile = join(dirname(require.resolve('lucide/package.json')), 'dist', 'umd', 'lucide.min.js');
} catch (err) {
  // 某些 exports 配置不允许解析 package.json 时的兜底：由 main 入口回溯包根。
  lucideFile = join(dirname(dirname(dirname(require.resolve('lucide')))), 'dist', 'umd', 'lucide.min.js');
}
copyFileSync(lucideFile, join(outDir, 'lucide.min.js'));

console.log('vendor build complete:', outDir);
