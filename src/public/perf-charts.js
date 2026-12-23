/* Performance charts shared by the real, virtual and comparison pages (v1.4.0):
   - a line of the performance (%) since the start of the chosen period, with its highest and lowest points;
   - bars of the performance per day (31 days), month (12 months) or year (up to 20 years).
   Inputs are value histories [{time, value}]; several lines can be drawn for the comparison. */
import { timeTicks, tickLabel, chartOptions, depositSteps, DEPOSIT_COLOR, adjustForDeposits } from '/portfolio-performance.js?v=20261220-v155';
import { getView, setView, page } from '/ui-state.js?v=20261220-v150';

const cv = name => (window.cssVar ? window.cssVar(name) : '') || '#888';
const DAY = 86_400_000;
const LOCALE_ = globalThis.LOCALE || 'fr-FR';
const decimal = new Intl.NumberFormat(LOCALE_, { maximumFractionDigits: 2 });
const tooltipDate = new Intl.DateTimeFormat(LOCALE_, { dateStyle: 'short', timeStyle: 'short' });
const dayName = new Intl.DateTimeFormat(LOCALE_, { day: '2-digit', month: '2-digit' });
const dayLong = new Intl.DateTimeFormat(LOCALE_, { dateStyle: 'full' });
const monthName = new Intl.DateTimeFormat(LOCALE_, { month: 'short', year: '2-digit' });
const monthLong = new Intl.DateTimeFormat(LOCALE_, { month: 'long', year: 'numeric' });
const pct = value => Number.isFinite(value) ? `${value >= 0 ? '+' : ''}${decimal.format(value)} %` : '—';
const escape = value => String(value).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

export const PERIODS = {
  '1d': { label: '1J', duration: DAY },
  '7d': { label: '7J', duration: 7 * DAY },
  '1m': { label: '1M', duration: 30 * DAY },
  '3m': { label: '3M', duration: 91 * DAY },
  '6m': { label: '6M', duration: 183 * DAY },
  ytd: { label: 'YTD', duration: 'ytd' },
  all: { label: 'TOUT', duration: Infinity },
};

export function periodStart(range, now = Date.now()) {
  const duration = (PERIODS[range] || PERIODS.all).duration;
  if (duration === 'ytd') return new Date(new Date(now).getFullYear(), 0, 1).getTime();
  return duration === Infinity ? -Infinity : now - duration;
}

/** Performance (%) of a value history since its first point in the period. */
export function performanceSeries(series, range, now = Date.now()) {
  const start = periodStart(range, now);
  const points = (series || []).filter(point => point.time >= start && point.time <= now && Number.isFinite(point.value));
  const base = points[0]?.value;
  if (!(base > 0)) return [];
  return points.map(point => ({ time: point.time, value: (point.value / base - 1) * 100 }));
}

const BUCKETS = {
  D: { count: 31, key: date => `${date.getFullYear()}-${date.getMonth()}-${date.getDate()}`, start: date => new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime(), label: time => dayName.format(time), title: time => dayLong.format(time) },
  M: { count: 12, key: date => `${date.getFullYear()}-${date.getMonth()}`, start: date => new Date(date.getFullYear(), date.getMonth(), 1).getTime(), label: time => monthName.format(time), title: time => monthLong.format(time) },
  Y: { count: 20, key: date => String(date.getFullYear()), start: date => new Date(date.getFullYear(), 0, 1).getTime(), label: time => String(new Date(time).getFullYear()), title: time => String(new Date(time).getFullYear()) },
};

/** Performance per day (D), month (M) or year (Y): the closing value of each bucket against the previous close
    (the first bucket against its own first value). Only the most recent buckets are kept: 31 days, 12 months, 20 years. */
export function bucketPerformance(series, mode = 'D') {
  const bucket = BUCKETS[mode] || BUCKETS.D;
  const groups = [];
  for (const point of series || []) {
    if (!Number.isFinite(point.value)) continue;
    const date = new Date(point.time), key = bucket.key(date);
    const last = groups.at(-1);
    if (last && last.key === key) last.close = point.value;
    else groups.push({ key, time: bucket.start(date), open: point.value, close: point.value });
  }
  const result = groups.map((group, index) => {
    const base = index ? groups[index - 1].close : group.open;
    return { key: group.key, time: group.time, value: base > 0 ? (group.close / base - 1) * 100 : null };
  });
  return result.slice(-bucket.count);
}

