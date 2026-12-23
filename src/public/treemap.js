/* Performance by holding (v1.6.0): a treemap where each rectangle's area is its share of the period's movement,
   green for a rise, red for a fall. "%" sizes by each holding's performance, "€" by its gain in euros.
   Periods up to 1 year use the market-price movement of the shares held (no cash flows); "Tout" uses the total
   gain against the cost. */
import { getView, setView, page } from '/ui-state.js?v=20261220-v150';

const LOCALE_ = globalThis.LOCALE || 'fr-FR';
const euro = new Intl.NumberFormat(LOCALE_, { style: 'currency', currency: 'EUR', maximumFractionDigits: 2 });
const decimal = new Intl.NumberFormat(LOCALE_, { maximumFractionDigits: 2 });
const escape = value => String(value).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const signed = (value, unit) => `${value >= 0 ? '+' : '−'}${unit === 'eur' ? euro.format(Math.abs(value)) : decimal.format(Math.abs(value)) + ' %'}`;

/** A readable short name: the company without its legal suffixes. */
export function shortName(name) {
  let short = String(name || '').trim();
  const suffix = /[\s,]+(Inc|Corporation|Corp|Company|Co|Limited|Ltd|Holdings?|N\.V|S\.A|S\.E|SE|SA|AG|PLC|PBC|Class [A-C])\.?$/i;
  while (suffix.test(short)) short = short.replace(suffix, '').trim();
  return short || String(name || '');
}

export const TREEMAP_PERIODS = { '1d': '1J', '7d': '7J', '1m': '1M', '3m': '3M', '1y': '1A', all: 'TOUT' };

const DAY = 86_400_000;

/** Gain of one holding over the period: its price move, but shares bought during the period only since their
    purchase (and shares sold during it up to their sale). {amount, base} in euros, or null without history. */
export function periodGain(asset, range, trades = []) {
  const variation = asset.variations?.[range];
  if (!Number.isFinite(variation?.amount) || !Number.isFinite(asset.value)) return null;
  // Operations after the reference close belong to the period.
  const reference = new Date(variation.since ?? (variation.asOf ?? Date.now()) - DAY);
  reference.setHours(23, 59, 59, 999);
  const id = String(asset.id || asset.identifier).toUpperCase(), group = asset.group;
  let bought = 0, cost = 0, sold = 0, proceeds = 0;
  for (const trade of trades) {
    if (trade.recorded_at <= reference.getTime() || String(trade.identifier).toUpperCase() !== id || (trade.group_name ?? trade.group) !== group) continue;
    if (trade.side === 'buy') { bought += trade.shares; cost += trade.shares * trade.price; }
    else if (trade.side === 'sell') { sold += trade.shares; proceeds += trade.shares * trade.price; }
  }
  if (!bought && !sold) return { amount: variation.amount, base: asset.value - variation.amount };
  const shares = asset.shares || 0;
  const held = Math.max(0, shares - bought + sold);
  const referencePrice = shares ? (asset.value - variation.amount) / shares : 0;
  const base = held * referencePrice + cost;
  return { amount: asset.value + proceeds - base, base };
}

/** One entry per holding (same identifier merged across envelopes): {id, name, label, amount, percent}.
    missing counts the holdings without data for the period. */
export function holdingPerformance(assets, range, trades = []) {
  const groups = new Map();
  let missing = 0;
  for (const asset of assets || []) {
    if (asset.isCash) continue;
    let amount, base;
    if (range === 'all') {
      amount = asset.totalReturn;
      base = asset.cost;
    } else {
      const gain = periodGain(asset, range, trades);
      amount = gain?.amount;
      base = gain ? gain.base : NaN;
    }
    if (!Number.isFinite(amount) || !Number.isFinite(base)) { missing++; continue; }
    const id = asset.id || asset.identifier;
    const name = asset.name || id;
    const group = groups.get(id) || { id, name, label: shortName(name), logo: asset.isPrivate ? '' : `/icons/${encodeURIComponent(id)}.png`, amount: 0, base: 0 };
    group.amount += amount;
    group.base += base;
    groups.set(id, group);
  }
  return { missing, items: [...groups.values()].map(item => ({ ...item, percent: item.base > 0 ? item.amount / item.base * 100 : 0 })) };
}

