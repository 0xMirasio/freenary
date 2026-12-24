import { lang, t } from './i18n.js?v=20261220-v136';

const THEMES = [
  { id: 'sauge', name: 'Sauge', colors: ['#e6ece3', '#f4f7f2', '#2b4036'] },
  { id: 'sable', name: 'Sable', colors: ['#ece6da', '#f7f2e8', '#3b3a2c'] },
  { id: 'brume', name: 'Brume', colors: ['#e2e7ee', '#f2f5f9', '#2d3d55'] },
  { id: 'aube', name: 'Aube', colors: ['#efe4e0', '#f9f1ee', '#47302f'] },
  { id: 'nuit', name: 'Nuit', colors: ['#121518', '#1b1f23', '#2f7a58'] },
  { id: 'minuit', name: 'Minuit', colors: ['#0d1322', '#151c30', '#3563b5'] },
  { id: 'charbon', name: 'Charbon', colors: ['#181614', '#221f1c', '#a0672f'] },
  { id: 'crepuscule', name: 'Crépuscule', colors: ['#17122a', '#201a38', '#7048b8'] }
];
const THEME_NAMES_EN = { Sauge: 'Sage', Sable: 'Sand', Brume: 'Mist', Aube: 'Dawn', Nuit: 'Night', Minuit: 'Midnight', Charbon: 'Charcoal', Crépuscule: 'Dusk' };
const ICONS = {
  palette: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 3a9 9 0 1 0 0 18c1.4 0 2-.9 2-1.8 0-1.4-1.2-1.5-1.2-2.7 0-.9.7-1.5 1.7-1.5H17a4 4 0 0 0 4-4c0-4.4-4-8-9-8z"/><circle cx="7.5" cy="11" r="1"/><circle cx="10" cy="7" r="1"/><circle cx="15" cy="7.5" r="1"/></svg>',
  globe: '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="9"/><path d="M3 12h18M12 3c2.6 2.7 3.9 5.7 3.9 9s-1.3 6.3-3.9 9c-2.6-2.7-3.9-5.7-3.9-9S9.400 5.700 12 3z"/></svg>'
};

const VERSION = '1.7.8';
const $ = (selector, root = document) => root.querySelector(selector);
function el(tag, props = {}, ...children) {
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(props)) {
    if (key === 'class') node.className = value;
    else if (key === 'html') node.innerHTML = value;
    else if (key.startsWith('on')) node.addEventListener(key.slice(2), value);
    else node.setAttribute(key, value);
  }
  node.append(...children);
  return node;
}