/* ---------- line chart of performance (%), one or several lines ---------- */
function extremes(points) {
  let high = 0, low = 0;
  points.forEach((point, index) => {
    if (point.value > points[high].value) high = index;
    if (point.value < points[low].value) low = index;
  });
  return { high: points[high], low: points[low] };
}

export function drawLines(svg, tooltip, lines, { markExtremes = false, markHigh = markExtremes, markLow = markExtremes, unit = '%', format = pct, guides = [] } = {}) {
  const w = svg.clientWidth || 900, h = svg.clientHeight || 260;
  svg.setAttribute('viewBox', `0 0 ${w} ${h}`);
  if (tooltip) tooltip.hidden = true;
  const drawn = lines.filter(line => line.points.length);
  if (!drawn.length) {
    svg.innerHTML = `<text x="${w / 2}" y="${h / 2}" text-anchor="middle" fill="${cv('--muted')}" font-size="${w < 450 ? 11 : 13}">Aucun historique disponible sur cette période</text>`;
    return;
  }
  const all = drawn.flatMap(line => line.points);
  const values = [...all, ...guides.flatMap(guide => guide.points)].map(point => point.value);
  const t0 = Math.min(...all.map(point => point.time)), t1 = Math.max(...all.map(point => point.time));
  const min = Math.min(...values, unit === '%' ? 0 : Infinity), max = Math.max(...values, unit === '%' ? 0 : -Infinity);
  const spread = Math.max(max - min, unit === '%' ? .2 : Math.abs(max) * .002, unit === '%' ? 0 : 1);
  const lo = min - spread * .14, hi = max + spread * .14;
  const pad = { t: 18, r: 12, b: 25, l: 64 };
  const x = time => pad.l + (t1 > t0 ? (time - t0) / (t1 - t0) : .5) * (w - pad.l - pad.r);
  const y = value => pad.t + (hi - value) / (hi - lo) * (h - pad.t - pad.b);
  let html = Array.from({ length: 4 }, (_, i) => {
    const value = hi - i * (hi - lo) / 3, yy = y(value);
    return `<line x1="${pad.l}" x2="${w - pad.r}" y1="${yy}" y2="${yy}" stroke="${cv('--line')}" stroke-dasharray="4 5"/><text x="${pad.l - 10}" y="${yy + 4}" text-anchor="end" fill="${cv('--muted')}" font-size="10">${format(value)}</text>`;
  }).join('');
  if (unit === '%' && lo < 0 && hi > 0) html += `<line x1="${pad.l}" x2="${w - pad.r}" y1="${y(0)}" y2="${y(0)}" stroke="${cv('--muted')}" stroke-opacity=".45"/>`;
  const { ticks, format: tickFormat } = timeTicks(t0, t1, w < 500 ? 4 : 7);
  html += ticks.map(time => {
    const xx = x(time), align = xx < pad.l + 20 ? 'start' : xx > w - pad.r - 20 ? 'end' : 'middle';
    return `<text x="${xx}" y="${h - 4}" text-anchor="${align}" fill="${cv('--muted')}" font-size="10">${tickLabel(time, tickFormat)}</text>`;
  }).join('');
  for (const line of drawn) {
    const path = line.points.map(point => `${x(point.time)},${y(point.value)}`).join(' ');
    html += line.points.length > 1
      ? `<polyline points="${path}" fill="none" stroke="${line.color}" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"/>`
      : `<circle cx="${x(line.points[0].time)}" cy="${y(line.points[0].value)}" r="4" fill="${line.color}"/>`;
  }
  // Dashed guides, e.g. cumulated deposits.
  for (const guide of guides.filter(item => item.points.length > 1)) {
    html += `<polyline points="${guide.points.map(point => `${x(point.time)},${y(point.value)}`).join(' ')}" fill="none" stroke="${guide.color}" stroke-width="2" stroke-dasharray="6 4" opacity=".85"/>`;
  }
  if (markHigh || markLow) {
    // Highest and lowest point of the period: a dotted guide line and the value.
    for (const line of drawn.filter(item => item.points.length > 1)) {
      const { high, low } = extremes(line.points);
      for (const [point, color, above] of [[high, 'var(--green-ink, #2f7a58)', true], [low, 'var(--red-ink, #c0453b)', false]].filter(([, , above]) => above ? markHigh : markLow)) {
        const px = x(point.time), py = y(point.value);
        const anchor = px > w - pad.r - 90 ? 'end' : px < pad.l + 90 ? 'start' : 'middle';
        html += `<line x1="${pad.l}" x2="${w - pad.r}" y1="${py}" y2="${py}" stroke="${color}" stroke-width="1" stroke-dasharray="2 4" opacity=".75"/>`
          + `<circle cx="${px}" cy="${py}" r="4" fill="${color}" stroke="${cv('--paper')}" stroke-width="2"/>`
          + `<text x="${px}" y="${above ? py - 9 : py + 17}" text-anchor="${anchor}" fill="${color}" font-size="11" font-weight="700"><tspan>${above ? 'Plus haut' : 'Plus bas'}</tspan> ${escape(format(point.value))}</text>`;
      }
    }
  }
  html += `<line class="hover-line" visibility="hidden" y1="${pad.t}" y2="${h - pad.b}" stroke="${cv('--muted')}" stroke-dasharray="3 3"/>`
    + `<rect class="hover-hit" x="${pad.l}" y="${pad.t}" width="${Math.max(0, w - pad.l - pad.r)}" height="${Math.max(0, h - pad.t - pad.b)}" fill="transparent"/>`;
  svg.innerHTML = html;
  if (!tooltip) return;
  const hit = svg.querySelector('.hover-hit'), guide = svg.querySelector('.hover-line');
  hit.addEventListener('pointermove', event => {
    const box = svg.getBoundingClientRect();
    const time = t0 + Math.max(0, Math.min(1, ((event.clientX - box.left) / box.width * w - pad.l) / (w - pad.l - pad.r))) * (t1 - t0);
    const rows = drawn.map(line => {
      let best = line.points[0];
      for (const point of line.points) if (Math.abs(point.time - time) < Math.abs(best.time - time)) best = point;
      return { line, point: best };
    });
    const px = x(rows[0].point.time);
    guide.setAttribute('x1', px); guide.setAttribute('x2', px); guide.setAttribute('visibility', 'visible');
    tooltip.innerHTML = `<span>${escape(tooltipDate.format(rows[0].point.time))}</span>` + rows.map(({ line, point }) =>
      `<strong><i style="background:${line.color}"></i>${drawn.length > 1 ? escape(line.name) + ' ' : ''}${escape(format(point.value))}</strong>`).join('');
    tooltip.style.left = `${px / w * 100}%`;
    tooltip.style.top = `${y(rows[0].point.value) / h * 100}%`;
    tooltip.hidden = false;
  });
  hit.addEventListener('pointerleave', () => { guide.setAttribute('visibility', 'hidden'); tooltip.hidden = true; });
}

