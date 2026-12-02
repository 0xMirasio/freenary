const $ = selector => document.querySelector(selector);
const canvas = $('#marketCanvas');
const ctx = canvas.getContext('2d');
const hour = 3600_000;
const compact = new Intl.NumberFormat('fr-FR', { notation: 'compact', maximumFractionDigits: 2 });
const decimal = new Intl.NumberFormat('fr-FR', { maximumFractionDigits: 4 });
const percentage = new Intl.NumberFormat('fr-FR', { style: 'percent', maximumFractionDigits: 2, signDisplay: 'always' });
const colors = { up: '#16866a', down: '#d34d55', pre: '#8a66c7', post: '#b67c28' };
let instruments = [];
let selected = '';
let period = '1d';
let data;
let view = { start: 0, end: 0 };
let plot;
let cursor = null;
let drag = null;
let measure = [];
let measureEnabled = false;
let line = false;
let volume = true;
let extended = true;
let request = 0;

async function api(path, body) {
  const options = body ? { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) } : {};
  const response = await fetch(path, options);
  if (response.status === 401) location.replace('/auth.html');
  const result = await response.json();
  if (!response.ok) throw new Error(result.error || 'Données indisponibles.');
  return result;
}

const money = (value, currency) => Number.isFinite(value) ? `${decimal.format(value)} ${currency || ''}`.trim() : '—';
const pointDate = (time, dateOnly = false) => new Date(time * 1000).toLocaleString('fr-FR', {
  dateStyle: dateOnly ? 'short' : 'medium', ...(!dateOnly ? {timeStyle:'short'} : {}),
  ...(data?.timezone ? {timeZone:data.timezone} : {})
});

function element(tag, content, cls) {
  const node = document.createElement(tag);
  if (content != null) node.textContent = content;
  if (cls) node.className = cls;
  return node;
}

function renderWatchlist() {
  const list = $('#marketWatch');
  list.replaceChildren();
  for (const item of instruments) {
    const row = element('li');
    const button = element('button', null, 'market-instrument');
    button.type = 'button';
    button.setAttribute('aria-current', String(item.identifier === selected));
    const label = element('span');
    label.append(element('strong', item.symbol || item.identifier),
      element('small', item.name && item.name !== item.identifier ? item.name : item.identifier),
      element('small', [item.symbol && item.symbol !== item.identifier ? item.identifier : '', ...item.sources].filter(Boolean).join(' · ')));
    button.append(label, element('small', money(item.price, item.currency)));
    button.addEventListener('click', () => select(item.identifier));
    row.append(button);
    if (item.sources.includes('Suivi')) {
      const remove = element('button', '×', 'market-remove');
      remove.type = 'button';
      remove.setAttribute('aria-label', `Retirer ${item.identifier} du suivi manuel`);
      remove.addEventListener('click', async () => {
        remove.disabled = true;
        try {
          await api('/api/trading/watchlist', { identifier: item.identifier, remove: true });
          await loadWatchlist();
        } catch (error) {
          $('#watchStatus').textContent = error.message;
          remove.disabled = false;
        }
      });
      row.append(remove);
    }
    list.append(row);
  }
  if (!instruments.length) list.append(element('li', 'Aucun instrument suivi.'));
}

async function loadWatchlist(preferred = selected) {
  ({ instruments } = await api('/api/trading'));
  const next = instruments.find(item => item.identifier === preferred) || instruments[0];
  if (next) await select(next.identifier, next.identifier === selected);
  else {
    request++;
    selected = '';
    data = undefined;
    $('#marketName').textContent = 'Sélectionnez un instrument';
    $('#marketSymbol').textContent = '';
    $('#marketStatus').textContent = 'Ajoutez un instrument pour afficher son historique.';
    renderHeader();
    draw();
  }
  renderWatchlist();
}

function chartBars() {
  return (data?.bars || []).filter(bar => extended || !bar[6]);
}

