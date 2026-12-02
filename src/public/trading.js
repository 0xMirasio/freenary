import {
  CandlestickSeries, ColorType, CrosshairMode, TickMarkType, createChart
} from './vendor/lightweight-charts-5.2.0.mjs';

const $ = selector => document.querySelector(selector);
const chartHost = $('#marketCanvas');
const decimal = new Intl.NumberFormat('fr-FR', { maximumFractionDigits: 4 });
const signed = new Intl.NumberFormat('fr-FR', { maximumFractionDigits: 4, signDisplay: 'exceptZero' });
const percent = new Intl.NumberFormat('fr-FR', { maximumFractionDigits: 2, signDisplay: 'exceptZero' });
const palette = {
  up: '#16886d', down: '#d34c5b', pre: '#8763bd', post: '#b4782c'
};
let instruments = [];
let selected = '';
let period = '1h';
let data;
let extended = true;
let chartRequest = 0;
let listRequest = 0;
let measureActive = false;
let candles = [];
let keyboardIndex = null;

const chart = createChart(chartHost, {
  autoSize: true,
  layout: {
    background: { type: ColorType.Solid, color: '#ffffff' },
    textColor: '#4d6257', fontSize: 11, attributionLogo: false
  },
  grid: { vertLines: { color: '#edf2ed' }, horzLines: { color: '#edf2ed' } },
  crosshair: {
    mode: CrosshairMode.Normal,
    vertLine: { color: '#718a7d', labelBackgroundColor: '#3e5a4d' },
    horzLine: { color: '#718a7d', labelBackgroundColor: '#3e5a4d' }
  },
  rightPriceScale: { borderColor: '#e1e9e1', minimumWidth: 65, scaleMargins: { top: 0.13, bottom: 0.09 } },
  timeScale: {
    borderColor: '#e1e9e1', timeVisible: true, secondsVisible: false,
    barSpacing: 10, minBarSpacing: 0.02, rightOffset: 3,
    lockVisibleTimeRangeOnResize: true, tickMarkFormatter: formatTick
  },
  localization: { locale: 'fr-FR', timeFormatter: time => formatTime(time, true) },
  handleScroll: { mouseWheel: true, pressedMouseMove: true, horzTouchDrag: true, vertTouchDrag: false },
  handleScale: {
    axisPressedMouseMove: { time: true, price: true },
    axisDoubleClickReset: { time: true, price: true },
    mouseWheel: true, pinch: true
  }
});

const series = chart.addSeries(CandlestickSeries, {
  upColor: palette.up, downColor: palette.down,
  borderVisible: false, wickUpColor: palette.up, wickDownColor: palette.down
});

const money = (value, currency) => Number.isFinite(value) ? `${decimal.format(value)} ${currency || ''}`.trim() : '—';
const signedText = value => Number.isFinite(value) ? signed.format(value) : '—';
const percentText = value => Number.isFinite(value) ? `${percent.format(value)} %` : '—';
const direction = value => value > 0 ? 'market-up' : value < 0 ? 'market-down' : '';

function exchangeDate(time, options) {
  const date = new Date(Number(time) * 1000);
  try {
    return date.toLocaleString('fr-FR', { ...options, timeZone: data?.timezone || 'UTC' });
  } catch {
    return date.toLocaleString('fr-FR', { ...options, timeZone: 'UTC' });
  }
}
function formatTime(time, full = false) {
  return exchangeDate(time, {
    dateStyle: full ? 'medium' : 'short',
    ...(data?.interval === '1h' ? { timeStyle: 'short' } : {})
  });
}
function formatTick(time, type) {
  const options = {
    [TickMarkType.Year]: { year: 'numeric' },
    [TickMarkType.Month]: { month: 'short' },
    [TickMarkType.DayOfMonth]: { day: 'numeric', month: 'short' },
    [TickMarkType.Time]: { hour: '2-digit', minute: '2-digit' },
    [TickMarkType.TimeWithSeconds]: { hour: '2-digit', minute: '2-digit' }
  };
  return exchangeDate(time, options[type] || { dateStyle: 'short' });
}

