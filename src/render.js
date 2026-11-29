// Markdown 渲染：frontmatter 拆分与 YAML 解析、marked GFM 渲染、稳定 slug + TOC、基础清洗。
import path from 'node:path';
import { Marked } from 'marked';
import { parse as parseYaml } from 'yaml';

const FRONTMATTER_FENCE = '---';

/**
 * 拆分 frontmatter。首行必须为 `---`；找不到结束行则视为无 frontmatter。
 * @returns {{frontmatterRaw: string|null, content: string}}
 */
export function splitFrontmatter(raw) {
  const text = String(raw ?? '').replace(/^\uFEFF/, '');
  const lines = text.split('\n');
  if (lines.length > 0 && lines[0].trim() === FRONTMATTER_FENCE) {
    for (let i = 1; i < lines.length; i++) {
      if (lines[i].trim() === FRONTMATTER_FENCE) {
        return {
          frontmatterRaw: lines.slice(1, i).join('\n'),
          content: lines.slice(i + 1).join('\n')
        };
      }
    }
  }
  return { frontmatterRaw: null, content: text };
}

function decodeEntities(s) {
  return String(s)
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&');
}

/** 去掉 HTML 标签，返回纯文本。 */
export function stripTags(html) {
  return decodeEntities(String(html ?? '').replace(/<[^>]*>/g, ''));
}

/** 稳定 slug：小写、空白转 `-`、去掉非字母数字中文与连字符。 */
export function slugify(text) {
  let s = stripTags(text).toLowerCase().replace(/\s+/g, '-');
  s = s.replace(/[^\p{L}\p{N}-]/gu, '');
  s = s.replace(/-{2,}/g, '-').replace(/^-+|-+$/g, '');
  return s || 'section';
}

function escapeHtml(s) {
  return String(s)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

function escapeAttr(s) {
  return String(s)
    .replace(/&/g, '&amp;')
    .replace(/"/g, '&quot;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

/** 基础清洗：去 script 块/标签、on* 内联事件、javascript: 协议。 */
export function sanitizeHtml(html) {
  let out = String(html ?? '');
  out = out.replace(/<script\b[^>]*>[\s\S]*?<\/script\s*>/gi, '');
  out = out.replace(/<script\b[^>]*\/?>/gi, '').replace(/<\/script\s*>/gi, '');
  out = out.replace(/(\s)on[a-z]+\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi, '$1');
  out = out.replace(/javascript:/gi, '');
  return out;
}

function isExternalHref(href) {
  return /^(?:https?:)?\/\//i.test(href) || /^mailto:/i.test(href);
}

function basenameNoExt(p) {
  if (!p) return 'Untitled';
  const base = path.basename(String(p).replace(/\\/g, '/'));
  return base.replace(/\.(markdown|md)$/i, '') || base || 'Untitled';
}

/**
 * 渲染 Markdown。
 * @param {string} raw 原始文本
 * @param {{path?: string}} [context] path 用于标题兜底
 * @returns {{title:string, frontmatter:object|null, frontmatterRaw:string|null, html:string, toc:Array}}
 */
export function renderMarkdown(raw, context = {}) {
  const { frontmatterRaw, content } = splitFrontmatter(raw);

  let frontmatter = null;
  if (frontmatterRaw !== null && frontmatterRaw.trim() !== '') {
    try {
      const parsed = parseYaml(frontmatterRaw);
      frontmatter = parsed === undefined ? null : parsed;
    } catch {
      frontmatter = null; // 坏 YAML：保留原文，frontmatter 置空
    }
  }

  const toc = [];
  const usedIds = new Set();
  let firstH1 = null;

  function uniqueSlug(base) {
    const baseSlug = base || 'section';
    let slug = baseSlug;
    let n = 1;
    while (usedIds.has(slug)) {
      n += 1;
      slug = `${baseSlug}-${n}`;
    }
    usedIds.add(slug);
    return slug;
  }

  const renderer = {
    heading(token) {
      const inner = this.parser.parseInline(token.tokens || []);
      const plain = stripTags(inner).trim();
      const id = uniqueSlug(slugify(plain));
      if (token.depth === 1 && firstH1 === null) firstH1 = plain;
      if (token.depth >= 2 && token.depth <= 4) {
        toc.push({ depth: token.depth, text: plain, id });
      }
      return `<h${token.depth} id="${id}">${inner}</h${token.depth}>\n`;
    },
    link(token) {
      const text = token.tokens ? this.parser.parseInline(token.tokens) : escapeHtml(token.text || '');
      const href = token.href || '';
      const titleAttr = token.title ? ` title="${escapeAttr(token.title)}"` : '';
      const extAttr = isExternalHref(href) ? ' target="_blank" rel="noopener noreferrer"' : '';
      return `<a href="${escapeAttr(href)}"${titleAttr}${extAttr}>${text}</a>`;
    }
  };

  const marked = new Marked({ gfm: true, breaks: false, renderer });
  let html = marked.parse(content);
  if (typeof html !== 'string') html = String(html ?? '');
  html = sanitizeHtml(html);

  let title = null;
  if (frontmatter && typeof frontmatter === 'object' && !Array.isArray(frontmatter)) {
    const name = frontmatter.name;
    if (typeof name === 'string' && name.trim()) title = name.trim();
    else if (typeof name === 'number') title = String(name);
  }
  if (!title && firstH1 && firstH1.trim()) title = firstH1.trim();
  if (!title) title = basenameNoExt(context.path);

  return {
    title,
    frontmatter,
    frontmatterRaw: frontmatterRaw !== null ? frontmatterRaw : null,
    html,
    toc
  };
}