function resetView() {
  view = { start: 0, end: chartBars().length };
  cursor = null;
}

async function select(identifier, preserveView = false) {
  const current = ++request;
  const item = instruments.find(instrument => instrument.identifier === identifier);
  selected = identifier;
  renderWatchlist();
  $('#marketName').textContent = item?.name || identifier;
  $('#marketSymbol').textContent = identifier;
  if (!preserveView) {
    data = undefined;
    measure = [];
    resetView();
    renderHeader();
    draw();
  }
  $('#marketStatus').textContent = preserveView && data?.bars?.length ? '' : 'Chargement des cotations…';
  try {
    const query = new URLSearchParams({ identifier, period, extended: extended ? "1" : "0" });
    const result = await api('/api/trading/history?' + query);
    if (current !== request) return;
    const wasFull = view.start === 0 && view.end === chartBars().length;
    data = result;
    if (!preserveView || wasFull || view.end > chartBars().length) resetView();
    $('#marketStatus').textContent = result.bars.length ? '' : 'Historique indisponible pour cette période et cet instrument.';
    if (item && result.interval === '1h' && result.symbol) {
      Object.assign(item, { symbol: result.symbol, name: result.name, price: result.price, currency: result.currency });
    }
    renderHeader();
    renderWatchlist();
    draw();
  } catch (error) {
    if (current === request) $('#marketStatus').textContent = error.message;
  }
}

function renderHeader() {
  if (data?.name) $('#marketName').textContent = data.name;
  if (data?.symbol) $('#marketSymbol').textContent = [data.symbol, selected !== data.symbol ? selected : ''].filter(Boolean).join(' · ');
  $('#marketPrice').textContent = data?.price == null ? '' : money(data.price, data.currency);
  $('#marketTimestamp').textContent = data?.asOf ? `Cours régulier · ${pointDate(data.asOf)}` : '';
  const hasExtended = data?.hasExtended;
  $('#marketExtended').hidden = !hasExtended;
  const notes = [];
  if (data?.bars?.length) {
    notes.push(data.interval === '1h' ? 'Bougies horaires · dernière séance disponible' : 'Bougies journalières');
    if (data.stale) notes.push('Historique en cache');
    if (hasExtended && extended) notes.push('Violet : prémarché · ocre : postmarché');
    if (data.timezone) notes.push(data.timezone);
  }
  $('#marketResolution').textContent = notes.join(' · ');
  renderMeasure();
}

function renderMeasure() {
  const result = $('#marketMeasureResult');
  result.hidden = !measureEnabled;
  if (!measureEnabled) return;
  if (measure.length < 2) {
    result.textContent = measure.length ? 'Choisissez le niveau de sortie.' : 'Cliquez sur le niveau d’entrée, puis sur celui de sortie.';
    return;
  }
  const [entry, exit] = measure;
  const short = $('#marketSide').value === 'short';
  const difference = (exit.price - entry.price) * (short ? -1 : 1);
  result.textContent = `${short ? 'Short' : 'Long'} ${percentage.format(difference / entry.price)} · ${money(difference, data.currency)} / part · ${money(entry.price, data.currency)} → ${money(exit.price, data.currency)} · hors frais`;
}

function setViewport(start, end) {
  const total = chartBars().length;
  const count = Math.min(total, Math.max(Math.min(total, 4), end - start));
  start = Math.max(0, Math.min(total - count, start));
  view = { start, end: start + count };
  cursor = null;
  draw();
}

function zoom(factor, anchor = 0.5) {
  const old = view.end - view.start;
  const count = Math.min(chartBars().length, Math.max(4, Math.round(old * factor)));
  const start = Math.round(view.start + (old - count) * anchor);
  setViewport(start, start + count);
}