/* ---------- bars of performance per day / month / year ---------- */
export function drawBars(svg, tooltip, groups, mode, { labels = true } = {}) {
  const w = svg.clientWidth || 900, h = svg.clientHeight || 260;
  svg.setAttribute('viewBox', `0 0 ${w} ${h}`);
  if (tooltip) tooltip.hidden = true;
  const bucket = BUCKETS[mode] || BUCKETS.D;
  // One slot per bucket present in any series, most recent last.
  const slots = [...new Map(groups.flatMap(group => group.bars).map(bar => [bar.key, bar.time])).entries()]
    .sort((a, b) => a[1] - b[1]).slice(-bucket.count);
  if (!slots.length) {
    svg.innerHTML = `<text x="${w / 2}" y="${h / 2}" text-anchor="middle" fill="${cv('--muted')}" font-size="${w < 450 ? 11 : 13}">Aucun historique disponible pour le moment</text>`;
    return;
  }
  const values = groups.flatMap(group => group.bars.map(bar => bar.value)).filter(Number.isFinite);
  const top = Math.max(0, ...values), bottom = Math.min(0, ...values);
  const span = Math.max(top - bottom, .1);
  const pad = { t: 34, r: 10, b: 30, l: 10 };
  const y = value => pad.t + 14 + (top - value) / span * (h - pad.t - pad.b - 44);
  const slot = (w - pad.l - pad.r) / slots.length;
  const width = Math.max(2, Math.min(46, slot * .72 / groups.length));
  let html = `<line x1="${pad.l}" x2="${w - pad.r}" y1="${y(0)}" y2="${y(0)}" stroke="${cv('--muted')}" stroke-opacity=".5"/>`;
  const every = Math.ceil(slots.length / Math.max(1, Math.floor((w - pad.l - pad.r) / (mode === 'D' ? 44 : 56))));
  slots.forEach(([key, time], index) => {
    const center = pad.l + slot * (index + .5);
    groups.forEach((group, g) => {
      const bar = group.bars.find(item => item.key === key);
      if (!bar || !Number.isFinite(bar.value)) return;
      const color = groups.length === 1 ? (bar.value >= 0 ? 'var(--green-ink, #2f7a58)' : 'var(--red-ink, #c0453b)') : group.color;
      const left = center - width * groups.length / 2 + width * g;
      const y0 = y(0), y1 = y(bar.value);
      const height = Math.max(1, Math.abs(y1 - y0));
      html += `<rect class="perf-bar" data-slot="${index}" x="${left + 1}" y="${Math.min(y0, y1)}" width="${Math.max(1, width - 2)}" height="${height}" rx="2" fill="${color}" opacity=".9"/>`;
      // The % of every bar, small, above a rise and below a fall, in the bar's colour.
      if (!labels) return;
      const rounded = Math.abs(bar.value) >= 10 ? Math.round(bar.value) : Math.round(bar.value * 10) / 10;
      const text = rounded === 0 ? '0%' : `${rounded > 0 ? '+' : ''}${decimal.format(rounded)}%`;
      const size = Math.max(7, Math.min(10, width / 2.6));
      const tx = left + width / 2;
      // Narrow slots (half-width cards): write the figure upwards so neighbours do not overlap.
      html += width < 24
        ? `<text transform="translate(${tx + 3} ${bar.value >= 0 ? y1 - 3 : y1 + 3}) rotate(-90)" text-anchor="${bar.value >= 0 ? 'start' : 'end'}" fill="${color}" font-size="8.5" font-weight="700">${escape(text)}</text>`
        : `<text x="${tx}" y="${bar.value >= 0 ? y1 - 4 : y1 + size + 3}" text-anchor="middle" fill="${color}" font-size="${size.toFixed(1)}" font-weight="700">${escape(text)}</text>`;
    });
    if (index % every === 0 || index === slots.length - 1) html += `<text x="${center}" y="${h - 8}" text-anchor="middle" fill="${cv('--muted')}" font-size="10">${escape(bucket.label(time))}</text>`;
  });
  html += `<rect class="hover-hit" x="${pad.l}" y="0" width="${w - pad.l - pad.r}" height="${h}" fill="transparent"/>`;
  svg.innerHTML = html;
  if (!tooltip) return;
  svg.querySelector('.hover-hit').addEventListener('pointermove', event => {
    const box = svg.getBoundingClientRect();
    const index = Math.max(0, Math.min(slots.length - 1, Math.floor(((event.clientX - box.left) / box.width * w - pad.l) / slot)));
    const [key, time] = slots[index];
    tooltip.innerHTML = `<span>${escape(bucket.title(time))}</span>` + groups.map(group => {
      const bar = group.bars.find(item => item.key === key);
      return `<strong><i style="background:${group.color}"></i>${groups.length > 1 ? escape(group.name) + ' ' : ''}${pct(bar?.value)}</strong>`;
    }).join('');
    tooltip.style.left = `${(pad.l + slot * (index + .5)) / w * 100}%`;
    tooltip.style.top = '30%';
    tooltip.hidden = false;
  });
  svg.querySelector('.hover-hit').addEventListener('pointerleave', () => { tooltip.hidden = true; });
}