async function api(path, body) {
  const response = await fetch(path, body === undefined ? {} : { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  let result = {};
  try { result = await response.json(); } catch { /* empty body */ }
  if (!response.ok) { const error = new Error(result.error || 'Opération impossible'); error.status = response.status; throw error; }
  return result;
}

let currentTheme = document.documentElement.getAttribute('data-theme') || 'sauge';
let currentUser = null;
const popovers = [];
function closePopovers(except) {
  for (const { popover, button } of popovers) if (popover !== except) { popover.hidden = true; button.setAttribute('aria-expanded', 'false'); }
}
function attachPopover(button, popover) {
  popover.hidden = true;
  popovers.push({ popover, button });
  button.setAttribute('aria-expanded', 'false');
  button.addEventListener('click', event => {
    event.stopPropagation();
    const open = popover.hidden;
    closePopovers(open ? popover : null);
    popover.hidden = !open;
    button.setAttribute('aria-expanded', String(open));
  });
  popover.addEventListener('click', event => event.stopPropagation());
}
document.addEventListener('click', () => closePopovers());
document.addEventListener('keydown', event => { if (event.key === 'Escape') closePopovers(); });

async function saveSettings(patch) {
  try {
    for (const [key, value] of Object.entries(patch)) localStorage.setItem('freenary.' + key, value);
  } catch { /* storage unavailable */ }
  if (patch.theme) {
    currentTheme = patch.theme;
    document.documentElement.setAttribute('data-theme', patch.theme);
    document.querySelectorAll('.theme-option').forEach(option => option.setAttribute('aria-pressed', String(option.dataset.theme === patch.theme)));
  }
  try { await api('/api/account/settings', patch); } catch { /* not signed in */ }
  if (patch.lang || !window.__themeLive) location.reload();
  else window.dispatchEvent(new CustomEvent('themechange', { detail: patch.theme }));
}

function themeMenu() {
  const grid = el('div', { class: 'theme-grid' });
  for (const theme of THEMES) {
    const name = lang === 'en' ? THEME_NAMES_EN[theme.name] || theme.name : theme.name;
    grid.append(el('button', { type: 'button', class: 'theme-option', 'data-theme': theme.id, 'aria-pressed': String(theme.id === currentTheme),
      onclick: () => saveSettings({ theme: theme.id }) },
      el('span', { class: 'theme-swatch' }, ...theme.colors.map(color => el('i', { style: `background:${color}` }))), name));
  }
  const button = el('button', { type: 'button', class: 'shell-button', id: 'themeButton', title: 'Couleurs', 'aria-label': 'Couleurs', html: ICONS.palette });
  const popover = el('div', { class: 'shell-popover theme-popover' }, el('h3', {}, 'Couleurs'), grid);
  attachPopover(button, popover);
  return [button, popover];
}

function languageMenu() {
  const button = el('button', { type: 'button', class: 'shell-button', id: 'langButton', title: 'Langue', 'aria-label': 'Langue', html: ICONS.globe });
  const popover = el('div', { class: 'shell-popover lang-popover' }, el('h3', {}, 'Langue'),
    ...[['fr', 'Français'], ['en', 'English']].map(([code, label]) =>
      el('button', { type: 'button', class: 'lang-option', 'aria-pressed': String(code === lang), onclick: () => code === lang ? closePopovers() : saveSettings({ lang: code }) }, label)));
  attachPopover(button, popover);
  return [button, popover];
}

/* ---------- data: CSV of the real portfolio and whole-profile backup ---------- */
function notify(text, error = false) {
  let node = $('.shell-toast');
  if (!node) { node = el('div', { class: 'shell-toast', role: 'status' }); document.body.append(node); }
  node.textContent = text; node.classList.toggle('error', error); node.classList.add('show');
  clearTimeout(node.timer); node.timer = setTimeout(() => node.classList.remove('show'), error ? 6000 : 3500);
}

const csvInput = el('input', { type: 'file', accept: '.csv,text/csv', hidden: '' });
csvInput.addEventListener('change', async () => {
  const file = csvInput.files[0];
  csvInput.value = '';
  if (!file) return;
  notify('Analyse du CSV…');
  window.freenarySync?.start();
  try {
    const response = await fetch('/api/import', { method: 'POST', headers: { 'Content-Type': 'text/csv; charset=utf-8', 'X-Filename': file.name }, body: await file.text() });
    if (response.status === 401) return location.replace('/auth.html');
    const data = await response.json();
    if (!response.ok) {
      const error = new Error(data.error || 'Import impossible'); error.details = data.details; error.file = file.name; throw error;
    }
    // The real-portfolio page shows the detailed import result; elsewhere a short notice is enough.
    const event = new CustomEvent('freenary:csv-imported', { detail: { ...data, file: file.name }, cancelable: true });
    if (window.dispatchEvent(event)) notify(`${data.imported} lignes importées dans le portefeuille réel.`);
  } catch (error) {
    const event = new CustomEvent('freenary:csv-import-failed', { detail: error, cancelable: true });
    if (window.dispatchEvent(event)) notify(error.details ? `${error.message} : ${error.details.slice(0, 3).join(' · ')}` : error.message, true);
  } finally { window.freenarySync?.end(); }
});

/* ---------- profile ---------- */
function field(label, name, type = 'text', extra = {}) {
  return el('label', {}, label, el('input', { name, type, ...extra }));
}
function section(title, ...children) { return el('section', { class: 'profile-section' }, el('h3', {}, title), ...children); }

function profileDialog() {
  const message = () => el('p', { class: 'profile-msg', role: 'status' });
  const show = (node, text, error = false) => { node.textContent = text; node.classList.toggle('error', error); };
  const user = currentUser;

  const profileMessage = message();
  const profileForm = el('form', { autocomplete: 'on' },
    el('div', { class: 'profile-row' }, field('Prénom', 'firstName', 'text', { value: user.firstName, maxlength: 60, autocomplete: 'given-name' }), field('Nom', 'lastName', 'text', { value: user.lastName, maxlength: 60, autocomplete: 'family-name' })),
    field('Adresse e-mail', 'email', 'text', { value: user.email, required: '', autocomplete: 'email' }), profileMessage,
    el('button', { type: 'submit', class: 'primary-button' }, 'Enregistrer le profil'));
  profileForm.addEventListener('submit', async event => {
    event.preventDefault(); show(profileMessage, '');
    const data = Object.fromEntries(new FormData(profileForm));
    try {
      currentUser = { ...currentUser, ...(await api('/api/account/profile', data)).user };
      show(profileMessage, 'Profil enregistré.'); renderAccount();
    } catch (error) { show(profileMessage, error.message, true); }
  });

  const passwordMessage = message();
  const passwordForm = el('form', {},
    field('Mot de passe actuel', 'current', 'password', { autocomplete: 'current-password', required: '' }),
    field('Nouveau mot de passe (8 caractères minimum)', 'password', 'password', { autocomplete: 'new-password', required: '', minlength: 8 }),
    field('Confirmer le nouveau mot de passe', 'confirm', 'password', { autocomplete: 'new-password', required: '' }), passwordMessage,
    el('button', { type: 'submit', class: 'primary-button' }, 'Changer le mot de passe'));
  passwordForm.addEventListener('submit', async event => {
    event.preventDefault(); show(passwordMessage, '');
    const data = Object.fromEntries(new FormData(passwordForm));
    if (data.password !== data.confirm) return show(passwordMessage, 'Les deux mots de passe ne correspondent pas.', true);
    try {
      await api('/api/account/password', { current: data.current, password: data.password });
      passwordForm.reset(); show(passwordMessage, 'Mot de passe modifié. Les autres sessions ont été déconnectées.');
    } catch (error) { show(passwordMessage, error.message, true); }
  });

  const backupMessage = message();
  const backupFile = el('input', { type: 'file', name: 'backup', accept: '.json,application/json', required: '' });
  const backupForm = el('form', {},
    el('p', { class: 'muted' }, 'Téléchargez une sauvegarde complète de votre profil (portefeuille réel, portefeuilles virtuels, historiques des graphiques, journaux, listes TradingView, actualités et réglages), puis réimportez-la ici ou sur un autre compte Freenary.'),
    el('a', { class: 'soft-button backup-download', href: '/api/account/export', download: '' }, '⇩ Exporter la base'),
    el('label', {}, 'Fichier de sauvegarde (.json)', backupFile),
    field('Confirmez avec votre mot de passe', 'password', 'password', { autocomplete: 'current-password', required: '' }), backupMessage,
    el('button', { type: 'submit', class: 'primary-button' }, 'Importer la sauvegarde'));
  backupForm.addEventListener('submit', async event => {
    event.preventDefault(); show(backupMessage, '');
    const file = backupFile.files[0];
    if (!file) return show(backupMessage, 'Choisissez un fichier de sauvegarde.', true);
    let backup;
    try { backup = JSON.parse(await file.text()); } catch { return show(backupMessage, 'Ce fichier n’est pas une sauvegarde Freenary.', true); }
    if (!confirm('Importer cette sauvegarde ? Toutes les données actuelles du compte (portefeuilles, historiques, listes, actualités) seront remplacées par celles du fichier.')) return;
    const button = $('button[type="submit"]', backupForm); button.disabled = true;
    show(backupMessage, 'Import en cours…');
    try {
      const result = await api('/api/account/import', { backup, password: backupForm.elements.password.value, confirmed: true });
      show(backupMessage, `Sauvegarde importée : ${result.books} portefeuille(s) virtuel(s), ${result.rows} lignes. Rechargement…`);
      setTimeout(() => location.reload(), 1200);
    } catch (error) { show(backupMessage, error.message, true); button.disabled = false; }
  });

  const dangerMessage = message();
  const confirmation = field('Confirmez avec votre mot de passe', 'password', 'password', { autocomplete: 'current-password', placeholder: 'Votre mot de passe actuel' });
  const danger = (label, warning, path, done) => el('button', { type: 'button', class: 'danger-button', onclick: async () => {
    show(dangerMessage, '');
    const password = $('input', confirmation).value;
    if (!password) return show(dangerMessage, 'Saisissez votre mot de passe actuel pour confirmer.', true);
    if (!confirm(warning)) return;
    try { await api(path, { password }); done(); } catch (error) { show(dangerMessage, error.message, true); }
  } }, label);
  const dangerZone = section('Zone sensible',
    el('p', { class: 'muted' }, 'Supprime toutes les données du compte (portefeuilles, historique, listes de suivi, actualités, tokens) mais conserve votre identité et vos réglages.'),
    confirmation,
    el('div', { class: 'profile-actions' },
      danger('Réinitialiser le compte', 'Réinitialiser toutes les données de ce compte ? Cette action est irréversible.', '/api/account/reset', () => { location.href = '/'; }),
      danger('Supprimer le compte', 'Supprimer définitivement ce compte et toutes ses données ? Cette action est irréversible.', '/api/account/delete', () => { location.replace('/auth.html'); })),
    el('p', { class: 'muted' }, 'Supprime définitivement votre compte et toutes ses données. Cette action est irréversible.'), dangerMessage);
  dangerZone.classList.add('profile-danger');

  const dialog = el('dialog', { class: 'profile-dialog', 'aria-labelledby': 'profileTitle' },
    el('div', { class: 'profile-shell' },
      el('header', {}, el('h2', { id: 'profileTitle' }, 'Modifier le profil'), el('button', { type: 'button', class: 'dialog-close', 'aria-label': 'Fermer', onclick: () => dialog.close() }, '×')),
      section('Profil', profileForm), section('Mot de passe', passwordForm), section('Sauvegarde du profil', backupForm), dangerZone));
  dialog.addEventListener('click', event => { if (event.target === dialog) dialog.close(); });
  dialog.addEventListener('close', () => dialog.remove());
  document.body.append(dialog);
  dialog.showModal();
}

/* ---------- interface size ---------- */
const HUD_SIZES = [['small', 'Petit'], ['medium', 'Moyen'], ['large', 'Grand']];
function hudControl() {
  const index = () => Math.max(0, HUD_SIZES.findIndex(([size]) => size === window.hudSize()));
  const slider = el('input', { type: 'range', min: 0, max: HUD_SIZES.length - 1, step: 1, 'aria-label': 'Taille de l’interface' });
  slider.value = index();
  const labels = HUD_SIZES.map(([size, label]) => el('button', { type: 'button', onclick: () => choose(size) }, label));
  const paint = () => labels.forEach((label, i) => label.setAttribute('aria-pressed', String(i === index())));
  function choose(size) {
    window.applyHud(size);
    slider.value = index(); paint();
    window.dispatchEvent(new Event('resize'));
  }
  // Applied on release: rescaling while dragging would move the slider under the pointer.
  slider.addEventListener('change', () => choose(HUD_SIZES[Number(slider.value)][0]));
  paint();
  return el('div', { class: 'hud-control' }, el('span', {}, 'Taille de l’interface'), slider, el('div', { class: 'hud-labels' }, ...labels));
}

/* ---------- account popover ---------- */
let avatar, accountPopover;
function initials(user) {
  const source = [user.firstName, user.lastName].filter(Boolean).join(' ') || user.name || user.email || '?';
  return source.split(/\s+/).map(part => part[0]).join('').slice(0, 2).toUpperCase();
}
function renderAccount() {
  if (!avatar || !currentUser) return;
  avatar.textContent = initials(currentUser);
  accountPopover.replaceChildren(
    el('div', { class: 'account-name' }, currentUser.name || currentUser.email), el('div', { class: 'account-email' }, currentUser.email),
    el('button', { type: 'button', class: 'menu-item', onclick: () => { closePopovers(); profileDialog(); } }, 'Modifier le profil'),
    el('hr'),
    el('button', { type: 'button', class: 'menu-item', onclick: () => { closePopovers(); csvInput.click(); } }, '⇧ Importer CSV'),
    el('a', { class: 'menu-item', href: '/api/portfolio/export', download: 'assets.csv', onclick: () => closePopovers() }, '⇩ Exporter CSV'),
    el('a', { class: 'menu-item', href: '/api/account/export', download: '', onclick: () => closePopovers() }, '⇩ Exporter la base'),
    el('hr'),
    el('button', { type: 'button', class: 'menu-item', onclick: async () => { try { await api('/api/auth/logout', {}); } finally { location.replace('/auth.html'); } } }, 'Se déconnecter'),
    el('hr'), hudControl(),
    // The chart library's licence asks for this notice and link somewhere users can reach.
    el('a', { class: 'menu-credit', href: 'https://www.tradingview.com/', target: '_blank', rel: 'noopener' }, 'Lightweight Charts™ © TradingView, Inc.'));
}

/* ---------- sync indicator: a small arrow that spins while the server refreshes data ---------- */
const SYNC_ICON = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M20 12a8 8 0 1 1-2.6-5.9"/><path d="M20 4v4.6h-4.6"/></svg>';
let syncCount = 0, syncNode = null, syncShownAt = 0, syncTimer = 0, syncDelay = 0;
const SYNC_MIN_MS = 800;   // once shown, keep the arrow long enough to be noticed
const SYNC_DELAY_MS = 400; // cached answers come back in a few ms: no indicator for them
let syncLoader = null;
function syncPaint(active) {
  if (syncLoader) { syncLoader.hidden = !active; syncLoader.parentElement.classList.toggle('is-loading', active); }
  document.querySelector('#refreshButton')?.classList.toggle('is-syncing', active);
}
window.freenarySync = {
  start() {
    syncCount++; clearTimeout(syncTimer);
    if (syncCount === 1 && !syncShownAt) syncDelay = setTimeout(() => { if (syncCount) { syncShownAt = Date.now(); syncPaint(true); } }, SYNC_DELAY_MS);
  },
  end() {
    syncCount = Math.max(0, syncCount - 1);
    if (syncCount) return;
    clearTimeout(syncDelay); clearTimeout(syncTimer);
    if (!syncShownAt) return;
    syncTimer = setTimeout(() => { if (!syncCount) { syncPaint(false); syncShownAt = 0; } }, Math.max(0, SYNC_MIN_MS - (Date.now() - syncShownAt)));
  },
  async track(promise) { this.start(); try { return await promise; } finally { this.end(); } }
};

function mount() {
  const brandText = $('.topbar .brand span:last-child');
  if (brandText) brandText.append(el('small', { class: 'brand-version', title: 'Version ' + VERSION }, 'v' + VERSION));
  const actions = $('.header-actions');
  const [themeButton, themePopover] = themeMenu();
  const [langButton, langPopover] = languageMenu();
  if (!actions) {
    // Sign-in page: floating tools only.
    const bar = el('div', { class: 'header-actions auth-tools', style: 'position:fixed;top:14px;right:14px;z-index:70;display:flex;gap:8px' }, themeButton, themePopover, langButton, langPopover);
    document.body.append(bar);
    return;
  }
  const main = $('main');
  if (main) {
    syncLoader = el('div', { class: 'main-loader', role: 'status', 'aria-live': 'polite', hidden: '', html: SYNC_ICON }, el('span', {}, 'Synchronisation des données…'));
    main.prepend(syncLoader);
    syncLoader.hidden = !syncShownAt;
    syncLoader.parentElement.classList.toggle('is-loading', !!syncShownAt);
  }
  avatar = $('.avatar', actions);
  if (avatar) {
    avatar.title = 'Mon compte'; avatar.setAttribute('aria-label', 'Mon compte');
    accountPopover = el('div', { class: 'shell-popover account-card' });
    attachPopover(avatar, accountPopover);
    actions.insertBefore(themeButton, avatar); actions.insertBefore(themePopover, avatar);
    actions.insertBefore(langButton, avatar); actions.insertBefore(langPopover, avatar);
    actions.append(accountPopover, csvInput);
  } else actions.append(themeButton, themePopover, langButton, langPopover);
}

mount();
if (!document.body.classList.contains('auth-page') && !$('.auth-tools')) {
  api('/api/auth/me').then(({ user }) => {
    currentUser = user; renderAccount();
    let stored = {};
    try { stored = { theme: localStorage.getItem('freenary.theme'), lang: localStorage.getItem('freenary.lang') }; } catch { /* ignore */ }
    if (user.settings && (user.settings.theme !== stored.theme || user.settings.lang !== stored.lang)) {
      try { localStorage.setItem('freenary.theme', user.settings.theme); localStorage.setItem('freenary.lang', user.settings.lang); } catch { /* ignore */ }
      if (user.settings.theme !== currentTheme || user.settings.lang !== lang) location.reload();
    }
  }).catch(() => {});
}