function groupForPixels(bars, step) {
  if (step === 1) return bars;
  const groups = [];
  for (let i = 0; i < bars.length; i += step) {
    const batch = bars.slice(i, i + step);
    const quantities = batch.filter(bar => bar[5] != null);
    groups.push([batch[0][0], batch[0][1], Math.max(...batch.map(bar => bar[2])),
      Math.min(...batch.map(bar => bar[3])), batch.at(-1)[4],
      quantities.length ? quantities.reduce((sum, bar) => sum + bar[5], 0) : null, null]);
  }
  return groups;
}

function draw() {
  const width = canvas.clientWidth;
  const height = canvas.clientHeight;
  const dpr = window.devicePixelRatio || 1;
  canvas.width = width * dpr;
  canvas.height = height * dpr;
  ctx.scale(dpr, dpr);
  plot = null;
  const visible = chartBars().slice(view.start, view.end);
  if (!visible.length || width <= 95) {
    $('#marketReadout').textContent = '';
    return;
  }
  const left = 5, right = width - 72, top = 14, bottom = height - 33;
  const pricesBottom = volume ? bottom - 58 : bottom;
  const low = Math.min(...visible.map(bar => bar[3]));
  const high = Math.max(...visible.map(bar => bar[2]));
  const margin = Math.max((high - low) * 0.08, Math.abs(high) * 0.001, 0.0001);
  const min = low - margin, max = high + margin;
  const y = value => pricesBottom - (value - min) / (max - min) * (pricesBottom - top);
  const span = (right - left) / visible.length;
  const x = index => left + (index + 0.5) * span;
  const stride = Math.max(1, Math.ceil(visible.length / ((right - left) / 3)));
  const bars = groupForPixels(visible, stride);
  const xGroup = index => left + (index * stride + Math.min(stride, visible.length - index * stride) / 2) * span;
  const maxVolume = Math.max(1, ...bars.map(bar => bar[5] || 0));
  plot = { left, right, top, pricesBottom, bottom, visible, span, x, y, min, max };

  ctx.font = '11px system-ui';
  ctx.textBaseline = 'middle';
  for (let i = 0; i <= 5; i++) {
    const price = max - (max - min) * i / 5;
    const yy = y(price);
    stroke(left, yy, right, yy, '#e6e9e3');
    ctx.fillStyle = '#526258';
    ctx.fillText(decimal.format(price), right + 7, yy);
  }

  for (let i = 0; i < bars.length; i++) {
    const bar = bars[i], xx = xGroup(i);
    const color = colors[bar[6] || (bar[4] >= bar[1] ? 'up' : 'down')];
    const thickness = Math.min(20, Math.max(1, span * stride * 0.64));
    if (bar[6]) {
      ctx.globalAlpha = 0.10;
      ctx.fillStyle = color;
      ctx.fillRect(xx - span/2, top, span, bottom - top);
      ctx.globalAlpha = 1;
    }
    if (line) {
      if (i) stroke(xGroup(i-1), y(bars[i-1][4]), xx, y(bar[4]), bar[6] ? color : '#296f5e', 1.6);
      if (bars.length === 1) {
        ctx.fillStyle = color;
        ctx.fillRect(xx-3, y(bar[4])-3, 6, 6);
      }
    } else {
      stroke(xx, y(bar[2]), xx, y(bar[3]), color);
      ctx.fillStyle = color;
      ctx.fillRect(xx - thickness / 2, Math.min(y(bar[1]), y(bar[4])), thickness, Math.max(1, Math.abs(y(bar[1]) - y(bar[4]))));
    }
    if (volume && bar[5] != null) {
      const volumeHeight = 46 * bar[5] / maxVolume;
      ctx.globalAlpha = 0.46;
      ctx.fillStyle = color;
      ctx.fillRect(xx - thickness/2, bottom - volumeHeight, thickness, volumeHeight);
      ctx.globalAlpha = 1;
    }
  }

  const labels = Math.max(1, Math.min(visible.length, Math.floor((right-left)/92)));
  for (let i = 0; i < labels; i++) {
    const index = Math.floor((i + 0.5) * visible.length / labels);
    const time = new Date(visible[index][0] * 1000);
    const label = time.toLocaleString('fr-FR', {
      ...(data.interval === '1h' ? {hour:'2-digit', minute:'2-digit'} : {month:'short', year:'2-digit'}),
      timeZone: data.timezone || 'UTC'
    });
    ctx.fillStyle = '#526258';
    ctx.fillText(label, x(index) - ctx.measureText(label).width / 2, bottom + 14);
  }
  drawMeasurement();
  if (cursor != null && visible[cursor]) {
    const xx = x(cursor);
    ctx.setLineDash([4, 4]);
    stroke(xx, top, xx, bottom, '#657d70');
    stroke(left, y(visible[cursor][4]), right, y(visible[cursor][4]), '#657d70');
    ctx.setLineDash([]);
  }
  const bar = visible[cursor ?? visible.length - 1];
  const phase = bar[6] === 'pre' ? ' · Prémarché' : bar[6] === 'post' ? ' · Postmarché' : '';
  $('#marketReadout').textContent = `${pointDate(bar[0], data.interval === '1d')}${phase} · O ${decimal.format(bar[1])} · H ${decimal.format(bar[2])} · B ${decimal.format(bar[3])} · C ${decimal.format(bar[4])} · Vol. ${bar[5] == null ? '—' : compact.format(bar[5])}`;
}