/** Squarified treemap: rectangles {x, y, w, h, item} filling width × height, areas proportional to item.size. */
export function squarify(items, width, height) {
  const list = items.filter(item => item.size > 0).sort((a, b) => b.size - a.size);
  const total = list.reduce((sum, item) => sum + item.size, 0);
  const result = [];
  if (!total || width <= 0 || height <= 0) return result;
  const scale = width * height / total;
  let x = 0, y = 0, w = width, h = height, index = 0;
  const worst = (areas, side) => {
    const sum = areas.reduce((a, b) => a + b, 0);
    return Math.max(side * side * Math.max(...areas) / (sum * sum), sum * sum / (side * side * Math.min(...areas)));
  };
  while (index < list.length) {
    const side = Math.min(w, h);
    let row = [list[index].size * scale], next = index + 1;
    while (next < list.length && worst([...row, list[next].size * scale], side) <= worst(row, side)) row.push(list[next++].size * scale);
    const sum = row.reduce((a, b) => a + b, 0);
    const thickness = sum / side;
    let offset = 0;
    row.forEach((area, i) => {
      const length = area / thickness;
      result.push(w >= h ? { x, y: y + offset, w: thickness, h: length, item: list[index + i] } : { x: x + offset, y, w: length, h: thickness, item: list[index + i] });
      offset += length;
    });
    if (w >= h) { x += thickness; w -= thickness; } else { y += thickness; h -= thickness; }
    index = next;
  }
  return result;
}

export function mountTreemap(container, { viewKey = `${page}.treemap` } = {}) {
  let range = getView(`${viewKey}.range`, '1d', TREEMAP_PERIODS), unit = getView(`${viewKey}.unit`, 'pct', ['pct', 'eur']), assets = [], trades = [];
  const buttons = (options, selected, attribute) => Object.entries(options).map(([key, label]) =>
    `<button type="button" ${attribute}="${key}" aria-pressed="${key === selected}" class="${key === selected ? 'active' : ''}">${label}</button>`).join('');
  container.innerHTML = `<article class="card perf-card treemap-card"><div class="card-heading"><div><p class="eyebrow">PERFORMANCE PAR ACTION</p><h2>Répartition des gains</h2></div></div>
    <div class="range-tabs perf-tabs" role="group" aria-label="Période par action">${buttons(TREEMAP_PERIODS, range, 'data-range')}</div>
    <div class="treemap-tools"><div class="range-tabs treemap-unit" role="group" aria-label="Unité">${buttons({ pct: '%', eur: '€' }, unit, 'data-unit')}</div><span class="treemap-missing"></span></div>
    <div class="treemap" role="img" aria-label="Performance par action"></div></article>`;
  const map = container.querySelector('.treemap'), note = container.querySelector('.treemap-missing');
  function draw() {
    const { items, missing } = holdingPerformance(assets, range, trades);
    note.textContent = missing ? `${missing} sans historique sur cette période` : '';
    const sized = items.map(item => ({ ...item, value: unit === 'eur' ? item.amount : item.percent })).map(item => ({ ...item, size: Math.abs(item.value) }));
    const width = map.clientWidth, height = map.clientHeight;
    if (!width || !height) return;
    const boxes = squarify(sized, width, height);
    const total = sized.reduce((sum, item) => sum + item.size, 0);
    map.innerHTML = boxes.map(({ x, y, w, h, item }) => {
      const share = item.size / total * 100;
      const title = `${item.name}\n${signed(item.amount, 'eur')} · ${signed(item.percent, 'pct')}\n${decimal.format(share)} % du mouvement`;
      const size = Math.max(9, Math.min(15, Math.min(w / 7, h / 4.2)));
      const logo = item.logo && w >= 30 && h >= 30 ? `<img class="treemap-logo" src="${item.logo}" alt="" onerror="this.remove()">` : '';
      const named = w >= 44 && h >= (logo ? 52 : 22) ? `<strong>${escape(item.label)}</strong>` : '';
      const figure = named && h >= (logo ? 68 : 38) ? `<span>${escape(signed(item.value, unit))}</span>` : '';
      const text = logo + named + figure;
      return `<div class="treemap-cell ${item.value >= 0 ? 'up' : 'down'}" style="left:${x}px;top:${y}px;width:${w}px;height:${h}px;font-size:${size.toFixed(1)}px" title="${escape(title)}">${text}</div>`;
    }).join('') || '<p class="muted treemap-empty">Aucune variation sur cette période.</p>';
  }
  container.addEventListener('click', event => {
    const button = event.target.closest('button[data-range],button[data-unit]');
    if (!button) return;
    if (button.dataset.range) { range = button.dataset.range; setView(`${viewKey}.range`, range); }
    else { unit = button.dataset.unit; setView(`${viewKey}.unit`, unit); }
    for (const item of button.parentElement.querySelectorAll('button')) { item.classList.toggle('active', item === button); item.setAttribute('aria-pressed', String(item === button)); }
    draw();
  });
  new ResizeObserver(draw).observe(map);
  return { update(next, operations) { assets = next || []; trades = operations || []; draw(); } };
}
