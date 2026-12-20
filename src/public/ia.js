import { mountTabs } from '/tabs.js?v=20261220-v150';
import { getView, setView } from '/ui-state.js?v=20261220-v150';
import { renderMarkdown } from '/markdown.js?v=20261220-v160';

const $ = selector => document.querySelector(selector);
const dateFormat = new Intl.DateTimeFormat((globalThis.LOCALE || 'fr-FR'), { dateStyle: 'medium', timeStyle: 'short' });
const state = { config: null, aspects: new Set(), page: 1 };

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

function message(text, error = false) {
  const box = $('#pageMessage'); box.textContent = text; box.classList.toggle('negative', error); box.hidden = !text;
}

function checkbox(name, value, label, checked = true) {
  const wrap = node('label'), box = node('input');
  box.type = 'checkbox'; box.name = name; box.value = value; box.checked = checked;
  wrap.append(box, node('span', label));
  return wrap;
}

/* ---------- tokens and what they can read ---------- */
function renderTokens() {
  const select = $('#aiToken'), previous = select.value;
  select.replaceChildren(...state.config.tokens.map(token => new Option(`${token.name} · ${token.preview}`, token.id)));
  if (!state.config.tokens.length) select.append(new Option('Aucun token : créez-en un', ''));
  if (previous && state.config.tokens.some(token => String(token.id) === previous)) select.value = previous;
  $('#aiDeleteToken').disabled = !state.config.tokens.length;
  renderScopes();
}

function renderScopes() {
  const token = state.config.tokens.find(item => String(item.id) === $('#aiToken').value);
  const list = $('#aiTokenScopes'); list.replaceChildren();
  if (!token) return;
  const portfolios = Object.fromEntries(state.config.portfolios.map(item => [item.id, item.name]));
  const data = Object.fromEntries(state.config.data.map(item => [item.id, item.label]));
  list.append(node('li', token.scopes.portfolios.map(id => portfolios[id] || 'Portefeuille supprimé').join(' · '), 'ai-scope-books'));
  for (const id of token.scopes.data) list.append(node('li', data[id] || id));
  if (token.lastUsedAt) list.append(node('li', `Dernière utilisation : ${dateFormat.format(new Date(token.lastUsedAt * 1000))}`, 'muted'));
}

function renderChoices() {
  // Every portfolio and every kind of data is ticked by default: the user unticks what the AI must not read.
  $('#aiPortfolioChoices').replaceChildren(...state.config.portfolios.map(item => checkbox('portfolios', item.id, item.name)));
  $('#aiDataChoices').replaceChildren(...state.config.data.map(item => checkbox('data', item.id, item.label)));
}

function renderAspects() {
  const list = $('#aiAspects'); list.replaceChildren();
  for (const aspect of state.config.aspects) {
    const row = node('li'), label = node('label'), box = node('input'), text = node('span');
    box.type = 'checkbox'; box.checked = state.aspects.has(aspect.id);
    box.addEventListener('change', () => { box.checked ? state.aspects.add(aspect.id) : state.aspects.delete(aspect.id); saveAspects(); });
    text.append(node('strong', aspect.label), node('span', aspect.brief, 'news-name'));
    label.append(box, text); row.append(label); list.append(row);
  }
  $('#aiAspectCount').textContent = `${state.aspects.size} / ${state.config.aspects.length}`;
  $('#aiAllAspects').checked = state.aspects.size === state.config.aspects.length;
}

function saveAspects() { setView('ai.aspects', [...state.aspects]); renderAspects(); }

async function loadConfig() {
  state.config = await api('/api/ai/config?lang=' + encodeURIComponent(document.documentElement.lang || 'fr'));
  const saved = getView('ai.aspects', null);
  const known = state.config.aspects.map(item => item.id);
  state.aspects = new Set(Array.isArray(saved) ? saved.filter(id => known.includes(id)) : known);
  renderTokens(); renderChoices(); renderAspects();
}

/* ---------- published reviews ---------- */
function pagination(page, pages) {
  const nav = $('#aiPages'); nav.replaceChildren();
  if (pages < 2) return;
  for (let number = 1; number <= pages; number++) {
    const button = node('button', String(number)); button.type = 'button';
    if (number === page) { button.className = 'active'; button.setAttribute('aria-current', 'page'); }
    button.addEventListener('click', () => { state.page = number; loadReports(); });
    nav.append(button);
  }
}