function stroke(x1, y1, x2, y2, color, size = 1) {
  ctx.strokeStyle = color;
  ctx.lineWidth = size;
  ctx.beginPath();
  ctx.moveTo(x1, y1);
  ctx.lineTo(x2, y2);
  ctx.stroke();
}

function drawMeasurement() {
  if (!measureEnabled || !measure.length) return;
  const points = measure.map(point => {
    const index = plot.visible.findIndex(bar => bar[0] === point.time);
    return index < 0 ? null : [plot.x(index), plot.y(point.price)];
  });
  ctx.save();
  ctx.beginPath();
  ctx.rect(plot.left, plot.top, plot.right - plot.left, plot.pricesBottom - plot.top);
  ctx.clip();
  if (points.length === 2 && points.every(Boolean)) stroke(...points[0], ...points[1], '#355d9a', 2);
  ctx.fillStyle = '#355d9a';
  for (const point of points.filter(Boolean)) {
    ctx.beginPath();
    ctx.arc(...point, 4, 0, 2 * Math.PI);
    ctx.fill();
  }
  ctx.restore();
}

function hit(event) {
  if (!plot) return null;
  const bounds = canvas.getBoundingClientRect();
  const x = event.clientX - bounds.left, y = event.clientY - bounds.top;
  if (x < plot.left || x > plot.right || y < plot.top || y > plot.bottom) return null;
  const index = Math.min(plot.visible.length - 1, Math.floor((x - plot.left) / plot.span));
  const price = plot.max - (y - plot.top) / (plot.pricesBottom - plot.top) * (plot.max - plot.min);
  return { index, price, priceArea: y <= plot.pricesBottom };
}

function addMeasure(index, price) {
  if (!Number.isFinite(price) || price <= 0) return;
  if (measure.length === 2) measure = [];
  measure.push({ time: plot.visible[index][0], price });
  renderMeasure();
  draw();
}