async function api(path, body) {
  const options = body ? { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) } : {};
  const response = await fetch(path, options);
  if (response.status === 401) location.replace('/auth.html');
  const result = await response.json();
  if (!response.ok) throw new Error(result.error || 'Données indisponibles.');
  return result;
}

function el(tag, text, cls) {
  const node = document.createElement(tag);
  if (text != null) node.textContent = text;
  if (cls) node.className = cls;
  return node;
}

function logo(item, container = el('span', null, 'market-logo')) {
  const symbol = item.symbol || item.identifier;
  const previous = container.dataset.identifier;
  container.dataset.identifier = item.identifier;
  if (previous === item.identifier && container.querySelector('img')) return container;
  container.replaceChildren(document.createTextNode(symbol.slice(0, 3)));
  const img = el('img');
  img.alt = '';
  img.loading = 'lazy';
  img.addEventListener('error', () => img.remove(), { once: true });
  img.src = '/icons/' + encodeURIComponent(item.identifier) + '.png';
  container.append(img);
  return container;
}

function renderWatchlist() {
  const list = $('#marketWatch');
  const scroll = list.closest('.watch-scroll');
  const scrollPosition = scroll.scrollTop;
  const focused = document.activeElement?.dataset.instrument;
  list.replaceChildren();
  for (const item of instruments) {
    const row = el('tr');
    const active = item.identifier === selected;
    if (active) row.classList.add('market-selected');
    const button = el('button', null, 'watch-instrument');
    button.type = 'button';
    button.dataset.instrument = item.identifier;
    button.setAttribute('aria-current', String(active));
    button.title = [item.name, item.identifier, ...item.sources].filter(Boolean).join(' · ');
    const identity = el('span');
    const symbol = item.symbol || item.identifier;
    const detail = item.name && item.name !== symbol ? item.name : item.identifier;
    identity.append(el('strong', symbol), el('small', detail));
    button.append(logo(item), identity);
    button.addEventListener('click', () => select(item.identifier));
    const first = el('td');
    first.append(button);
    const price = el('td', Number.isFinite(item.price) ? decimal.format(item.price) : '—', 'watch-money');
    if (item.currency) price.append(el('small', item.currency));
    const actions = el('td');
    if (item.sources.includes('Suivi')) {
      const remove = el('button', '×', 'watch-remove');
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
      actions.append(remove);
    }
    row.append(first, price, el('td', signedText(item.change), direction(item.change)),
      el('td', percentText(item.changePercent), direction(item.changePercent)), actions);
    row.addEventListener('click', event => { if (!event.target.closest('button')) select(item.identifier); });
    list.append(row);
    if (focused === item.identifier) button.focus({ preventScroll: true });
  }
  if (!instruments.length) {
    const row = el('tr');
    const cell = el('td', 'Aucun instrument suivi.');
    cell.colSpan = 5;
    row.append(cell);
    list.append(row);
  }
  scroll.scrollTop = scrollPosition;
}

async function loadWatchlist(preferred) {
  const token = ++listRequest;
  const result = await api('/api/trading');
  if (token !== listRequest) return;
  instruments = result.instruments;
  const next = instruments.find(item => item.identifier === (preferred || selected)) || instruments[0];
  if (next) await select(next.identifier, next.identifier === selected && Boolean(data));
  else {
    chartRequest++;
    selected = '';
    data = undefined;
    candles = [];
    series.setData([]);
    ruler.clear();
    renderHeader();
    renderWatchlist();
    $('#marketStatus').textContent = 'Ajoutez un instrument pour afficher son historique.';
  }
}

