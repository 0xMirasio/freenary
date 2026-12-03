import { EN, PATTERNS } from './i18n-en.js?v=20261203-v120';

export const lang = document.documentElement.lang === 'en' ? 'en' : 'fr';
export const locale = lang === 'en' ? 'en-GB' : 'fr-FR';

function exact(core) {
  if (Object.prototype.hasOwnProperty.call(EN, core)) return EN[core];
  for (const [pattern, replacement] of PATTERNS) {
    if (pattern.test(core)) return core.replace(pattern, replacement);
  }
  return null;
}

function translateCore(core) {
  const direct = exact(core);
  if (direct != null) return direct;
  const splitters = [[' · ', ' · '], ['\n', '\n'], [/(?<=[.?!])\s+/, ' ']];
  for (const [separator, joiner] of splitters) {
    const parts = core.split(separator);
    if (parts.length < 2) continue;
    let changed = false;
    const mapped = parts.map(part => {
      const result = translateCore(part.trim());
      if (result !== part.trim()) changed = true;
      return result;
    });
    if (changed) return mapped.join(joiner);
  }
  return core;
}

/** Translate a French source string into the active language (identity in French). */
export function t(text) {
  if (lang === 'fr' || typeof text !== 'string') return text;
  const match = text.match(/^(\s*)([\s\S]*?)(\s*)$/);
  if (!match[2]) return text;
  const core = match[2].replace(/[ \t]+/g, ' ');
  const result = translateCore(core);
  return result === core ? text : match[1] + result + match[3];
}

const ATTRIBUTES = ['title', 'aria-label', 'placeholder', 'alt'];
function translateNode(node) {
  if (node.nodeType === Node.TEXT_NODE) {
    const parent = node.parentNode;
    if (parent && /^(SCRIPT|STYLE|TEXTAREA)$/.test(parent.nodeName)) return;
    const next = t(node.nodeValue);
    if (next !== node.nodeValue) node.nodeValue = next;
    return;
  }
  if (node.nodeType !== Node.ELEMENT_NODE || /^(SCRIPT|STYLE)$/.test(node.nodeName)) return;
  for (const name of ATTRIBUTES) {
    if (node.hasAttribute(name)) {
      const next = t(node.getAttribute(name));
      if (next !== node.getAttribute(name)) node.setAttribute(name, next);
    }
  }
  if (node.nodeName === 'INPUT' && /^(button|submit)$/.test(node.type) && node.value) node.value = t(node.value);
  for (const child of node.childNodes) translateNode(child);
}

if (lang === 'en') {
  const run = () => {
    document.title = t(document.title);
    translateNode(document.body);
    new MutationObserver(records => {
      for (const record of records) {
        if (record.type === 'characterData') translateNode(record.target);
        else if (record.type === 'attributes') translateNode(record.target);
        else record.addedNodes.forEach(translateNode);
      }
    }).observe(document.body, { subtree: true, childList: true, characterData: true, attributes: true, attributeFilter: ATTRIBUTES });
  };
  if (document.body) run(); else document.addEventListener('DOMContentLoaded', run);
  for (const name of ['alert', 'confirm', 'prompt']) {
    const original = window[name].bind(window);
    window[name] = (message, ...rest) => original(t(String(message ?? '')), ...rest);
  }
}