function tabs(options, selected, name) {
  return `<div class="range-tabs perf-tabs" role="group" aria-label="${escape(name)}">${Object.entries(options).map(([key, label]) =>
    `<button type="button" data-key="${key}" aria-pressed="${key === selected}" class="${key === selected ? 'active' : ''}">${escape(label)}</button>`).join('')}</div>`;
}

/** Mounts the two performance cards in container. update(lines) takes [{name, color, series:[{time,value}]}]. */
export function mountPerformanceCharts(container, { markExtremes = true, initialRange = '1m', showLine = true, viewKey = `${page}.performance` } = {}) {
  let range = getView(`${viewKey}.range`, initialRange, PERIODS), mode = getView(`${viewKey}.mode`, 'D', BUCKETS), lines = [];
  const periodOptions = Object.fromEntries(Object.entries(PERIODS).map(([key, period]) => [key, period.label]));
  container.innerHTML = `
    ${showLine ? `<article class="card perf-card"><div class="card-heading"><div><p class="eyebrow">PERFORMANCE</p><h2>Évolution de la performance</h2></div><div class="chart-legend perf-legend"></div></div>
      ${tabs(periodOptions, range, 'Période de la performance')}<div class="line-options"></div>
      <div class="chart-wrap perf-wrap"><svg class="perf-line" role="img" aria-label="Évolution de la performance en pourcentage"></svg><div class="chart-tooltip perf-tooltip" hidden></div></div></article>` : ''}
    <article class="card perf-card"><div class="card-heading"><div><p class="eyebrow">PERFORMANCE PAR PÉRIODE</p><h2>Jours, mois et années</h2></div><div class="chart-legend perf-legend"></div></div>
      ${tabs({ D: 'D', M: 'M', Y: 'Y' }, mode, 'Découpage de la performance')}<div class="bar-options"></div>
      <div class="chart-wrap perf-wrap"><svg class="perf-bars" role="img" aria-label="Performance par jour, mois ou année"></svg><div class="chart-tooltip perf-tooltip" hidden></div></div></article>`;
  const [lineCard, barCard] = showLine ? container.querySelectorAll('.perf-card') : [null, container.querySelector('.perf-card')];
  const lineOptions = lineCard ? chartOptions(lineCard.querySelector('.line-options'), `${viewKey}.lineOptions`, [{ id: 'high', label: 'Plus haut' }, { id: 'low', label: 'Plus bas' }], () => draw()) : {};
  const barOptions = chartOptions(barCard.querySelector('.bar-options'), `${viewKey}.barOptions`, [{ id: 'labels', label: 'Texte %' }], () => draw());
  function draw() {
    const legend = lines.length > 1 ? lines.map(line => `<span><i class="legend-dot" style="background:${line.color}"></i> ${escape(line.name)}</span>`).join('') : '';
    container.querySelectorAll('.perf-legend').forEach(node => { node.innerHTML = legend; });
    if (lineCard) drawLines(lineCard.querySelector('svg'), lineCard.querySelector('.perf-tooltip'),
      // Performance corrected for deposits: money put in is not a gain.
      lines.map(line => ({ ...line, points: performanceSeries(adjustForDeposits(line.series, line.deposits), range) })),
      { markHigh: markExtremes && lines.length === 1 && lineOptions.high, markLow: markExtremes && lines.length === 1 && lineOptions.low });
    drawBars(barCard.querySelector('svg'), barCard.querySelector('.perf-tooltip'),
      lines.map(line => ({ ...line, bars: bucketPerformance(adjustForDeposits(line.series, line.deposits), mode) })), mode, { labels: barOptions.labels });
  }
  container.addEventListener('click', event => {
    const button = event.target.closest('.perf-tabs button[data-key]');
    if (!button) return;
    const group = button.parentElement;
    if (button.dataset.key in PERIODS) { range = button.dataset.key; setView(`${viewKey}.range`, range); }
    else { mode = button.dataset.key; setView(`${viewKey}.mode`, mode); }
    for (const item of group.querySelectorAll('button')) { item.classList.toggle('active', item === button); item.setAttribute('aria-pressed', String(item === button)); }
    draw();
  });
  const observer = new ResizeObserver(() => draw());
  container.querySelectorAll('svg').forEach(svg => observer.observe(svg));
  return { update(next) { lines = next || []; draw(); } };
}