async function select(identifier, preserveView = false) {
  const token = ++chartRequest;
  const item = instruments.find(instrument => instrument.identifier === identifier);
  selected = identifier;
  renderWatchlist();
  if (!preserveView) {
    data = undefined;
    candles = [];
    keyboardIndex = null;
    series.setData([]);
    ruler.clear();
    renderHeader();
  }
  $('#marketStatus').textContent = preserveView && candles.length ? '' : 'Chargement des cotations…';
  try {
    const query = new URLSearchParams({ identifier, period, extended: extended ? '1' : '0' });
    const result = await api('/api/trading/history?' + query);
    if (token !== chartRequest) return;
    data = result;
    if (result.interval === '1h' && result.symbol && item) {
      for (const key of ['symbol', 'name', 'price', 'currency', 'change', 'changePercent']) {
        if (result[key] != null) item[key] = result[key];
      }
    }
    const logical = chart.timeScale().getVisibleLogicalRange();
    const previousTail = candles.at(-1)?.time;
    const wasAtTail = !logical || logical.to >= candles.length - 1;
    candles = result.bars.map(([time, open, high, low, close, , phase]) => ({
      time, open, high, low, close, phase,
      ...(phase ? { color: palette[phase], wickColor: palette[phase], borderColor: palette[phase] } : {})
    }));
    chart.timeScale().applyOptions({ timeVisible: result.interval === '1h' });
    series.setData(candles);
    if (!preserveView) resetChart();
    else if (!wasAtTail && logical) chart.timeScale().setVisibleLogicalRange(logical);
    else if (previousTail !== candles.at(-1)?.time) chart.timeScale().scrollToPosition(3, false);
    $('#marketStatus').textContent = candles.length ? '' : 'Historique indisponible pour cette période et cet instrument.';
    renderHeader();
    renderWatchlist();
  } catch (error) {
    if (token === chartRequest) $('#marketStatus').textContent = error.message;
  }
}

function resetChart() {
  series.priceScale().applyOptions({ autoScale: true });
  if (!candles.length) return;
  if (data.interval === '1h') {
    chart.timeScale().applyOptions({ barSpacing: 10, rightOffset: 3 });
    chart.timeScale().scrollToPosition(3, false);
  } else chart.timeScale().fitContent();
}
function renderHeader() {
  const item = instruments.find(instrument => instrument.identifier === selected);
  const title = data?.name || item?.name || selected || 'Sélectionnez un instrument';
  $('#marketName').textContent = title;
  $('#marketName').title = title;
  const symbol = data?.symbol || item?.symbol;
  $('#marketSymbol').textContent = [symbol, selected !== symbol ? selected : '', data?.currency].filter(Boolean).join(' · ');
  const headerLogo = $('#marketLogo');
  headerLogo.hidden = !item;
  if (item) logo(item, headerLogo);
  const price = data?.price ?? item?.price;
  $('#marketPrice').textContent = Number.isFinite(price) ? money(price, data?.currency || item?.currency) : '';
  const intraday = data?.change ?? item?.change;
  const intradayPercent = data?.changePercent ?? item?.changePercent;
  const change = $('#marketChange');
  change.className = direction(intraday);
  change.textContent = Number.isFinite(intraday) ? `${signedText(intraday)} (${percentText(intradayPercent)})` : '';
  $('#marketExtended').hidden = !data?.hasExtended;
  const notes = [];
  if (candles.length) {
    notes.push(data.interval === '1h' ? 'Bougies horaires' : 'Bougies journalières');
    if (data.stale) notes.push('Historique en cache');
    if (data.hasExtended && extended) notes.push('Pré : violet · Post : ocre');
    if (data.asOf) notes.push(`Dernier cours régulier ${formatTime(data.asOf)}`);
  }
  $('#marketResolution').textContent = notes.join(' · ');
  renderReadout(candles.at(-1));
}
function renderReadout(bar) {
  const node = $('#marketReadout');
  if (!bar) { node.textContent = ''; return; }
  const phase = bar.phase === 'pre' ? ' · Prémarché' : bar.phase === 'post' ? ' · Postmarché' : '';
  node.textContent = `${formatTime(bar.time, true)}${phase} · O ${decimal.format(bar.open)} · H ${decimal.format(bar.high)} · B ${decimal.format(bar.low)} · C ${decimal.format(bar.close)}`;
}

class Ruler {
  constructor() {
    this.points = [];
    this.preview = null;
    this.view = { zOrder: () => 'top', renderer: () => this };
  }
  attached(params) { this.requestUpdate = params.requestUpdate; }
  paneViews() { return [this.view]; }

