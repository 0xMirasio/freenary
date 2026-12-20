/* Safe Markdown (CommonMark subset + GFM tables) for the AI reviews. Text always goes into text nodes: raw HTML is
   shown as text, never interpreted. Supported: # ## ### headings, paragraphs, - / 1. lists, > quotes, --- rules,
   ``` code blocks, | tables | with alignment, **bold**, *italic*, `code`, ~~strike~~ and [links](https://…). */

function node(tag, text, cls) {
  const element = document.createElement(tag);
  if (text != null) element.textContent = text;
  if (cls) element.className = cls;
  return element;
}

const INLINE = /(\*\*[^*]+\*\*|__[^_]+__|~~[^~]+~~|\*[^*\s][^*]*\*|_[^_\s][^_]*_|`[^`]+`|\[[^\]]+\]\(https:\/\/[^\s)]+\))/g;

export function inline(parent, text) {
  for (const part of text.split(INLINE)) {
    if (!part) continue;
    let match;
    if ((part.startsWith('**') && part.endsWith('**') || part.startsWith('__') && part.endsWith('__')) && part.length > 4) {
      const strong = node('strong'); inline(strong, part.slice(2, -2)); parent.append(strong);
    } else if (part.startsWith('~~') && part.endsWith('~~') && part.length > 4) parent.append(node('del', part.slice(2, -2)));
    else if (part.startsWith('`') && part.endsWith('`') && part.length > 2) parent.append(node('code', part.slice(1, -1)));
    else if ((part.startsWith('*') && part.endsWith('*') || part.startsWith('_') && part.endsWith('_')) && part.length > 2) {
      const em = node('em'); inline(em, part.slice(1, -1)); parent.append(em);
    } else if ((match = part.match(/^\[([^\]]+)\]\((https:\/\/[^\s)]+)\)$/))) {
      const link = node('a', match[1]); link.href = match[2]; link.target = '_blank'; link.rel = 'noopener noreferrer nofollow'; parent.append(link);
    } else parent.append(document.createTextNode(part));
  }
}

const cells = line => line.trim().replace(/^\|/, '').replace(/\|$/, '').split('|').map(cell => cell.trim());
const isSeparator = line => /^\s*\|?\s*:?-{3,}:?\s*(\|\s*:?-{3,}:?\s*)*\|?\s*$/.test(line);

export function renderMarkdown(source, className = 'markdown-body') {
  const root = node('div', null, className);
  const lines = String(source || '').replace(/\r\n?/g, '\n').split('\n');
  let paragraph = null, list = null, quote = null;
  const close = () => { paragraph = list = quote = null; };
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    let match;
    if (/^\s*```/.test(line)) {  // fenced code: shown as text
      close();
      const code = [];
      for (i++; i < lines.length && !/^\s*```/.test(lines[i]); i++) code.push(lines[i]);
      const pre = node('pre'); pre.append(node('code', code.join('\n'))); root.append(pre);
      continue;
    }
    if (!line.trim()) { close(); continue; }
    if (/^\s*(---|\*\*\*|___)\s*$/.test(line)) { close(); root.append(node('hr')); continue; }
    if ((match = line.match(/^(#{1,6})\s+(.*?)\s*#*\s*$/))) {
      close();
      const heading = node(`h${Math.min(match[1].length + 1, 4)}`); inline(heading, match[2]); root.append(heading);
      continue;
    }
    if (line.includes('|') && i + 1 < lines.length && isSeparator(lines[i + 1])) {
      close();
      const head = cells(line), align = cells(lines[i + 1]).map(cell => cell.endsWith(':') ? (cell.startsWith(':') ? 'center' : 'right') : 'left');
      const wrap = node('div', null, 'markdown-table'), table = node('table'), thead = node('thead'), body = node('tbody'), row = node('tr');
      head.forEach((cell, index) => { const th = node('th'); th.style.textAlign = align[index] || 'left'; inline(th, cell); row.append(th); });
      thead.append(row);
      for (i += 2; i < lines.length && lines[i].includes('|') && lines[i].trim(); i++) {
        const tr = node('tr');
        cells(lines[i]).slice(0, head.length).forEach((cell, index) => { const td = node('td'); td.style.textAlign = align[index] || 'left'; inline(td, cell); tr.append(td); });
        body.append(tr);
      }
      i--;
      table.append(thead, body); wrap.append(table); root.append(wrap);
      continue;
    }
    if ((match = line.match(/^\s*>\s?(.*)$/))) {
      if (!quote) { paragraph = list = null; quote = node('blockquote'); root.append(quote); }
      else quote.append(node('br'));
      inline(quote, match[1]);
      continue;
    }
    if ((match = line.match(/^\s*(?:[-*+•]|(\d+)[.)])\s+(.*)$/))) {
      const ordered = match[1] !== undefined;
      if (!list || list.tagName !== (ordered ? 'OL' : 'UL')) { paragraph = quote = null; list = node(ordered ? 'ol' : 'ul'); root.append(list); }
      const item = node('li'); inline(item, match[2]); list.append(item);
      continue;
    }
    list = quote = null;
    if (!paragraph) { paragraph = node('p'); root.append(paragraph); } else paragraph.append(node('br'));
    inline(paragraph, line.trim());
  }
  return root;
}
