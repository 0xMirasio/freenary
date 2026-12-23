import { t, lang } from './i18n.js?v=20261220-v136';
import { getView, setView } from '/ui-state.js?v=20261220-v150';

const COLORS = { real: '#2f6fe4', virtual: '#e0861a' };
const RADIUS = 8;
const LETTERS = lang === 'en' ? { buy: 'B', sell: 'S' } : { buy: 'A', sell: 'V' };
const KINDS = {
  'real:buy': 'Achat réel', 'real:sell': 'Vente réelle', 'virtual:buy': 'Achat virtuel', 'virtual:sell': 'Vente virtuelle'
};

/** Draws the user's real / virtual buys and sells on the candles, and their average cost (PRU) as a full-width line. */
export function mountTrades({ chart, series, host, button, pruButton, pruSelect, api, getCandles, getCurrency, formatTime, formatMoney, blocked }) {
  // Saved view state of the user (former localStorage values are migrated once).
  const legacy = key => { try { return localStorage.getItem(key); } catch { return null; } };
  let visible = getView('trading.trades', legacy('freenary.trades') !== '0', [true, false]);
  let pruVisible = getView('trading.pru', legacy('freenary.pru') !== '0', [true, false]);
  let pruSource = getView('trading.pruSource', ['real', 'virtual', 'both'].includes(legacy('freenary.pruSource')) ? legacy('freenary.pruSource') : 'both', ['real', 'virtual', 'both']);
  const remember = (key, value) => setView({ 'freenary.trades': 'trading.trades', 'freenary.pru': 'trading.pru', 'freenary.pruSource': 'trading.pruSource' }[key], value === '1' ? true : value === '0' ? false : value);
  let identifier = '';
  let transactions = [];
  let costs = [];
  let hits = [];
  let lines = [];
  let requestUpdate = () => {};
  let loadToken = 0;
  let press = null;

  const plot = host.parentElement;
  const popup = document.createElement('div');
  popup.className = 'trade-popup';
  popup.hidden = true;
  plot.append(popup);

  function barIndex(time) {
    const candles = getCandles();
    if (!candles.length || time < candles[0].time) return -1;
    let low = 0, high = candles.length - 1;
    while (low < high) {
      const middle = (low + high + 1) >> 1;
      if (candles[middle].time <= time) low = middle; else high = middle - 1;
    }
    const next = candles[low + 1]?.time;
    // Newer than the last candle (cached prices lag behind, or bought after the close): put it on that candle.
    if (next === undefined && time - candles[low].time < 4 * 86400) return low;
    const span = next ? next - candles[low].time : candles.length > 1 ? candles[low].time - candles[low - 1 >= 0 ? low - 1 : 0].time || 86400 : 86400;
    return time - candles[low].time < Math.max(span, 1) * (next ? 1 : 1.5) ? low : -1;
  }

  function markers() {
    const candles = getCandles();
    const currency = getCurrency();
    const stacks = new Map();
    const result = [];
    for (const trade of transactions) {
      const index = barIndex(trade.time);
      if (index < 0) continue;
      const bar = candles[index];
      const key = `${index}`;
      const slot = stacks.get(key) || 0;
      stacks.set(key, slot + 1);
      const price = trade.currency === currency && Number.isFinite(trade.price) ? trade.price : bar.close;
      result.push({ trade, bar, slot, price: Math.min(bar.high, Math.max(bar.low, price)) });
    }
    return result;
  }

  const renderer = {
    draw(target) {
      hits = [];
      if (!visible || !transactions.length) return;
      const placed = markers();
      target.useMediaCoordinateSpace(({ context: ctx }) => {
        ctx.save();
        ctx.font = 'bold 10px system-ui, sans-serif';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        for (const { trade, bar, slot, price } of placed) {
          const x = chart.timeScale().timeToCoordinate(bar.time);
          const baseY = series.priceToCoordinate(price);
          if (x == null || baseY == null) continue;
          const cx = x + slot * (RADIUS * 2 + 2), cy = baseY;
          const color = COLORS[trade.source] || '#777';
          ctx.beginPath();
          ctx.arc(cx, cy, RADIUS + 2, 0, Math.PI * 2);
          ctx.fillStyle = 'rgba(255,255,255,.92)';
          ctx.fill();
          ctx.beginPath();
          ctx.arc(cx, cy, RADIUS, 0, Math.PI * 2);
          if (trade.side === 'buy') { ctx.fillStyle = color; ctx.fill(); ctx.fillStyle = '#fff'; }
          else { ctx.fillStyle = '#fff'; ctx.fill(); ctx.lineWidth = 2.5; ctx.strokeStyle = color; ctx.stroke(); ctx.fillStyle = color; }
          ctx.fillText(LETTERS[trade.side], cx, cy + 0.5);
          hits.push({ cx, cy, trade });
        }
        ctx.restore();
      });
    }
  };
  const view = { zOrder: () => 'top', renderer: () => renderer };
  series.attachPrimitive({ attached: params => { requestUpdate = params.requestUpdate; }, paneViews: () => [view] });

  function applyLines() {
    for (const line of lines) series.removePriceLine(line);
    lines = [];
    if (!pruVisible) return;
    const currency = getCurrency();
    for (const cost of costs) {
      if (pruSource !== 'both' && cost.source !== pruSource) continue;
      if (!Number.isFinite(cost.price) || (currency && cost.currency !== currency)) continue;
      lines.push(series.createPriceLine({
        price: cost.price, color: COLORS[cost.source] + 'b0', lineWidth: 2, lineStyle: 2,
        axisLabelVisible: true, title: t(cost.source === 'real' ? 'PRU réel' : 'PRU virtuel')
      }));
    }
  }

  function refresh() {
    applyLines();
    requestUpdate();
  }

  function hidePopup() { popup.hidden = true; }
  function showPopup(hit) {
    const { trade } = hit;
    const currency = getCurrency();
    const rows = [
      ['Date', formatTime(trade.time)],
      ['Prix', formatMoney(trade.price, trade.currency) + (trade.currency !== 'EUR' && Number.isFinite(trade.priceEur) ? ` ≈ ${formatMoney(trade.priceEur, 'EUR')}` : '')],
      ['Quantité', String(Math.round(trade.shares * 1e6) / 1e6)],
      ['Montant', formatMoney(trade.price * trade.shares, trade.currency)]
    ];
    if (trade.portfolio) rows.push(['Portefeuille', trade.portfolio]);
    if (trade.group) rows.push(['Enveloppe', trade.group]);
    popup.replaceChildren();
    const title = document.createElement('strong');
    title.textContent = t(KINDS[`${trade.source}:${trade.side}`]);
    title.style.color = COLORS[trade.source];
    popup.append(title);
    for (const [label, value] of rows) {
      const row = document.createElement('div');
      const name = document.createElement('span'); name.textContent = t(label);
      const content = document.createElement('b'); content.textContent = value;
      row.append(name, content); popup.append(row);
    }
    popup.hidden = false;
    const width = popup.offsetWidth, height = popup.offsetHeight;
    const offset = host.offsetLeft + chart.priceScale('left').width();
    popup.style.left = Math.max(4, Math.min(plot.clientWidth - width - 4, offset + hit.cx + 14)) + 'px';
    popup.style.top = Math.max(4, Math.min(plot.clientHeight - height - 4, host.offsetTop + hit.cy - height / 2)) + 'px';
    void currency;
  }

  host.addEventListener('pointerdown', event => { press = { x: event.clientX, y: event.clientY }; });
  host.addEventListener('pointerup', event => {
    const start = press; press = null;
    if (!start || Math.hypot(event.clientX - start.x, event.clientY - start.y) > 5 || !visible || blocked()) return;
    const box = host.getBoundingClientRect();
    const x = event.clientX - box.left - chart.priceScale('left').width(), y = event.clientY - box.top;
    const hit = [...hits].reverse().find(item => Math.hypot(item.cx - x, item.cy - y) <= RADIUS + 3);
    if (hit) showPopup(hit); else hidePopup();
  });
  host.addEventListener('pointermove', event => {
    if (!visible || !hits.length) return;
    const box = host.getBoundingClientRect();
    const x = event.clientX - box.left - chart.priceScale('left').width(), y = event.clientY - box.top;
    host.classList.toggle('market-trade-hover', !blocked() && hits.some(item => Math.hypot(item.cx - x, item.cy - y) <= RADIUS + 3));
  });
  document.addEventListener('keydown', event => { if (event.key === 'Escape') hidePopup(); });
  chart.timeScale().subscribeVisibleLogicalRangeChange(hidePopup);

  button.setAttribute('aria-pressed', String(visible));
  button.addEventListener('click', () => {
    visible = !visible;
    remember('freenary.trades', visible ? '1' : '0');
    button.setAttribute('aria-pressed', String(visible));
    hidePopup(); refresh();
  });
  const syncPru = () => {
    pruButton.setAttribute('aria-pressed', String(pruVisible));
    pruSelect.value = pruSource;
    pruSelect.closest('label').hidden = !pruVisible;
  };
  syncPru();
  pruButton.addEventListener('click', () => {
    pruVisible = !pruVisible;
    remember('freenary.pru', pruVisible ? '1' : '0');
    syncPru(); refresh();
  });
  pruSelect.addEventListener('change', () => {
    pruSource = pruSelect.value;
    remember('freenary.pruSource', pruSource);
    refresh();
  });

  async function load(next) {
    const token = ++loadToken;
    identifier = next;
    transactions = []; costs = [];
    hidePopup(); refresh();
    if (!next) return;
    try {
      const result = await api('/api/trading/transactions?identifier=' + encodeURIComponent(next));
      if (token !== loadToken || identifier !== next) return;
      transactions = result.transactions || []; costs = result.pru || [];
      refresh();
    } catch { /* trades are optional */ }
  }

  return { load, refresh };
}