canvas.addEventListener('pointermove', event => {
  if (drag && !measureEnabled) {
    const move = Math.round((drag.x - event.clientX) / drag.span);
    if (move) setViewport(drag.start + move, drag.end + move);
  } else {
    const index = hit(event)?.index ?? null;
    if (cursor !== index) { cursor = index; draw(); }
  }
});
canvas.addEventListener('pointerdown', event => {
  const point = hit(event);
  if (!point) return;
  if (measureEnabled) {
    if (point.priceArea) addMeasure(point.index, point.price);
  } else {
    drag = { x: event.clientX, span: plot.span, ...view };
    canvas.setPointerCapture(event.pointerId);
  }
});
for (const event of ['pointerup', 'pointercancel', 'lostpointercapture']) canvas.addEventListener(event, () => { drag = null; });
canvas.addEventListener('pointerleave', () => { cursor = null; draw(); });
canvas.addEventListener('wheel', event => {
  if (!plot || !event.ctrlKey && !event.metaKey) return;
  event.preventDefault();
  const anchor = (hit(event)?.index ?? plot.visible.length/2) / plot.visible.length;
  zoom(event.deltaY < 0 ? 0.75 : 1.35, anchor);
}, { passive:false });
canvas.addEventListener('keydown', event => {
  if (event.key === 'Escape' && measureEnabled) { $('#marketMeasure').click(); return; }
  if (!plot) return;
  if (event.key === 'Enter' && measureEnabled) {
    const index = cursor ?? plot.visible.length-1;
    addMeasure(index, plot.visible[index][4]);
  }
  if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
    event.preventDefault();
    cursor = Math.max(0, Math.min(plot.visible.length-1, (cursor ?? plot.visible.length-1) + (event.key === 'ArrowLeft' ? -1 : 1)));
    draw();
  }
});

$('#marketPeriods').addEventListener('click', event => {
  const button = event.target.closest('[data-period]');
  if (!button) return;
  period = button.dataset.period;
  for (const option of $('#marketPeriods').querySelectorAll('button')) option.setAttribute('aria-pressed', String(option === button));
  if (selected) select(selected);
});
$('#marketStyle').addEventListener('click', event => {
  line = !line; event.currentTarget.setAttribute('aria-pressed', String(line)); draw();
});
$('#marketVolume').addEventListener('click', event => {
  volume = !volume; event.currentTarget.setAttribute('aria-pressed', String(volume)); draw();
});
$('#marketExtended').addEventListener('click', event => {
  extended = !extended;
  event.currentTarget.setAttribute('aria-pressed', String(extended));
  if (selected) select(selected);
});
$('#marketMeasure').addEventListener('click', event => {
  measureEnabled = !measureEnabled;
  measure = [];
  event.currentTarget.setAttribute('aria-pressed', String(measureEnabled));
  $('#marketSideLabel').hidden = !measureEnabled;
  canvas.style.cursor = measureEnabled ? 'crosshair' : '';
  renderMeasure(); draw();
});
$('#marketSide').addEventListener('change', renderMeasure);
$('#marketZoomIn').addEventListener('click', () => zoom(0.7));
$('#marketZoomOut').addEventListener('click', () => zoom(1.43));
$('#marketReset').addEventListener('click', () => { resetView(); draw(); });

$('#watchForm').addEventListener('submit', async event => {
  event.preventDefault();
  const form = event.currentTarget;
  const button = form.querySelector('button');
  button.disabled = true;
  $('#watchStatus').textContent = '';
  try {
    const result = await api('/api/trading/watchlist', { identifier: form.elements.identifier.value });
    form.reset();
    await loadWatchlist(result.identifier);
  } catch (error) {
    $('#watchStatus').textContent = error.message;
  } finally { button.disabled = false; }
});

$('#tradingAccount').addEventListener('click', async () => {
  await api('/api/auth/logout', {});
  location.replace('/auth.html');
});
new ResizeObserver(draw).observe(canvas);
async function refresh() {
  try { await loadWatchlist(); }
  catch (error) { $('#marketStatus').textContent = error.message; }
}
api('/api/auth/me').then(({user}) => {
  $('#tradingAccount').textContent = user.name.split(/\s+/).map(part => part[0]).join('').slice(0,2).toUpperCase();
  refresh();
}).catch(error => { $('#marketStatus').textContent = error.message; });
setInterval(refresh, hour);