  clear() {
    this.points = [];
    this.preview = null;
    this.update();
  }
  add(point) {
    if (!point) return;
    if (this.points.length === 2) this.points = [];
    this.points.push(point);
    this.preview = null;
    this.update();
  }
  hover(point) {
    if (this.points.length !== 1) return;
    this.preview = point;
    this.update();
  }
  result(end = this.points[1] || this.preview) {
    const start = this.points[0];
    if (!start || !end || start.price === 0) return null;
    const short = $('#marketSide').value === 'short';
    const change = (end.price - start.price) * (short ? -1 : 1);
    return { start, end, short, change, percent: change / Math.abs(start.price) * 100 };
  }
  update() {
    this.requestUpdate?.();
    const node = $('#marketMeasureResult');
    node.hidden = !measureActive;
    if (!measureActive) return;
    const result = this.result(this.points[1] || null);
    node.textContent = result
      ? `${result.short ? 'Short' : 'Long'} ${percentText(result.percent)} · ${money(result.start.price, data?.currency)} → ${money(result.end.price, data?.currency)} · hors frais`
      : this.points.length ? 'Choisissez le niveau de sortie.' : 'Choisissez un niveau d’entrée puis un niveau de sortie.';
  }
  draw(target) {
    const start = this.points[0];
    if (!start) return;
    const point = value => [chart.timeScale().timeToCoordinate(value.time), series.priceToCoordinate(value.price)];
    const [x1, y1] = point(start);
    if (x1 == null || y1 == null) return;
    const result = this.result();
    target.useMediaCoordinateSpace(({ context, mediaSize }) => {
      const ctx = context;
      ctx.save();
      const color = !result ? '#416879' : result.change > 0 ? '#087253' : result.change < 0 ? '#ba3043' : '#49665b';
      ctx.strokeStyle = ctx.fillStyle = color;
      ctx.lineWidth = 2;
      if (result) {
        const [x2, y2] = point(result.end);
        if (x2 == null || y2 == null) { ctx.restore(); return; }
        ctx.globalAlpha = 0.10;
        ctx.fillRect(Math.min(x1, x2), Math.min(y1, y2), Math.max(2, Math.abs(x2-x1)), Math.max(2, Math.abs(y2-y1)));
        ctx.globalAlpha = 1;
        ctx.beginPath(); ctx.moveTo(x1, y1); ctx.lineTo(x2, y2); ctx.stroke();
        ctx.beginPath(); ctx.arc(x2, y2, 4, 0, 2 * Math.PI); ctx.fill();
        const label = percentText(result.percent);
        ctx.font = 'bold 24px system-ui, sans-serif';
        const width = ctx.measureText(label).width + 22;
        const x = Math.max(3, Math.min(mediaSize.width - width - 3, (x1+x2-width)/2));
        const y = Math.max(5, Math.min(mediaSize.height - 44, Math.min(y1,y2) - 48));
        ctx.beginPath();
        ctx.roundRect(x, y, width, 39, 7);
        ctx.fill();
        ctx.fillStyle = '#ffffff';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(label, x + width/2, y + 20);
      }
      ctx.fillStyle = color;
      ctx.beginPath(); ctx.arc(x1, y1, 4, 0, 2 * Math.PI); ctx.fill();
      ctx.restore();
    });
  }
}
const ruler = new Ruler();
series.attachPrimitive(ruler);

