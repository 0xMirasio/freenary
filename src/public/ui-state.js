/* Per-user view state: chart ranges, tabs and selections are restored when the user comes back to a page.
   Saved on the server (and in the profile backup); a local copy paints the first frame of the page.
   Every module must import this exact URL so they share one state. */
const LOCAL = 'freenary.view';
let values = {};
try { values = JSON.parse(localStorage.getItem(LOCAL) || '{}') || {}; } catch { values = {}; }
try {
  const response = await fetch('/api/view-state', { cache: 'no-store' });
  if (response.ok) values = { ...values, ...((await response.json()).state || {}) };
} catch { /* offline or signed out: the local copy is used */ }
const keepLocal = () => { try { localStorage.setItem(LOCAL, JSON.stringify(values)); } catch { /* storage unavailable */ } };
keepLocal();

let pending = {}, timer = 0;
function flush() {
  clearTimeout(timer);
  if (!Object.keys(pending).length) return;
  const state = pending; pending = {};
  if (!browser) return;
  fetch('/api/view-state', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ state }), keepalive: true }).catch(() => {});
}
const browser = typeof document !== 'undefined';
if (browser) {
  addEventListener('pagehide', flush);
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'hidden') flush(); });
}

/** The saved value of key, or fallback; when allowed is given, the value must be one of its entries. */
export function getView(key, fallback, allowed) {
  const value = values[key];
  if (value === undefined || value === null) return fallback;
  if (allowed && !(Array.isArray(allowed) ? allowed.includes(value) : Object.prototype.hasOwnProperty.call(allowed, value))) return fallback;
  return value;
}

export function setView(key, value) {
  if (JSON.stringify(values[key]) === JSON.stringify(value)) return;
  if (value === undefined || value === null) delete values[key]; else values[key] = value;
  keepLocal();
  pending[key] = value ?? null;
  clearTimeout(timer);
  timer = setTimeout(flush, 700);
}

/** Page id used to prefix keys: real, virtual, comparison, news, trading. */
export const page = !browser ? 'page' : document.body.dataset.page || (location.pathname.includes('trading') || location.pathname === '/' ? 'trading' : 'page');
