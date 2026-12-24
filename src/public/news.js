import { mountTabs } from '/tabs.js?v=20261224-v176';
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
  renderFilter();
}

const ticker = item => item?.symbol || item?.identifier;

/* A logo drawn in white on nothing needs a dark disc to be seen. */
function isWhite(image) {
  const canvas = document.createElement('canvas'); canvas.width = canvas.height = 24;
  const context = canvas.getContext('2d', { willReadFrequently: true });
  context.drawImage(image, 0, 0, 24, 24);
  const pixels = context.getImageData(0, 0, 24, 24).data;
  let seen = 0, clear = 0;
  for (let i = 0; i < pixels.length; i += 4) {
    if (pixels[i + 3] < 40) { clear++; continue; }
    if (Math.min(pixels[i], pixels[i + 1], pixels[i + 2]) < 225) return false;
    seen++;
  }
  return seen > 0 && clear > 0;
}

function logoOf(identifier, label) {
  const logo = node('span', label.slice(0, 3), 'news-logo'), image = node('img');
  image.alt = ''; image.loading = 'lazy'; image.addEventListener('error', () => image.remove(), { once: true });
  image.addEventListener('load', () => {
    logo.firstChild.textContent = '';  // the letters only stand in for a missing picture
    logo.classList.toggle('light', isWhite(image));
  }, { once: true });
  image.src = '/icons/' + encodeURIComponent(identifier) + '.png'; logo.append(image);
  return logo;
}

/* A drop-down of the shares that have stories, sorted by ticker (a native list cannot show logos). */
function renderFilter() {
  const items = state.config.instruments.filter(item => item.articles).sort((a, b) => ticker(a).localeCompare(ticker(b)));
  if (!items.some(item => item.identifier === state.filter)) state.filter = '';
  const box = $('#newsFilter'), menu = box.querySelector('.news-menu');
  const face = (identifier, label) => [...(identifier ? [logoOf(identifier, label)] : []), node('span', label)];
  const show = item => box.querySelector('summary').replaceChildren(...face(item?.identifier || '', item ? ticker(item) : 'Toutes'));
  const option = item => {
    const identifier = item?.identifier || '';
    const button = node('button', null, 'news-option'); button.type = 'button';
    button.setAttribute('aria-pressed', String(state.filter === identifier));
    button.append(...face(identifier, item ? ticker(item) : 'Toutes'));
    if (item?.name) button.append(node('small', item.name));
    button.addEventListener('click', () => {
      state.filter = identifier; state.page = 1; box.open = false;
      for (const other of menu.children) other.setAttribute('aria-pressed', String(other === button));
      show(item);
      loadArticles().catch(error => message(error.message, true));
    });
    return button;
  };
  const scroll = menu.scrollTop;
  show(items.find(item => item.identifier === state.filter));
  menu.replaceChildren(option(null), ...items.map(option));
  menu.scrollTop = scroll;
}
document.addEventListener('click', event => { if (!$('#newsFilter').contains(event.target)) $('#newsFilter').open = false; });
document.addEventListener('keydown', event => { if (event.key === 'Escape') $('#newsFilter').open = false; });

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

const DAY_MS = 86400000;
const timeFormat = new Intl.DateTimeFormat((globalThis.LOCALE||'fr-FR'), { timeStyle: 'short' });
function when(seconds) {
  const date = new Date(seconds * 1000), today = new Date();
  const days = Math.round((new Date(today.toDateString()) - new Date(date.toDateString())) / DAY_MS);
  if (days === 0) return `Aujourd’hui · ${timeFormat.format(date)}`;
  if (days === 1) return `Hier · ${timeFormat.format(date)}`;
  return dateFormat.format(date);
}

const opened = new Set();
/* One story: who it is about, how it weighs, its title, then the text folded until asked for. */
function articleCard(article, instrument) {
  const name = instrument?.name, symbol = ticker(instrument) || article.identifier;
  const sentiment = ['bullish', 'bearish'].includes(article.sentiment) ? article.sentiment : 'neutral';
  const score = Math.min(5, Math.max(1, Number(article.score) || 3));
  const card = node('article', null, `news-item news-${sentiment} news-score-${score}`);

  const logo = logoOf(article.identifier, symbol);
  const who = node('div', null, 'news-who');
  who.append(node('strong', name || symbol), node('small', [name ? symbol : '', when(article.createdAt)].filter(Boolean).join(' · ')));
  const head = node('header', null, 'news-head');
  head.append(logo, who, node('span', { bullish: '▲ Bullish', neutral: '● Neutre', bearish: '▼ Bearish' }[sentiment], 'news-sentiment'));

  const body = renderMarkdown(article.content);
  const weight = node('span', null, 'news-weight');
  weight.title = `Importance ${score}/5`; weight.setAttribute('role', 'img'); weight.setAttribute('aria-label', weight.title);
  for (let dot = 1; dot <= 5; dot++) weight.append(node('i', null, dot <= score ? 'on' : ''));
  const more = node('button', null, 'news-more'); more.type = 'button';
  const paint = () => {
    const open = opened.has(article.id);
    card.classList.toggle('open', open);
    more.textContent = open ? 'Réduire' : 'Lire la suite';
    more.setAttribute('aria-expanded', String(open));
  };
  more.addEventListener('click', () => {
    if (opened.has(article.id)) opened.delete(article.id); else opened.add(article.id);
    paint();
    if (!opened.has(article.id) && card.getBoundingClientRect().top < 0) card.scrollIntoView({ block: 'start' });
  });
  const remove = node('button', null, 'news-delete'); remove.type = 'button'; remove.title = 'Supprimer'; remove.setAttribute('aria-label', 'Supprimer');
  remove.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 7h16M9 7V4h6v3m3 0-1 13H7L6 7m4 4v5m4-5v5"/></svg>';
  remove.addEventListener('click', async () => {
    if (!confirm('Supprimer cette actualité ?')) return;
    try { await api('/api/news/delete-article', { id: article.id }); await Promise.all([loadArticles(), loadConfig()]); } catch (error) { message(error.message, true); }
  });
  const foot = node('footer', null, 'news-foot');
  foot.append(weight, node('span', article.source, 'news-source'), more, remove);
  card.append(head, node('h3', article.title), body, foot);
  paint();
  return card;
}

/* A short text is shown whole: no fold, no button. */
function fitCards() {
  for (const card of document.querySelectorAll('.news-item:not(.open)')) {
    const body = card.querySelector('.news-body');
    if (!body.clientHeight) continue;
    const short = body.scrollHeight <= body.clientHeight + 4;
    card.classList.toggle('whole', short);
    card.querySelector('.news-more').hidden = short;
  }
}
window.addEventListener('resize', fitCards);

async function loadArticles() {
  const query = `?page=${state.page}${state.filter ? '&identifier=' + encodeURIComponent(state.filter) : ''}`;
  const data = await api('/api/news' + query);
  state.page = data.page;
  const list = $('#newsList'); list.replaceChildren();
  if (!data.articles.length) list.append(node('p', 'Aucune actualité reçue pour le moment. Ouvrez l’onglet « Générer tâches planifiées » pour alimenter ce flux.', 'muted'));
  const known = new Map((state.config?.instruments || []).map(item => [item.identifier, item]));
  for (const article of data.articles) list.append(articleCard(article, known.get(article.identifier)));
  fitCards();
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
