import { getView, setView, page } from '/ui-state.js?v=20261220-v150';
const cv = name => (window.cssVar ? window.cssVar(name) : '') || '#888';
const DAY = 86_400_000;
const periods = {
  '1d': ['1J', 'sur 1 jour', DAY],
  '7d': ['7J', 'sur 7 jours', 7 * DAY],
  '1m': ['1M', 'sur 1 mois', 30 * DAY],
  '3m': ['3M', 'sur 3 mois', 91 * DAY],
  '6m': ['6M', 'sur 6 mois', 183 * DAY],
  ytd: ['YTD', 'depuis janvier', 'ytd'],
  all: ['TOUT', 'depuis le début', Infinity]
};

const decimal = new Intl.NumberFormat((globalThis.LOCALE||'fr-FR'), { maximumFractionDigits: 2 });
const compact = new Intl.NumberFormat((globalThis.LOCALE||'fr-FR'), { notation: 'compact', maximumFractionDigits: 1 });
const LOCALE_ = globalThis.LOCALE || 'fr-FR';
const dateLabel = new Intl.DateTimeFormat(LOCALE_, { day: '2-digit', month: 'short' });
const hourLabel = new Intl.DateTimeFormat(LOCALE_, { hour: '2-digit', minute: '2-digit' });
const dayHourLabel = new Intl.DateTimeFormat(LOCALE_, { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' });
const monthLabel = new Intl.DateTimeFormat(LOCALE_, { month: 'short', year: '2-digit' });
const tooltipDate = new Intl.DateTimeFormat(LOCALE_, { dateStyle: 'short', timeStyle: 'short' });
const HOUR = 3_600_000;

/* Round time ticks for a time axis: hours on short spans, days, then months. */
export function timeTicks(start, end, maxTicks = 6) {
  const span = end - start;
  if (!(span > 0)) return { ticks: [], format: 'day' }; // a single observation: no axis to draw
  const steps = [HOUR, 2 * HOUR, 3 * HOUR, 4 * HOUR, 6 * HOUR, 12 * HOUR, DAY, 2 * DAY, 7 * DAY, 14 * DAY];
  const step = steps.find(value => span / value <= maxTicks);
  const ticks = [];
  if (step) {
    // Start at the first round hour (multiple of the step) or local midnight at or after start.
    const cursor = new Date(start);
    if (step < DAY) {
      cursor.setMinutes(0, 0, 0);
      while (cursor.getTime() < start || cursor.getHours() % (step / HOUR)) cursor.setHours(cursor.getHours() + 1);
    } else {
      cursor.setHours(0, 0, 0, 0);
      if (cursor.getTime() < start) cursor.setDate(cursor.getDate() + 1);
    }
    for (; cursor.getTime() <= end; step < DAY ? cursor.setHours(cursor.getHours() + step / HOUR) : cursor.setDate(cursor.getDate() + step / DAY)) ticks.push(cursor.getTime());
    return { ticks, format: step < DAY ? (new Date(start).toDateString() !== new Date(end).toDateString() ? 'dayHour' : 'hour') : 'day' };
  }
  const months = [1, 2, 3, 6, 12, 24, 60].find(value => span / (value * 30 * DAY) <= maxTicks) || 120;
  const cursor = new Date(start); cursor.setHours(0, 0, 0, 0); cursor.setDate(1);
  if (cursor.getTime() < start) cursor.setMonth(cursor.getMonth() + 1);
  while (cursor.getMonth() % months) cursor.setMonth(cursor.getMonth() + 1);
  for (; cursor.getTime() <= end; cursor.setMonth(cursor.getMonth() + months)) ticks.push(cursor.getTime());
  return { ticks, format: 'month' };
}
export function tickLabel(time, format) {
  const date = new Date(time);
  if (format === 'hour') return hourLabel.format(date);
  if (format === 'dayHour') return date.getHours() || date.getMinutes() ? hourLabel.format(date) : dateLabel.format(date);
  if (format === 'month') return monthLabel.format(date);
  return dateLabel.format(date);
}

export const DEPOSIT_COLOR = '#2f6fe4';

/** Small toggles under a chart title (Plus haut, Plus bas, Versements…), saved in the view state. */
export function chartOptions(host, viewKey, options, onChange) {
  const state = Object.fromEntries(options.map(option => [option.id, getView(`${viewKey}.${option.id}`, option.on ?? true, [true, false])]));
  host.classList.add('chart-options');
  host.innerHTML = options.map(option => `<button type="button" data-option="${option.id}" aria-pressed="${state[option.id]}">${option.label}</button>`).join('');
  host.addEventListener('click', event => {
    const button = event.target.closest('[data-option]');
    if (!button) return;
    const id = button.dataset.option;
    state[id] = !state[id];
    button.setAttribute('aria-pressed', String(state[id]));
    setView(`${viewKey}.${id}`, state[id]);
    onChange();
  });
  return state;
}

/** Performance index corrected for deposits (time-weighted return): each step's return is
    (value − money deposited since the previous point) ÷ previous value. A deposit is neither a gain nor a loss.
    Returns [{time, value}] where value is the index (×100); ratios of it are the real performance. */
export function adjustForDeposits(series, deposits) {
  const points = (series || []).filter(point => Number.isFinite(point.value));
  const flows = (deposits || []).filter(item => Number.isFinite(item.amount) && item.amount).sort((a, b) => a.time - b.time);
  if (!flows.length || !points.length) return points;
  const result = [{ time: points[0].time, value: 100 }];
  let flowIndex = 0;
  while (flowIndex < flows.length && flows[flowIndex].time <= points[0].time) flowIndex++;
  for (let i = 1; i < points.length; i++) {
    let flow = 0;
    while (flowIndex < flows.length && flows[flowIndex].time <= points[i].time) flow += flows[flowIndex++].amount;
    const previous = points[i - 1].value;
    const step = previous > 0 ? (points[i].value - flow) / previous : 1;
    result.push({ time: points[i].time, value: result[i - 1].value * (Number.isFinite(step) && step > 0 ? step : 1) });
  }
  return result;
}

/** Deposits made strictly after start and up to end. */
export function depositsBetween(deposits, start, end) {
  return (deposits || []).reduce((sum, item) => sum + (item.time > start && item.time <= end && Number.isFinite(item.amount) ? item.amount : 0), 0);
}

/** Cumulated deposits as a step line between start and end: [{time, value}] (empty when nothing was deposited). */
export function depositSteps(deposits, start, end) {
  const sorted = (deposits || []).filter(item => Number.isFinite(item.amount)).sort((a, b) => a.time - b.time);
  if (!sorted.length || end < sorted[0].time) return [];
  let total = 0;
  const points = [];
  for (const item of sorted) {
    if (item.time <= start) { total += item.amount; continue; }
    if (item.time > end) break;
    if (!points.length) points.push({ time: start, value: total });
    points.push({ time: item.time, value: total });
    total += item.amount;
    points.push({ time: item.time, value: total });
  }
  if (!points.length) points.push({ time: Math.max(start, sorted[0].time), value: total });
  points.push({ time: end, value: total });
  return points;
}

export function mountPortfolioPerformance(container, {
  fractionDigits = 0,
  resetId = 'resetGraphButton',
  emptyMessage = 'Importez un CSV pour commencer le suivi',
  viewKey = `${page}.value`
} = {}) {
  const euro = new Intl.NumberFormat((globalThis.LOCALE||'fr-FR'), { style: 'currency', currency: 'EUR', maximumFractionDigits: fractionDigits });
  const signedEuro = value => Number.isFinite(value) ? `${value >= 0 ? '+' : '−'}${euro.format(Math.abs(value))}` : '—';
  const percent = value => Number.isFinite(value) ? `${value >= 0 ? '+' : ''}${decimal.format(value)} %` : '—';
  let selected = getView(`${viewKey}.range`, '1d', periods); // the period the user left this chart on
  let observations = [], deposits = [];

  container.innerHTML = `
    <div class="card-topline"><span class="card-label">DASHBOARD</span></div>
    <div class="hero-value" id="totalValue">—</div>
    <div class="performance-line">
      <span id="rangeGain" class="gain-pill">—</span><span id="rangePercent" class="gain-percent">—</span>
      <span class="period-label" id="periodLabel">sur 1 jour</span>
    </div>
    <div class="latent-summary total-summary">
      <span>Plus-value totale</span><strong id="totalGain">—</strong><small id="totalGainPercent">—</small>
      <span class="gain-detail">latente <b id="latentGain">—</b> <i id="latentPercent">—</i> · réalisée <b id="realizedGain">—</b></span>
    </div>
    <div class="latent-summary deposit-summary">
      <span>Versements</span><strong id="depositTotal">—</strong>
    </div>
    <div class="value-options"></div>
    <div class="chart-wrap">
      <svg id="mainChart" role="img" aria-label="Évolution du portefeuille"></svg>
      <div id="chartTooltip" class="chart-tooltip" hidden><strong></strong><span></span></div>
    </div>
    <div class="range-tabs" id="rangeTabs" role="group" aria-label="Période">
      ${Object.entries(periods).map(([key, [label]]) =>
        `<button type="button" data-range="${key}" aria-pressed="${key === selected}" class="${key === selected ? 'active' : ''}">${label}</button>`
      ).join('')}
    </div>
    <div class="chart-actions"><button type="button" class="soft-button" disabled>RESET graph</button></div>`;
  const find = id => container.querySelector('#' + id);
  const svg = find('mainChart');
  const tooltip = find('chartTooltip');
  const tabs = find('rangeTabs');
  const reset = container.querySelector('.chart-actions button');
  const options = chartOptions(container.querySelector('.value-options'), `${viewKey}.options`, [
    { id: 'high', label: 'Plus haut' }, { id: 'low', label: 'Plus bas' }, { id: 'deposits', label: 'Versements' }], () => draw());
  reset.id = resetId;

  function draw() {
    if (!svg.clientWidth || !svg.clientHeight) return;
    tooltip.hidden = true;
    const [, label, duration] = periods[selected];
    const now = new Date();
    const start = duration === 'ytd' ? new Date(now.getFullYear(), 0, 1).getTime() : now.getTime() - duration;
    const points = observations.filter(point => point.time >= start && Number.isFinite(point.value));
    // Gain of the period without the money deposited meanwhile; % from the deposit-corrected index.
    const first = points[0]?.value || 0;
    const gain = points.length > 1 ? (points.at(-1).value - first) - depositsBetween(deposits, points[0].time, points.at(-1).time) : 0;
    const index = adjustForDeposits(observations, deposits).filter(point => point.time >= start);
    const rate = index.length > 1 && index[0].value ? (index.at(-1).value / index[0].value - 1) * 100 : 0;
    const gainText = find('rangeGain'), rateText = find('rangePercent');
    gainText.textContent = points.length > 1 ? signedEuro(gain) : euro.format(0);
    rateText.textContent = percent(rate);
    gainText.classList.toggle('loss', gain < 0);
    rateText.classList.toggle('loss', gain < 0);
    find('periodLabel').textContent = label;
    const w = svg.clientWidth, h = svg.clientHeight;
    svg.setAttribute('viewBox', `0 0 ${w} ${h}`);
    if (points.length < 2) {
      svg.innerHTML = points.length
        ? `<line x1="30" y1="${h / 2}" x2="${w - 30}" y2="${h / 2}" stroke="${cv('--line')}" stroke-dasharray="4 5"/><circle cx="${w / 2}" cy="${h / 2}" r="5" fill="#e89d4c"/>`
        : '';
      const note = document.createElementNS(svg.namespaceURI, 'text');
      note.setAttribute('x', w / 2);
      note.setAttribute('y', h / 2 + (points.length ? 28 : 0));
      note.setAttribute('text-anchor', 'middle');
      note.setAttribute('font-size', w < 420 ? 9 : 12);
      note.setAttribute('fill', cv('--muted'));
      note.textContent = points.length ? 'Le suivi commence avec la première valeur enregistrée' : emptyMessage;
      svg.append(note);
      return;
    }
    const pad = {t: 18, r: 8, b: 25, l: 64};
    // The blue line of cumulated deposits, so the gap between value and money put in shows.
    const steps = options.deposits ? depositSteps(deposits, points[0].time, points.at(-1).time) : [];
    let min = Infinity, max = -Infinity;
    for (const point of [...points, ...steps]) {
      min = Math.min(min, point.value);
      max = Math.max(max, point.value);
    }
    const spread = Math.max(max - min, Math.abs(max) * .002, 1); // a flat line stays readable
    const lo = min - spread * .12, hi = max + spread * .12;
    // Points are placed at their real time, so hours of a 1D view read correctly on the axis.
    const t0 = points[0].time, t1 = points.at(-1).time;
    const xt = time => pad.l + (t1 > t0 ? (time - t0) / (t1 - t0) : .5) * (w - pad.l - pad.r);
    const x = i => xt(points[i].time);
    const y = v => pad.t + (hi - v) / (hi - lo) * (h - pad.t - pad.b);
    const path = points.map((point, i) => `${x(i)},${y(point.value)}`).join(' ');
    const area = `${x(0)},${h - pad.b} ${path} ${x(points.length - 1)},${h - pad.b}`;
    // Compact labels (26,1 k €) only when they stay distinct; otherwise full euros.
    const fine = new Intl.NumberFormat(LOCALE_, { maximumFractionDigits: hi - lo < 30 ? 2 : 0 });
    const axisValue = value => hi - lo >= Math.abs(hi) * .03 ? `${compact.format(value)} €` : `${fine.format(value)} €`;
    const grid = Array.from({length: 4}, (_, i) => {
      const yy = pad.t + i * (h - pad.t - pad.b) / 3;
      return `<line x1="${pad.l}" y1="${yy}" x2="${w - pad.r}" y2="${yy}" stroke="${cv('--line')}" stroke-dasharray="4 5"/><text x="${pad.l - 10}" y="${yy + 4}" text-anchor="end" fill="${cv('--muted')}" font-size="10">${axisValue(hi - i * (hi - lo) / 3)}</text>`;
    }).join('');
    const { ticks, format } = timeTicks(t0, t1, w < 500 ? 4 : 7);
    const dates = ticks.map(time => {
      const xx = xt(time), align = xx < pad.l + 20 ? 'start' : xx > w - pad.r - 20 ? 'end' : 'middle';
      return `<line x1="${xx}" x2="${xx}" y1="${h - pad.b}" y2="${h - pad.b + 4}" stroke="${cv('--line')}"/><text x="${xx}" y="${h - 4}" text-anchor="${align}" fill="${cv('--muted')}" font-size="10">${tickLabel(time, format)}</text>`;
    }).join('');
    // Highest and lowest value of the period, with a dotted guide line.
    let high = 0, low = 0;
    points.forEach((point, i) => { if (point.value > points[high].value) high = i; if (point.value < points[low].value) low = i; });
    const shown = [[high, 'var(--green-ink, #2f7a58)', 'Plus haut', true, options.high], [low, 'var(--red-ink, #c0453b)', 'Plus bas', false, options.low]].filter(mark => mark[4]);
    const marks = high === low ? '' : shown.map(([i, color, name, above]) => {
      const px = x(i), py = y(points[i].value), anchor = px > w - pad.r - 110 ? 'end' : px < pad.l + 110 ? 'start' : 'middle';
      return `<line x1="${pad.l}" x2="${w - pad.r}" y1="${py}" y2="${py}" stroke="${color}" stroke-width="1" stroke-dasharray="2 4" opacity=".75"/><circle cx="${px}" cy="${py}" r="4" fill="${color}" stroke="${cv('--paper')}" stroke-width="2"/><text x="${px}" y="${above ? py - 9 : py + 17}" text-anchor="${anchor}" fill="${color}" font-size="11" font-weight="700"><tspan>${name}</tspan> ${euro.format(points[i].value)}</text>`;
    }).join('');
    svg.innerHTML = `
      <defs><linearGradient id="portfolioChartArea" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#eaa65b" stop-opacity=".24"/><stop offset="1" stop-color="#eaa65b" stop-opacity="0"/></linearGradient></defs>
      ${grid}<polygon points="${area}" fill="url(#portfolioChartArea)"/>
      <polyline points="${path}" fill="none" stroke="#e89d4c" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/>${marks}
      ${steps.length ? `<polyline points="${steps.map(point => `${xt(point.time)},${y(point.value)}`).join(' ')}" fill="none" stroke="${DEPOSIT_COLOR}" stroke-width="2" stroke-dasharray="6 4"/>` : ''}
      <line id="hoverLine" visibility="hidden" y1="${pad.t}" y2="${h - pad.b}" stroke="#d59c59" stroke-dasharray="3 3"/>
      <circle id="hoverDot" visibility="hidden" r="4" fill="#e89d4c" stroke="${cv('--paper')}" stroke-width="2"/>
      ${dates}<rect id="chartHit" x="${pad.l}" y="${pad.t}" width="${w - pad.l - pad.r}" height="${h - pad.t - pad.b}" fill="transparent"/>`;
    const line = find('hoverLine'), dot = find('hoverDot'), hit = find('chartHit');
    hit.addEventListener('pointermove', event => {
      const box = svg.getBoundingClientRect();
      const position = ((event.clientX - box.left) / box.width * w - pad.l) / (w - pad.l - pad.r);
      const time = t0 + Math.max(0, Math.min(1, position)) * (t1 - t0);
      let i = points.findIndex(point => point.time >= time);
      if (i < 0) i = points.length - 1;
      else if (i > 0 && time - points[i - 1].time < points[i].time - time) i -= 1;
      const px = x(i), py = y(points[i].value);
      line.setAttribute('x1', px);
      line.setAttribute('x2', px);
      dot.setAttribute('cx', px);
      dot.setAttribute('cy', py);
      line.setAttribute('visibility', 'visible');
      dot.setAttribute('visibility', 'visible');
      tooltip.style.left = `${px / w * 100}%`;
      tooltip.style.top = `${py / h * 100}%`;
      tooltip.firstElementChild.textContent = euro.format(points[i].value);
      tooltip.lastElementChild.textContent = tooltipDate.format(points[i].time);
      tooltip.hidden = false;
    });
    hit.addEventListener('pointerleave', () => {
      line.setAttribute('visibility', 'hidden');
      dot.setAttribute('visibility', 'hidden');
      tooltip.hidden = true;
    });
  }

  tabs.addEventListener('click', event => {
    const button = event.target.closest('button[data-range]');
    if (!button) return;
    selected = button.dataset.range;
    setView(`${viewKey}.range`, selected);
    for (const tab of tabs.querySelectorAll('button')) {
      tab.classList.toggle('active', tab === button);
      tab.setAttribute('aria-pressed', String(tab === button));
    }
    draw();
  });
  new ResizeObserver(draw).observe(svg);

  return {
    update({series = [], value, latentGain, latentGainPercent, deposits: depositList = [], depositTotal = 0}) {
      observations = series;
      deposits = depositList;
      find('depositTotal').textContent = euro.format(depositTotal || 0);
      find('totalValue').textContent = Number.isFinite(value) ? euro.format(value) : '—';
      // Total gain = value − deposits; latent = open positions against their cost; realised = the rest
      // (sales, dividends, fees). Without recorded deposits only the latent gain is known.
      const known = depositTotal > 0 && Number.isFinite(value);
      const total = known ? value - depositTotal : latentGain;
      const tone = (node, amount) => { node.classList.toggle('positive', amount >= 0); node.classList.toggle('negative', amount < 0); };
      find('totalGain').textContent = signedEuro(total);
      find('totalGainPercent').textContent = known ? percent(total / depositTotal * 100) : percent(latentGainPercent);
      tone(find('totalGain'), total); tone(find('totalGainPercent'), total);
      find('latentGain').textContent = signedEuro(latentGain);
      find('latentPercent').textContent = `(${percent(latentGainPercent)})`;
      tone(find('latentGain'), latentGain); tone(find('latentPercent'), latentGain);
      const realized = known ? total - latentGain : NaN;
      find('realizedGain').textContent = known ? signedEuro(realized) : '—';
      tone(find('realizedGain'), realized);
      draw();
    }
  };
}
