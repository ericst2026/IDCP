import DOMPurify from 'dompurify';
import { marked } from 'marked';

/** Markdown as safe HTML (docs pages, operator descriptions). */
export const renderMarkdown = (md) => DOMPurify.sanitize(marked.parse(md || '', { gfm: true, breaks: false }));

/** The first paragraph of a Markdown text as plain words: for lists, the palette and tooltips. */
export function summaryOf(md) {
  const first = String(md || '').trim().split(/\n\s*\n/)[0] || '';
  return first.replace(/[`*_#>]/g, '').replace(/\[([^\]]*)\]\([^)]*\)/g, '$1').replace(/\s+/g, ' ').trim();
}