async function loadReports() {
  const data = await api('/api/ai/reports?page=' + state.page);
  state.page = data.page;
  const list = $('#aiReports'); list.replaceChildren();
  if (!data.reports.length) list.append(node('p', 'Aucun bilan reçu pour le moment.', 'muted'));
  data.reports.forEach((report, index) => {
    const item = node('details', null, 'ai-report'), summary = node('summary'), meta = node('span', null, 'news-meta');
    item.open = index === 0 && data.page === 1;  // the latest review is open
    const remove = node('button', 'Supprimer', 'news-delete'); remove.type = 'button';
    remove.addEventListener('click', async event => {
      event.preventDefault();
      if (!confirm('Supprimer ce bilan ?')) return;
      try { await api('/api/ai/delete-report', { id: report.id }); await loadReports(); } catch (error) { message(error.message, true); }
    });
    meta.append(node('span', dateFormat.format(new Date(report.createdAt * 1000))), node('span', '· ' + report.source), remove);
    summary.append(node('strong', report.title, 'ai-report-title'), meta);
    item.append(summary, renderMarkdown(report.content, 'markdown-body ai-report-body'));
    list.append(item);
  });
  pagination(data.page, data.pages);
}

/* ---------- events ---------- */
$('#aiToken').addEventListener('change', renderScopes);
$('#aiTokenForm').addEventListener('submit', async event => {
  event.preventDefault(); $('#aiSetupError').textContent = '';
  const form = event.target;
  const picked = name => [...form.querySelectorAll(`input[name="${name}"]:checked`)].map(box => box.value);
  try {
    const created = await api('/api/ai/tokens', { name: form.elements.name.value, scopes: { portfolios: picked('portfolios'), data: picked('data') } });
    form.elements.name.value = ''; await loadConfig(); $('#aiToken').value = String(created.id); renderScopes();
  } catch (error) { $('#aiSetupError').textContent = error.message; }
});
$('#aiDeleteToken').addEventListener('click', async () => {
  const id = Number($('#aiToken').value);
  if (!id || !confirm('Révoquer ce token ? Les tâches planifiées qui l’utilisent ne pourront plus lire vos données.')) return;
  try { await api('/api/ai/delete-token', { id }); await loadConfig(); } catch (error) { $('#aiSetupError').textContent = error.message; }
});
$('#aiAllAspects').addEventListener('change', event => {
  state.aspects = new Set(event.target.checked ? state.config.aspects.map(item => item.id) : []); saveAspects();
});
$('#aiGenerate').addEventListener('click', async () => {
  $('#aiSetupError').textContent = '';
  try {
    const { prompt } = await api('/api/ai/prompt', { tokenId: Number($('#aiToken').value) || null, aspects: [...state.aspects],
      day: Number($('#aiDay').value), time: $('#aiTime').value || '08:00', lang: document.documentElement.lang });
    $('#aiPromptText').value = prompt; $('#aiPromptDialog').showModal();
  } catch (error) { $('#aiSetupError').textContent = error.message; }
});
$('#aiDay').value = getView('ai.day', 1);
$('#aiTime').value = getView('ai.time', '08:00');
$('#aiDay').addEventListener('change', () => setView('ai.day', Number($('#aiDay').value)));
$('#aiTime').addEventListener('change', () => setView('ai.time', $('#aiTime').value));
$('#aiPromptClose').addEventListener('click', () => $('#aiPromptDialog').close());
$('#aiPromptCopy').addEventListener('click', async () => {
  const area = $('#aiPromptText'); area.select();
  try { await navigator.clipboard.writeText(area.value); } catch { document.execCommand('copy'); }
  $('#aiPromptCopy').textContent = 'Copié ✓'; setTimeout(() => { $('#aiPromptCopy').textContent = 'Copier le prompt'; }, 1800);
});
$('#refreshButton').addEventListener('click', () => Promise.all([loadConfig(), loadReports()]).catch(error => message(error.message, true)));
mountTabs($('#viewTabs'), { initial: 'reports', onChange: tab => { if (tab === 'reports' && state.config) loadReports().catch(error => message(error.message, true)); } });

api('/api/auth/me').then(async ({ user }) => {
  $('#accountButton').textContent = user.name.split(/\s+/).map(part => part[0]).join('').slice(0, 2).toUpperCase();
  await loadConfig(); await loadReports();
}).catch(error => message(error.message, true));
