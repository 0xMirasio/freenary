/* Phone version: icons of the bottom bar and card labels for tables. Does nothing on a computer. */
const phone = matchMedia('(pointer: coarse) and (max-width: 600px), (pointer: coarse) and (max-height: 500px)');
const ICONS = {
  '/': '<path d="M5 4v16M5 7h0M12 8v12M19 3v17"/><path d="M3 8h4v7H3zM10 11h4v6h-4zM17 6h4v8h-4z"/>',
  '/index.html': '<path d="M4 7h15a1 1 0 0 1 1 1v11H5a1 1 0 0 1-1-1zM4 7l12-3v3M16 13h1"/>',
  '/virtuel.html': '<path d="M9 3h6M10 3v6l-5 9a2 2 0 0 0 2 3h10a2 2 0 0 0 2-3l-5-9V3M8 15h8"/>',
  '/comparaison.html': '<path d="M4 8h14l-4-4M20 16H6l4 4"/>',
  '/news.html': '<path d="M4 5h13v14H6a2 2 0 0 1-2-2zM17 9h3v8a2 2 0 0 1-3 2M7 9h7M7 12h7M7 15h4"/>'
};

function addIcons() {
  for (const link of document.querySelectorAll('.topbar nav a')) {
    const icon = ICONS[link.getAttribute('href')];
    if (icon && !link.querySelector('svg')) link.insertAdjacentHTML('afterbegin', `<svg viewBox="0 0 24 24" aria-hidden="true">${icon}</svg>`);
  }
}

const clean = text => text.replace(/[↕↑↓]/g, '').trim();
function labelTable(table) {
  const headers = [...table.querySelectorAll('thead th')];
  if (!headers.length || table.closest('#marketCanvas') || table.classList.contains('watch-table')) return;
  table.classList.add('m-cards');
  for (const header of headers) header.classList.toggle('m-sort', !!header.querySelector('button') || header.hasAttribute('aria-sort'));
  const titles = headers.map(header => clean(header.textContent));
  for (const row of table.tBodies[0]?.rows || []) {
    [...row.cells].forEach((cell, index) => {
      if (cell.colSpan > 1) return;
      cell.classList.toggle('m-title', !!cell.querySelector('.asset-cell, .journal-asset'));
      cell.classList.toggle('m-actions', !!cell.querySelector('button:not([data-account])') && !cell.querySelector('.asset-cell, .journal-asset'));
      if (titles[index] && cell.dataset.label !== titles[index]) cell.dataset.label = titles[index];
    });
  }
}

// Home-screen app: keep the status bar in the colour of the chosen theme, and keep links inside the app
// (iOS opens a plain link in a browser view with its address bar when the icon was added without a manifest).
function appMode() {
  const paper = getComputedStyle(document.documentElement).getPropertyValue('--paper').trim();
  if (paper) for (const meta of document.querySelectorAll('meta[name="theme-color"]')) meta.content = paper;
  if (!navigator.standalone && !matchMedia('(display-mode: standalone)').matches) return;
  document.addEventListener('click', event => {
    const link = event.target.closest?.('a[href]');
    if (!link || event.defaultPrevented || link.target || link.hasAttribute('download') || link.origin !== location.origin || link.pathname.startsWith('/api/')) return;
    event.preventDefault();
    if (link.href !== location.href) location.assign(link.href);
  });
}

/* TradingView on a phone: the list is the page, the chart is a sheet opened by a row and closed by pulling it down. */
function chartSheet() {
  const chart = document.querySelector('.market-chart'), list = document.querySelector('#marketWatch');
  if (!chart || !list || chart.querySelector('.sheet-grip')) return;
  const grip = document.createElement('div'); grip.className = 'sheet-grip';
  const close = document.createElement('button'); close.type = 'button'; close.className = 'sheet-close'; close.textContent = '×'; close.setAttribute('aria-label', 'Fermer');
  chart.prepend(grip); chart.append(close);
  const open = () => { chart.style.removeProperty('--drag'); document.body.classList.add('sheet-open'); };
  const shut = () => { document.body.classList.remove('sheet-open'); chart.style.removeProperty('--drag'); };
  list.addEventListener('click', event => {
    if (event.target.closest('.watch-remove')) return;
    if (event.target.closest('tr[data-node^="tracker:"]')) open();
  });
  close.addEventListener('click', shut);
  // Everything fits in the sheet: no touch on it may scroll the page underneath.
  chart.addEventListener('touchmove', event => { if (event.cancelable) event.preventDefault(); }, { passive: false });
  // The sheet follows the finger; a long or quick pull closes it, a short one springs back.
  let pull = null;
  const header = chart.querySelector('.market-header');
  for (const area of [grip, header]) area.addEventListener('pointerdown', event => {
    pull = { id: event.pointerId, y: event.clientY, at: event.timeStamp, distance: 0 };
    area.setPointerCapture?.(event.pointerId);
    chart.classList.add('dragging');
  });
  chart.addEventListener('pointermove', event => {
    if (event.pointerId !== pull?.id) return;
    pull.distance = Math.max(0, event.clientY - pull.y);
    chart.style.setProperty('--drag', pull.distance + 'px');
  });
  const release = event => {
    if (event.pointerId !== pull?.id) return;
    const { distance, at } = pull;
    pull = null;
    chart.classList.remove('dragging');
    if (distance > 120 || (distance > 40 && distance / Math.max(1, event.timeStamp - at) > .5)) shut();
    else chart.style.removeProperty('--drag');
  };
  chart.addEventListener('pointerup', release);
  chart.addEventListener('pointercancel', release);
}

function start() {
  addIcons();
  appMode();
  chartSheet();
  let queued = false;
  const paint = () => { queued = false; document.querySelectorAll('table').forEach(labelTable); };
  const queue = () => { if (!queued) { queued = true; requestAnimationFrame(paint); } };
  new MutationObserver(queue).observe(document.querySelector('main') || document.body, { childList: true, subtree: true, characterData: true });
  paint();
}

if (phone.matches) start();
else phone.addEventListener('change', () => phone.matches && start(), { once: true });
