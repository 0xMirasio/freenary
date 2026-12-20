import { mountTabs } from '/tabs.js?v=20261220-v150';
import { getView, setView } from '/ui-state.js?v=20261220-v150';
const $ = selector => document.querySelector(selector);
const dateFormat = new Intl.DateTimeFormat((globalThis.LOCALE||'fr-FR'), { dateStyle: 'medium', timeStyle: 'short' });
const state = { config: null, selected: new Set(), page: 1, filter: '' };

async function api(path, body) {
  const response = await fetch(path, body === undefined ? {} : { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  if (response.status === 401) { location.replace('/auth.html'); throw new Error('Connexion requise'); }
  const result = await response.json();
  if (!response.ok) throw new Error(result.error || 'Opération impossible');
  return result;
}

function node(tag, text, cls) {
  const element = document.createElement(tag);
  if (text != null) element.textContent = text;
  if (cls) element.className = cls;
  return element;
}

/* Minimal, safe Markdown: everything is escaped as text nodes; only bold, italic, code, http(s) links, lists and headings. */
function inline(parent, text) {
  const pattern = /(\*\*[^*]+\*\*|\*[^*\s][^*]*\*|`[^`]+`|\[[^\]]+\]\(https?:\/\/[^\s)]+\))/g;
  text.split(pattern).forEach(part => {
    if (!part) return;
    let match;
    if (part.startsWith('**') && part.endsWith('**') && part.length > 4) parent.append(node('strong', part.slice(2, -2)));
    else if (part.startsWith('`') && part.endsWith('`') && part.length > 2) parent.append(node('code', part.slice(1, -1)));
    else if (part.startsWith('*') && part.endsWith('*') && part.length > 2) parent.append(node('em', part.slice(1, -1)));
    else if ((match = part.match(/^\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)$/))) {
      const link = node('a', match[1]); link.href = match[2]; link.target = '_blank'; link.rel = 'noopener noreferrer nofollow'; parent.append(link);
    } else parent.append(document.createTextNode(part));
  });
}

export function renderMarkdown(source) {
  const root = node('div', null, 'news-body');
  let list = null, paragraph = null;
  const flush = () => { list = paragraph = null; };
  for (const raw of source.split('\n')) {
    const line = raw.trimEnd();
    let match;
    if (!line.trim()) { flush(); continue; }
    if ((match = line.match(/^\s*(?:[-*•]|\d+[.)])\s+(.*)$/))) {
      const ordered = /^\s*\d/.test(line);
      if (!list || list.tagName !== (ordered ? 'OL' : 'UL')) { list = node(ordered ? 'ol' : 'ul'); root.append(list); }
      const item = node('li'); inline(item, match[1]); list.append(item); paragraph = null;
    } else if ((match = line.match(/^#{1,6}\s+(.*)$/))) {
      flush(); const heading = node('h4'); inline(heading, match[1]); root.append(heading);
    } else {
      list = null;
      if (!paragraph) { paragraph = node('p'); root.append(paragraph); } else paragraph.append(document.createElement('br'));
      inline(paragraph, line.trim());
    }
  }
  return root;
}

function message(text, error = false) {
  const box = $('#pageMessage'); box.textContent = text; box.classList.toggle('negative', error); box.hidden = !text;
}

function renderInstruments() {
  const list = $('#newsInstruments'); list.replaceChildren();
  const items = state.config.instruments;
  if (!items.length) list.append(node('li', 'Aucun instrument : ajoutez un ISIN ci-dessus.', 'news-empty'));
  for (const item of items) {
    const row = node('li', null, item.sources.includes('Suivi') ? 'news-saved' : ''), label = node('label'), box = node('input');
    box.type = 'checkbox'; box.checked = state.selected.has(item.identifier);
    box.addEventListener('change', () => { box.checked ? state.selected.add(item.identifier) : state.selected.delete(item.identifier); saveTracked(); });
    const text = node('span'); text.append(node('strong', item.identifier));
    if (item.name) text.append(node('span', item.name, 'news-name'));
    label.append(box, text); row.append(label);
    const origin = item.sources.includes('Suivi') ? '★ TradingView' : item.sources.join(' · ');
    if (origin) row.append(node('span', origin, item.sources.includes('Suivi') ? 'news-origin news-origin-saved' : 'news-origin'));
    if (item.articles) row.append(node('span', `${item.articles} actu${item.articles > 1 ? 's' : ''}`, 'news-badge'));
    list.append(row);
  }
  $('#newsCount').textContent = `${state.selected.size} sélectionné${state.selected.size > 1 ? 's' : ''}`;
  $('#newsAll').checked = items.length > 0 && state.selected.size === items.length;
  const filter = $('#newsFilter'); const current = state.filter;
  filter.replaceChildren(new Option('Toutes', ''), ...items.filter(item => item.articles).map(item => new Option(item.identifier, item.identifier)));
  filter.value = items.some(item => item.articles && item.identifier === current) ? current : '';
  state.filter = filter.value;
}

function renderTokens() {
  const select = $('#newsToken'); const previous = select.value;
  select.replaceChildren(...state.config.tokens.map(token => new Option(`${token.name} · ${token.preview}`, token.id)));
  if (!state.config.tokens.length) select.append(new Option('Aucun token : créez-en un', ''));
  if (previous && state.config.tokens.some(token => String(token.id) === previous)) select.value = previous;
  $('#newsDeleteToken').disabled = !state.config.tokens.length;
}

let saving = Promise.resolve();
function saveTracked() {
  renderInstruments();
  saving = saving.then(() => api('/api/news/tracked', { identifiers: [...state.selected] })).catch(error => { $('#newsSetupError').textContent = error.message; });
}

async function loadConfig() {
  state.config = await api('/api/news/config');
  state.selected = new Set(state.config.instruments.filter(item => item.tracked).map(item => item.identifier));
  renderTokens(); renderInstruments();
}

function pagination(page, pages) {
  const nav = $('#newsPages'); nav.replaceChildren();
  if (pages < 2) return;
  const add = (label, target, extra = {}) => {
    const button = node('button', label); button.type = 'button'; button.disabled = !!extra.disabled;
    if (extra.active) { button.className = 'active'; button.setAttribute('aria-current', 'page'); }
    button.addEventListener('click', () => { state.page = target; loadArticles(); });
    nav.append(button);
  };
  add('←', Math.max(1, page - 1), { disabled: page === 1 });
  let previous = 0;
  for (let number = 1; number <= pages; number++) {
    if (number !== 1 && number !== pages && Math.abs(number - page) > 1) continue;
    if (number - previous > 1) nav.append(node('span', '…'));
    add(String(number), number, { active: number === page }); previous = number;
  }
  add('→', Math.min(pages, page + 1), { disabled: page === pages });
}

async function loadArticles() {
  const query = `?page=${state.page}${state.filter ? '&identifier=' + encodeURIComponent(state.filter) : ''}`;
  const data = await api('/api/news' + query);
  state.page = data.page;
  const list = $('#newsList'); list.replaceChildren();
  if (!data.articles.length) list.append(node('p', 'Aucune actualité reçue pour le moment. Ouvrez l’onglet « Générer tâches planifiées » pour alimenter ce flux.', 'muted'));
  for (const article of data.articles) {
    const sentiment = ['bullish', 'bearish'].includes(article.sentiment) ? article.sentiment : 'neutral';
    const score = Math.min(5, Math.max(1, Number(article.score) || 3));
    const item = node('article', null, `news-item news-${sentiment} news-score-${score}`), meta = node('div', null, 'news-meta');
    const remove = node('button', 'Supprimer', 'news-delete'); remove.type = 'button';
    remove.addEventListener('click', async () => {
      if (!confirm('Supprimer cette actualité ?')) return;
      try { await api('/api/news/delete-article', { id: article.id }); await Promise.all([loadArticles(), loadConfig()]); } catch (error) { message(error.message, true); }
    });
    const label = { bullish: '▲ Bullish', neutral: '● Neutre', bearish: '▼ Bearish' }[sentiment];
    meta.append(node('span', article.identifier, 'news-tag'), node('span', label, 'news-sentiment'), node('span', dateFormat.format(new Date(article.createdAt * 1000))), node('span', '· ' + article.source), remove);
    const heading = node('h3'), stars = node('span', '★'.repeat(score) + '☆'.repeat(5 - score), 'news-stars');
    stars.title = `Importance ${score}/5`; stars.setAttribute('aria-label', stars.title);
    heading.append(stars, document.createTextNode(' ' + article.title));
    item.append(meta, heading, renderMarkdown(article.content)); list.append(item);
  }
  pagination(data.page, data.pages);
}

$('#newsAddForm').addEventListener('submit', event => {
  event.preventDefault();
  const value = event.target.elements.identifier.value.trim().toUpperCase();
  if (!value) return;
  if (!/^[A-Z0-9.^=-]{1,40}$/.test(value)) { $('#newsSetupError').textContent = 'Indiquez un ticker ou un ISIN valide.'; return; }
  $('#newsSetupError').textContent = '';
  if (!state.config.instruments.some(item => item.identifier === value)) state.config.instruments.push({ identifier: value, name: null, sources: ['Ajouté'], tracked: true, articles: 0 });
    state.selected.add(value); event.target.reset(); saveTracked();
});
$('#newsAll').addEventListener('change', event => {
  state.selected = new Set(event.target.checked ? state.config.instruments.map(item => item.identifier) : []); saveTracked();
});
$('#newsFilter').addEventListener('change', event => { state.filter = event.target.value; state.page = 1; loadArticles(); });
$('#newsTokenForm').addEventListener('submit', async event => {
  event.preventDefault(); $('#newsSetupError').textContent = '';
  try {
    const created = await api('/api/news/tokens', { name: event.target.elements.name.value });
    event.target.reset(); await loadConfig(); $('#newsToken').value = String(created.id);
  } catch (error) { $('#newsSetupError').textContent = error.message; }
});
$('#newsDeleteToken').addEventListener('click', async () => {
  const id = Number($('#newsToken').value);
  if (!id || !confirm('Révoquer ce token ? Les tâches planifiées qui l’utilisent ne pourront plus envoyer d’actualités.')) return;
  try { await api('/api/news/delete-token', { id }); await loadConfig(); } catch (error) { $('#newsSetupError').textContent = error.message; }
});
$('#newsGenerate').addEventListener('click', async () => {
  $('#newsSetupError').textContent = '';
  try {
    await saving;
    const { prompt } = await api('/api/news/prompt', { tokenId: Number($('#newsToken').value) || null, identifiers: [...state.selected], time: $('#newsTime').value || '08:00', lang: document.documentElement.lang });
    $('#newsPromptText').value = prompt; $('#newsPromptDialog').showModal();
  } catch (error) { $('#newsSetupError').textContent = error.message; }
});
let legacyTime = null;
try { legacyTime = localStorage.getItem('freenary.newsTime'); } catch { /* storage unavailable */ }
$('#newsTime').value = getView('news.time', legacyTime || '08:00');
$('#newsTime').addEventListener('change', () => setView('news.time', $('#newsTime').value));
mountTabs($('#viewTabs'), { initial: 'feed' });
$('#newsPromptClose').addEventListener('click', () => $('#newsPromptDialog').close());
$('#newsPromptCopy').addEventListener('click', async () => {
  const area = $('#newsPromptText'); area.select();
  try { await navigator.clipboard.writeText(area.value); } catch { document.execCommand('copy'); }
  $('#newsPromptCopy').textContent = 'Copié ✓'; setTimeout(() => { $('#newsPromptCopy').textContent = 'Copier le prompt'; }, 1800);
});
$('#refreshButton').addEventListener('click', () => Promise.all([loadConfig(), loadArticles()]).catch(error => message(error.message, true)));

api('/api/auth/me').then(async ({ user }) => {
  $('#accountButton').textContent = user.name.split(/\s+/).map(part => part[0]).join('').slice(0, 2).toUpperCase();
  await loadConfig(); await loadArticles();
}).catch(error => message(error.message, true));
setInterval(() => { if (!document.hidden) loadArticles().catch(() => {}); }, 60_000);
