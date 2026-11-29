import test from 'node:test';
import assert from 'node:assert/strict';
import { renderMarkdown, splitFrontmatter, slugify } from '../src/render.js';

test('splitFrontmatter: 正常拆分与无 frontmatter', () => {
  const a = splitFrontmatter('---\nname: x\n---\n# h');
  assert.equal(a.frontmatterRaw, 'name: x');
  assert.equal(a.content, '# h');

  const b = splitFrontmatter('# h\n\ntext');
  assert.equal(b.frontmatterRaw, null);
  assert.equal(b.content, '# h\n\ntext');

  // 缺结束行视为无 frontmatter
  const c = splitFrontmatter('---\nname: x\n# h');
  assert.equal(c.frontmatterRaw, null);
  assert.equal(c.content, '---\nname: x\n# h');
});

test('renderMarkdown: frontmatter 与 title 优先级', () => {
  const raw = '---\nname: 测试标题\nsummary: 摘要\n---\n# 一级标题\n\n## 小节\n\n正文\n';
  const r = renderMarkdown(raw, { path: 'x/y.md' });
  assert.equal(r.title, '测试标题');
  assert.equal(r.frontmatter.name, '测试标题');
  assert.equal(r.frontmatter.summary, '摘要');
  assert.equal(r.frontmatterRaw, 'name: 测试标题\nsummary: 摘要');
  assert.match(r.html, /<h1 id="一级标题">一级标题<\/h1>/);
  assert.deepEqual(r.toc, [{ depth: 2, text: '小节', id: '小节' }]);
});

test('renderMarkdown: 无 frontmatter 时 title 取首个 h1，否则取文件名', () => {
  const withH1 = renderMarkdown('# Hello World\n\ntext', { path: 'docs/x.md' });
  assert.equal(withH1.frontmatter, null);
  assert.equal(withH1.frontmatterRaw, null);
  assert.equal(withH1.title, 'Hello World');

  const noH1 = renderMarkdown('just body text', { path: 'notes/资源管理方式.md' });
  assert.equal(noH1.title, '资源管理方式');
});

test('renderMarkdown: 坏 YAML 降级但保留原文', () => {
  const raw = '---\nname: [unclosed\n---\n# T\n';
  const r = renderMarkdown(raw, { path: 'bad.md' });
  assert.equal(r.frontmatter, null);
  assert.equal(r.frontmatterRaw, 'name: [unclosed');
  assert.equal(r.title, 'T');
});

test('renderMarkdown: TOC depth 2-4 且 slug 稳定去重', () => {
  const raw = '## A\n\n## A\n\n### A\n\n#### B\n\n##### C\n';
  const r = renderMarkdown(raw, { path: 'x.md' });
  assert.deepEqual(
    r.toc.map((t) => [t.depth, t.id]),
    [
      [2, 'a'],
      [2, 'a-2'],
      [3, 'a-3'],
      [4, 'b']
    ],
    '标题 id 去重，depth 5 不收录'
  );
  assert.match(r.html, /<h2 id="a">/);
  assert.match(r.html, /<h2 id="a-2">/);
  assert.match(r.html, /<h3 id="a-3">/);
  assert.match(r.html, /<h4 id="b">/);
});

test('slugify: 空白转连字符、去标点、保留中文', () => {
  assert.equal(slugify('Hello World'), 'hello-world');
  assert.equal(slugify('三层 模型!'), '三层-模型');
  assert.equal(slugify('  Trim  Me  '), 'trim-me');
});

test('renderMarkdown: 外链加 target/rel，内链不加', () => {
  const r = renderMarkdown('[ext](https://example.com) [rel](./a.md) [mail](mailto:a@b.c)', { path: 'x.md' });
  assert.match(r.html, /<a href="https:\/\/example.com" target="_blank" rel="noopener noreferrer">ext<\/a>/);
  assert.match(r.html, /<a href=".\/a.md">rel<\/a>/);
  assert.doesNotMatch(r.html, /<a href=".\/a.md"[^>]*target=/);
});

test('renderMarkdown: 基础清洗去 script/on* /javascript:', () => {
  const raw = [
    '<script>alert(1)</script>',
    '',
    '<img src=x onerror="alert(1)">',
    '',
    '<a href="javascript:alert(1)">x</a>',
    '',
    '<div onclick=evil()>y</div>'
  ].join('\n');
  const r = renderMarkdown(raw, { path: 'x.md' });
  assert.doesNotMatch(r.html, /<script/i);
  assert.doesNotMatch(r.html, /onerror/i);
  assert.doesNotMatch(r.html, /onclick/i);
  assert.doesNotMatch(r.html, /javascript:/i);
});

test('renderMarkdown: GFM 表格与任务列表', () => {
  const raw = '| a | b |\n|---|---|\n| 1 | 2 |\n\n- [x] done\n- [ ] todo\n';
  const r = renderMarkdown(raw, { path: 'x.md' });
  assert.match(r.html, /<table>/);
  assert.match(r.html, /<input[^>]*type="checkbox"/);
});

test('renderMarkdown: mermaid 代码块保留 language-mermaid 供前端渲染', () => {
  const raw = '```mermaid\nflowchart LR\n  A --> B\n```\n';
  const r = renderMarkdown(raw, { path: 'x.md' });
  assert.match(r.html, /<pre><code class="language-mermaid">/);
  assert.match(r.html, /flowchart LR/);
});