/* ---------- value or performance per envelope, several envelopes on one chart ---------- */
export const ENVELOPE_COLORS = ['#839ef6', '#e89d4c', '#3fb68b', '#c45ab3', '#d4b23a', '#4bb3c9', '#e0605e', '#8a7cf0', '#7f8c5a', '#b07a4f'];
const euroFull = new Intl.NumberFormat(LOCALE_, { style: 'currency', currency: 'EUR', maximumFractionDigits: 0 });

/** update(accountSeries) takes {envelope: [{time, value}]}. The chosen envelopes, measure and period are saved. */
export function mountEnvelopeChart(container, { viewKey = `${page}.envelopes` } = {}) {
  let range = getView(`${viewKey}.range`, '1m', PERIODS), measure = getView(`${viewKey}.measure`, 'value', ['value', 'performance']);
  let chosen = getView(`${viewKey}.chosen`, null), groups = {}, deposits = [];
  const periodOptions = Object.fromEntries(Object.entries(PERIODS).map(([key, period]) => [key, period.label]));
  container.innerHTML = `<article class="card perf-card envelope-card"><div class="card-heading"><div><p class="eyebrow">PAR ENVELOPPE</p><h2>Valorisation et performance</h2></div></div>
    ${tabs(periodOptions, range, 'Période par enveloppe')}
    <div class="envelope-tools"><div class="book-chips envelope-chips" role="group" aria-label="Enveloppes affichées"></div>
      <div class="range-tabs perf-tabs envelope-measure" role="group" aria-label="Mesure"><button type="button" data-measure="value">Valeur</button><button type="button" data-measure="performance">Performance</button></div></div>
    <div class="envelope-options"></div>
    <div class="chart-wrap perf-wrap"><svg class="perf-line" role="img" aria-label="Évolution par enveloppe"></svg><div class="chart-tooltip perf-tooltip" hidden></div></div></article>`;
  const card = container.querySelector('.envelope-card'), svg = card.querySelector('svg'), tooltip = card.querySelector('.perf-tooltip');
  const options = chartOptions(card.querySelector('.envelope-options'), `${viewKey}.options`,
    [{ id: 'high', label: 'Plus haut' }, { id: 'low', label: 'Plus bas' }, { id: 'deposits', label: 'Versements' }], () => draw());
  const names = () => Object.keys(groups).sort((a, b) => a.localeCompare(b));
  const colorOf = name => ENVELOPE_COLORS[names().indexOf(name) % ENVELOPE_COLORS.length];
  const active = () => names().filter(name => !chosen || chosen.includes(name));
  function draw() {
    card.querySelector('.envelope-chips').innerHTML = names().map(name => {
      const on = active().includes(name);
      return `<button type="button" class="book-chip${on ? ' active' : ''}" data-envelope="${escape(name)}" aria-pressed="${on}"><i class="legend-dot" style="background:${colorOf(name)}"></i>${escape(name)}</button>`;
    }).join('') || '<span class="muted">Aucune enveloppe</span>';
    for (const button of card.querySelectorAll('[data-measure]')) {
      const on = button.dataset.measure === measure;
      button.classList.toggle('active', on); button.setAttribute('aria-pressed', String(on));
    }
    const start = periodStart(range);
    const lines = active().map(name => {
      const series = groups[name] || [];
      const points = measure === 'performance' ? performanceSeries(adjustForDeposits(series, deposits.filter(item => item.group === name)), range)
        : series.filter(point => point.time >= start && Number.isFinite(point.value));
      return { name, color: colorOf(name), points };
    });
    const single = lines.length === 1;
    // In value, each envelope's cumulated deposits as a dashed line of its colour.
    const now = Math.max(...lines.flatMap(line => line.points.map(point => point.time)), start);
    const guides = measure === 'value' && options.deposits ? lines.map(line => ({ color: line.color,
      points: depositSteps(deposits.filter(item => item.group === line.name), line.points[0]?.time ?? start, now) })) : [];
    drawLines(svg, tooltip, lines, measure === 'performance'
      ? { markHigh: single && options.high, markLow: single && options.low }
      : { unit: '€', format: value => euroFull.format(value), markHigh: single && options.high, markLow: single && options.low, guides });
  }
  card.addEventListener('click', event => {
    const chip = event.target.closest('[data-envelope]');
    if (chip) {
      const name = chip.dataset.envelope, current = active();
      const next = current.includes(name) ? current.filter(item => item !== name) : [...current, name];
      if (!next.length) return; // keep at least one envelope
      chosen = next.length === names().length ? null : next; // null = every envelope, new ones included
      setView(`${viewKey}.chosen`, chosen);
      return draw();
    }
    const measureButton = event.target.closest('[data-measure]');
    if (measureButton) { measure = measureButton.dataset.measure; setView(`${viewKey}.measure`, measure); return draw(); }
    const period = event.target.closest('.perf-tabs button[data-key]');
    if (period && period.dataset.key in PERIODS) {
      range = period.dataset.key; setView(`${viewKey}.range`, range);
      for (const item of period.parentElement.querySelectorAll('button')) { item.classList.toggle('active', item === period); item.setAttribute('aria-pressed', String(item === period)); }
      draw();
    }
  });
  new ResizeObserver(() => draw()).observe(svg);
  return { update(next, nextDeposits = []) { groups = Object.fromEntries(Object.entries(next || {}).filter(([, series]) => series?.length)); deposits = nextDeposits; if (chosen && !chosen.some(name => name in groups)) chosen = null; draw(); } };
}