function mousePoint(event) {
  if (event.time == null || !event.point) return null;
  const price = series.coordinateToPrice(event.point.y);
  return Number.isFinite(price) ? { time: event.time, price } : null;
}
chart.subscribeCrosshairMove(event => {
  renderReadout(event.seriesData.get(series) || candles.at(-1));
  if (measureActive) ruler.hover(mousePoint(event));
});
let measureGesture = null;
function chartPointer(event) {
  const box = chartHost.getBoundingClientRect();
  const x = event.clientX - box.left, y = event.clientY - box.top;
  if (x < 0 || y < 0 || x >= chart.timeScale().width() || y >= box.height - chart.timeScale().height()) return null;
  const time = chart.timeScale().coordinateToTime(x);
  const price = series.coordinateToPrice(y);
  return time != null && Number.isFinite(price) ? { time, price } : null;
}
chartHost.addEventListener('pointerdown', event => {
  if (!measureActive || event.button !== 0) return;
  const point = chartPointer(event);
  if (point) measureGesture = { point, id: event.pointerId, x: event.clientX, y: event.clientY, dragged: false };
});
chartHost.addEventListener('pointermove', event => {
  const gesture = measureGesture;
  if (gesture?.id !== event.pointerId || gesture.dragged) return;
  if (Math.hypot(event.clientX - gesture.x, event.clientY - gesture.y) <= 5) return;
  gesture.dragged = true;
  ruler.clear();
  ruler.add(gesture.point);
  ruler.hover(chartPointer(event));
});
chartHost.addEventListener('pointerup', event => {
  const gesture = measureGesture;
  if (gesture?.id !== event.pointerId) return;
  measureGesture = null;
  const point = chartPointer(event);
  if (point) ruler.add(point);
});
for (const name of ['pointercancel', 'pointerleave']) {
  chartHost.addEventListener(name, () => { measureGesture = null; });
}
chartHost.addEventListener('keydown', event => {
  if (event.key === 'Escape' && measureActive) { $('#marketMeasure').click(); return; }
  if (!candles.length) return;
  if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
    event.preventDefault();
    keyboardIndex = Math.max(0, Math.min(candles.length-1, (keyboardIndex ?? candles.length-1) + (event.key === 'ArrowLeft' ? -1 : 1)));
    const bar = candles[keyboardIndex];
    const range = chart.timeScale().getVisibleLogicalRange();
    if (range && (keyboardIndex < range.from || keyboardIndex > range.to)) {
      const size = range.to - range.from;
      const from = keyboardIndex < range.from ? keyboardIndex - 2 : keyboardIndex - size + 2;
      chart.timeScale().setVisibleLogicalRange({ from, to: from + size });
    }
    chart.setCrosshairPosition(bar.close, bar.time, series);
    renderReadout(bar);
  }
  if (event.key === 'Enter' && measureActive) {
    const bar = candles[keyboardIndex ?? candles.length - 1];
    ruler.add({ time: bar.time, price: bar.close });
  }
});

$('#marketPeriods').addEventListener('click', event => {
  const button = event.target.closest('[data-period]');
  if (!button || period === button.dataset.period) return;
  period = button.dataset.period;
  for (const option of $('#marketPeriods').querySelectorAll('button')) option.setAttribute('aria-pressed', String(option === button));
  if (selected) select(selected);
});
$('#marketExtended').addEventListener('click', event => {
  extended = !extended;
  event.currentTarget.setAttribute('aria-pressed', String(extended));
  if (selected) select(selected);
});
$('#marketMeasure').addEventListener('click', event => {
  measureActive = !measureActive;
  measureGesture = null;
  event.currentTarget.setAttribute('aria-pressed', String(measureActive));
  $('#marketSideLabel').hidden = !measureActive;
  chartHost.classList.toggle('market-measuring', measureActive);
  chart.applyOptions({ handleScroll: { pressedMouseMove: !measureActive } });
  ruler.clear();
});
$('#marketSide').addEventListener('change', () => ruler.update());
$('#watchToggle').addEventListener('click', event => {
  const form = $('#watchForm');
  form.hidden = !form.hidden;
  event.currentTarget.setAttribute('aria-expanded', String(!form.hidden));
  if (!form.hidden) $('#watchIdentifier').focus();
});
$('#watchForm').addEventListener('submit', async event => {
  event.preventDefault();
  const form = event.currentTarget;
  const button = form.querySelector('button');
  button.disabled = true;
  $('#watchStatus').textContent = '';
  try {
    const result = await api('/api/trading/watchlist', { identifier: form.elements.identifier.value });
    form.reset();
    form.hidden = true;
    $('#watchToggle').setAttribute('aria-expanded', 'false');
    await loadWatchlist(result.identifier);
  } catch (error) {
    $('#watchStatus').textContent = error.message;
  } finally { button.disabled = false; }
});
$('#tradingAccount').addEventListener('click', async () => {
  await api('/api/auth/logout', {});
  location.replace('/auth.html');
});

async function refresh() {
  try { await loadWatchlist(); }
  catch (error) { $('#marketStatus').textContent = error.message; }
}
api('/api/auth/me').then(({ user }) => {
  $('#tradingAccount').textContent = user.name.split(/\s+/).map(part => part[0]).join('').slice(0, 2).toUpperCase();
  refresh();
}).catch(error => { $('#marketStatus').textContent = error.message; });
setInterval(refresh, 3600_000);
