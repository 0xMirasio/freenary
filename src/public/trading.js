import {
  CandlestickSeries, ColorType, CrosshairMode, HistogramSeries, LineSeries, TickMarkType, createChart
} from './vendor/lightweight-charts-5.2.0.mjs';
import { getView, setView } from '/ui-state.js?v=20261220-v150';
import { calculateTrend, trendLines } from './trading-indicators.js?v=20261202-archive';
import { mountWatchlist } from './trading-watchlist.js?v=20261224-v174';
import { sessionIcon } from '/trading-session.js?v=20261224-v174';
import { mountTrades } from './trading-trades.js?v=20261223-v162';
import { mountResistance } from './trading-drawings.js?v=20261202-delete';

const $ = selector => document.querySelector(selector);
const chartHost = $('#marketCanvas');
const decimal = new Intl.NumberFormat((globalThis.LOCALE||'fr-FR'), { maximumFractionDigits: 4 });
const signed = new Intl.NumberFormat((globalThis.LOCALE||'fr-FR'), { maximumFractionDigits: 4, signDisplay: 'exceptZero' });
const volumeFormat = new Intl.NumberFormat((globalThis.LOCALE||'fr-FR'), { notation: 'compact', maximumFractionDigits: 2 });
const percent = new Intl.NumberFormat((globalThis.LOCALE||'fr-FR'), { maximumFractionDigits: 2, signDisplay: 'exceptZero' });
const palette = {
  up: '#16886d', down: '#d34c5b', pre: '#8763bd', post: '#b4782c'
};
let instruments = [];
let folders = [];
let preferencesLoaded = false;
let selected = '';
// The instrument, period and display options are restored as the user left them.
let period = getView('trading.period', '1h', ['1h', '1d', '1m', '6m', '1y', 'all']);
let data;
let extended = getView('trading.extended', true, [true, false]);
let chartRequest = 0;
let listRequest = 0;
let measureActive = false;
let candles = [];
let keyboardIndex = null;
let candlesByTime = new Map();
let volumeVisible = getView('trading.volume', true, [true, false]);
let archiveRequest = null;
let archiveRetryAt = 0;
let changingSeries = false;
let trendVisible = false;
let trendValues = null;
let trendLoading = false;
let trendRequest = 0;
let candleIndexByTime = new Map();

const cv = name => (window.cssVar ? window.cssVar(name) : '');
const chart = createChart(chartHost, {
  autoSize: true,
  layout: {
    background: { type: ColorType.Solid, color: cv('--chart-bg') || '#ffffff' },
    textColor: cv('--chart-text') || '#4d6257', fontSize: 11, attributionLogo: false
  },
  grid: { vertLines: { color: cv('--chart-grid') || '#edf2ed' }, horzLines: { color: cv('--chart-grid') || '#edf2ed' } },
  crosshair: {
    mode: CrosshairMode.Normal,
    vertLine: { color: cv('--chart-cross') || '#718a7d', labelBackgroundColor: cv('--btn') || '#3e5a4d' },
    horzLine: { color: cv('--chart-cross') || '#718a7d', labelBackgroundColor: cv('--btn') || '#3e5a4d' }
  },
  leftPriceScale: { visible: true, borderColor: cv('--line2') || '#e1e9e1', minimumWidth: 65, scaleMargins: { top: 0.13, bottom: 0.24 } },
  rightPriceScale: { visible: false },
  timeScale: {
    borderColor: cv('--line2') || '#e1e9e1', timeVisible: true, secondsVisible: false,
    barSpacing: 10, minBarSpacing: 0.02, rightOffset: 3,
    lockVisibleTimeRangeOnResize: true, tickMarkFormatter: formatTick
  },
  localization: { locale: (globalThis.LOCALE||'fr-FR'), timeFormatter: time => formatTime(time, true, candlesByTime.get(time)?.resolution) },
  handleScroll: { mouseWheel: true, pressedMouseMove: true, horzTouchDrag: true, vertTouchDrag: false },
  handleScale: {
    axisPressedMouseMove: { time: true, price: true },
    axisDoubleClickReset: { time: true, price: true },
    mouseWheel: true, pinch: true
  }
});

window.__themeLive = true;
window.addEventListener('themechange', () => {
  chart.applyOptions({
    layout: { background: { type: ColorType.Solid, color: cv('--chart-bg') }, textColor: cv('--chart-text') },
    grid: { vertLines: { color: cv('--chart-grid') }, horzLines: { color: cv('--chart-grid') } },
    crosshair: { vertLine: { color: cv('--chart-cross'), labelBackgroundColor: cv('--btn') }, horzLine: { color: cv('--chart-cross'), labelBackgroundColor: cv('--btn') } },
    leftPriceScale: { borderColor: cv('--line2') }, timeScale: { borderColor: cv('--line2') }
  });
});

const series = chart.addSeries(CandlestickSeries, {
  priceScaleId: 'left',
  upColor: palette.up, downColor: palette.down,
  borderVisible: false, wickUpColor: palette.up, wickDownColor: palette.down
});

const volumeSeries = chart.addSeries(HistogramSeries, {
  priceScaleId: 'volume', priceFormat: { type: 'volume' },
  priceLineVisible: false, lastValueVisible: false
});
volumeSeries.priceScale().applyOptions({ scaleMargins: { top: 0.77, bottom: 0.02 } });

const money = (value, currency) => Number.isFinite(value) ? `${decimal.format(value)} ${currency || ''}`.trim() : '—';
const signedText = value => Number.isFinite(value) ? signed.format(value) : '—';
const durationText = seconds => {
  const days = Math.abs(seconds) / 86400, english = document.documentElement.lang === 'en';
  if (days < 1) return `${Math.max(1, Math.round(days * 24))} h`;
  const count = Math.round(days);
  return english ? `${count} day${count > 1 ? 's' : ''}` : `${count} jour${count > 1 ? 's' : ''}`;
};
const percentText = value => Number.isFinite(value) ? `${percent.format(value)} %` : '—';
const direction = value => value > 0 ? 'market-up' : value < 0 ? 'market-down' : '';

function exchangeDate(time, options) {
  const date = new Date(Number(time) * 1000);
  try {
    return date.toLocaleString((globalThis.LOCALE||'fr-FR'), { ...options, timeZone: data?.timezone || 'UTC' });
  } catch {
    return date.toLocaleString((globalThis.LOCALE||'fr-FR'), { ...options, timeZone: 'UTC' });
  }
}
function formatTime(time, full = false, resolution = data?.interval) {
  return exchangeDate(time, {
    dateStyle: full ? 'medium' : 'short',
    ...(resolution === '1h' ? { timeStyle: 'short' } : {})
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

const watchlist = mountWatchlist({
  list:$('#marketWatch'),rootDrop:$('#watchRootDrop'),status:$('#watchStatus'),
  api,logo,select,reload:loadWatchlist,applyState:applyWatchState,decimal,signedText,percentText,direction
});
function renderWatchlist() {
  watchlist.render(instruments,folders,selected);
}
function applyWatchState(state) {
  instruments = state.instruments;
  folders = state.folders || [];
  if (!preferencesLoaded) {
    preferencesLoaded = true;
    trendVisible = Boolean(state.trend);
    $('#marketTrend').setAttribute('aria-pressed', String(trendVisible));
    $('#marketTrend').disabled = false;
  }
  renderWatchlist();
}

async function loadWatchlist(preferred) {
  const token = ++listRequest;
  const result = await api('/api/trading');
  if (token !== listRequest) return;
  applyWatchState(result);
  const next = instruments.find(item => item.identifier === (preferred || selected || getView('trading.instrument', ''))) || instruments[0];
  if (next) await select(next.identifier, next.identifier === selected && Boolean(data));
  else {
    chartRequest++;
    selected = '';
    resistance.load('');
    loadMeasure('');
    trades.load('');
    data = undefined;
    replaceCandles(undefined, false);
    ruler.clear();
    renderHeader();
    renderWatchlist();
    $('#marketStatus').textContent = 'Ajoutez un instrument pour afficher son historique.';
  }
}

function historyQuery(identifier, useArchive = false) {
  return new URLSearchParams({
    identifier, period, extended: extended ? '1' : '0', archive: useArchive ? '1' : '0', trend: trendVisible ? '1' : '0'
  });
}

const FUTURE_BARS = 800;
let timeline = [];
function futureTimes(times) {
  if (times.length < 2) return [];
  const gaps = times.slice(-60).map((time, index, list) => time - list[index - 1]).slice(1).filter(gap => gap > 0).sort((a, b) => a - b);
  const step = gaps[Math.floor(gaps.length / 2)];
  if (!step) return [];
  const daily = step >= 82800 && step <= 90000;
  const result = [];
  let time = times.at(-1);
  while (result.length < FUTURE_BARS) {
    time += step;
    if (daily && [0, 6].includes(new Date(time * 1000).getUTCDay())) continue;
    result.push(time);
  }
  return result;
}
function timeToX(time) {
  if (!timeline.length || !Number.isFinite(time)) return null;
  let low = 0, high = timeline.length - 1;
  if (time < timeline[0]) {
    const step = (timeline[1] ?? timeline[0] + 1) - timeline[0];
    return chart.timeScale().logicalToCoordinate((time - timeline[0]) / step);
  }
  if (time > timeline[high]) return null;
  while (low < high) {
    const middle = (low + high) >> 1;
    if (timeline[middle] < time) low = middle + 1; else high = middle;
  }
  const next = low, previous = Math.max(0, low - 1);
  const fraction = timeline[next] === timeline[previous] ? 0 : (time - timeline[previous]) / (timeline[next] - timeline[previous]);
  return chart.timeScale().logicalToCoordinate(previous + (next === previous ? 0 : fraction));
}

function replaceCandles(result, preserveView, keepRightEdge = false) {
  const scale = chart.timeScale();
  const range = scale.getVisibleLogicalRange();
  const previousFirst = candles[0]?.time;
  const previousTail = candles.at(-1)?.time;
  const wasAtTail = !range || range.to >= candles.length - 1;
  data = result;
  candles = (result?.bars || []).map(([time, open, high, low, close, volume, phase, resolution]) => ({
    time, open, high, low, close, volume, phase, resolution: resolution || result.interval,
    ...(phase ? { color: palette[phase], wickColor: palette[phase], borderColor: palette[phase] } : {})
  }));
  candlesByTime = new Map(candles.map(bar => [bar.time, bar]));
  candleIndexByTime = new Map(candles.map((bar, index) => [bar.time, index]));
  keyboardIndex = null;
  changingSeries = true;
  try {
    scale.applyOptions({ timeVisible: result?.interval === '1h' });
    const future = futureTimes(candles.map(bar => bar.time));
    timeline = candles.map(bar => bar.time).concat(future);
    series.setData([...candles, ...future.map(time => ({ time }))]);
    volumeSeries.setData(candles.map(bar => {
      if (!Number.isFinite(bar.volume)) return { time: bar.time };
      const color = palette[bar.phase || (bar.close >= bar.open ? 'up' : 'down')];
      return { time: bar.time, value: bar.volume, color: color + '80' };
    }));
    updateTrend();
    if (!preserveView) resetChart();
    else if (range && candles.length) {
      const leadingBars = candles.findIndex(bar => bar.time === previousFirst);
      if (leadingBars > 0) scale.setVisibleLogicalRange({from: range.from + leadingBars, to: range.to + leadingBars});
      else if (!wasAtTail || keepRightEdge) scale.setVisibleLogicalRange(range);
      else if (previousTail !== candles.at(-1)?.time) scale.scrollToPosition(3, false);
    }
  } finally { changingSeries = false; }
  trades.refresh();
}

async function select(identifier, preserveView = false) {
  const token = ++chartRequest;
  const item = instruments.find(instrument => instrument.identifier === identifier);
  const previouslyArchived = preserveView && data?.archiveLoaded;
  $('#marketArchiveStatus').textContent = '';
  selected = identifier;
  setView('trading.instrument', identifier);
  resistance.load(identifier);
  loadMeasure(identifier);
  trades.load(identifier);
  archiveRequest = null;
  archiveRetryAt = 0;
  trendRequest++;
  trendLoading = false;
  renderWatchlist();
  if (!preserveView) {
    replaceCandles(undefined, false);
    ruler.clear();
    renderHeader();
  }
  $('#marketStatus').textContent = preserveView && candles.length ? '' : 'Chargement des cotations…';
  try {
    const result = await api('/api/trading/history?' + historyQuery(identifier, previouslyArchived));
    if (token !== chartRequest) return;
    if (result.interval === '1h' && result.symbol && item) {
      for (const key of ['symbol', 'name', 'price', 'currency', 'change', 'changePercent', 'asOf', 'exchange']) {
        if (result[key] != null) item[key] = result[key];
      }
      const session = result.extendedQuote, now = Date.now() / 1000;
      const current = session && session.start <= now && now < session.end && now - session.time < 7200;
      Object.assign(item, current ? { pmPhase: session.phase, pmPercent: session.percent, pmPrice: session.price, pmChange: session.change }
        : { pmPhase: null, pmPercent: null, pmPrice: null, pmChange: null });
    }
    replaceCandles(result, preserveView);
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
  const scale = chart.timeScale();
  const end = candles.length - 1;
  let start = 0;
  const months = { '1m': 1, '6m': 6, '1y': 12 }[period];
  if (data.interval === '1h') scale.applyOptions({ barSpacing: 10, rightOffset: 3 });
  if (months) {
    const date = new Date(candles[end].time * 1000);
    date.setUTCMonth(date.getUTCMonth() - months);
    start = Math.max(0, candles.findIndex(bar => bar.time * 1000 >= date.getTime()));
  } else if (data.interval === '1h') {
    if (period === '1h') {
      scale.scrollToPosition(3, false);
      return;
    }
    const lastDate = exchangeDate(candles[end].time, { dateStyle: 'short' });
    start = end;
    while (start > 0 && exchangeDate(candles[start-1].time, { dateStyle: 'short' }) === lastDate) start--;
    // Keep the 1D view readable even when the exchange has only opened a few bars.
    start = Math.max(0, Math.min(start, end - 24));
  } else if (period === 'all') {
    scale.fitContent();
    return;
  } else start = Math.max(0, end - 65);
  scale.setVisibleLogicalRange({ from: start - 1, to: end + 3 });
}

async function loadArchive(range) {
  if (changingSeries || !range || !candles.length || data?.interval !== '1h' || data.archiveLoaded ||
      archiveRequest || Date.now() < archiveRetryAt) return;
  const width = range.to - range.from;
  if (range.from > Math.max(18, width * 0.3) && width < candles.length * 0.72) return;
  const token = chartRequest;
  const identifier = selected;
  const pending = Symbol();
  archiveRequest = pending;
  $('#marketArchiveStatus').textContent = 'Chargement de l’historique antérieur…';
  try {
    const result = await api('/api/trading/history?' + historyQuery(identifier, true));
    if (token !== chartRequest) return;
    if (!result.archiveLoaded) throw new Error('Historique antérieur momentanément indisponible.');
    replaceCandles(result, true, true);
    renderHeader();
    $('#marketArchiveStatus').textContent = '';
  } catch (error) {
    if (token === chartRequest) {
      archiveRetryAt = Date.now() + 30_000;
      $('#marketArchiveStatus').textContent = error.message;
    }
  } finally {
    if (archiveRequest === pending) archiveRequest = null;
  }
}
chart.timeScale().subscribeVisibleLogicalRangeChange(loadArchive);

const LIVE_DELAY = 20 * 60; // some exchanges are published 15 minutes late
function renderHeader() {
  const item = instruments.find(instrument => instrument.identifier === selected);
  const symbol = data?.symbol || item?.symbol;
  const name = data?.name || item?.name || '';
  const exchange = data?.exchange || item?.exchange;
  $('#marketName').textContent = symbol || selected || 'Sélectionnez un instrument';
  $('#marketSymbol').textContent = [name && name !== symbol ? name : '', exchange].filter(Boolean).join(' • ');
  $('#marketSymbol').title = [name, selected].filter(Boolean).join(' · ');
  const headerLogo = $('#marketLogo');
  headerLogo.hidden = !item;
  if (item) logo(item, headerLogo);
  // The watch list holds the freshest hourly quote; the history of a long period may be a day old.
  const price = item?.price ?? data?.price;
  $('#marketPrice').textContent = Number.isFinite(price) ? decimal.format(price) : '';
  $('#marketCurrency').textContent = Number.isFinite(price) ? item?.currency || data?.currency || '' : '';
  const intraday = item?.change ?? data?.change;
  const intradayPercent = item?.changePercent ?? data?.changePercent;
  const asOf = item?.asOf ?? data?.asOf;
  const live = !item?.pmPhase && asOf && Date.now() / 1000 - asOf < LIVE_DELAY;
  const change = $('#marketChange');
  change.className = direction(intraday);
  change.replaceChildren();
  if (Number.isFinite(intraday)) change.append(el('strong', `${signedText(intraday)}  ${percentText(intradayPercent)}`), el('small', live ? 'en direct' : 'à la fermeture'));
  const session = $('#marketSession');
  session.replaceChildren();
  if (item?.pmPhase && Number.isFinite(item.pmPercent)) {
    session.innerHTML = sessionIcon(item.pmPhase);
    if (Number.isFinite(item.pmPrice)) session.append(el('span', decimal.format(item.pmPrice)));
    const move = el('strong', [Number.isFinite(item.pmChange) ? signedText(item.pmChange) : '', percentText(item.pmPercent)].filter(Boolean).join('  '), direction(item.pmPercent));
    session.append(move, el('small', item.pmPhase === 'pre' ? 'prémarché' : 'postmarché'));
  }
  $('#marketExtended').hidden = !data?.hasExtended;
  const notes = [];
  if (candles.length) {
    notes.push(data.interval === '1h' ? 'Bougies horaires' : 'Bougies journalières');
    if (data.stale) notes.push('Historique en cache');
    if (data.dailyPrefix) notes.push('Les bougies les plus anciennes sont journalières');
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
  const printedVolume = Number.isFinite(bar.volume) ? volumeFormat.format(bar.volume) : '—';
  node.textContent = `${formatTime(bar.time, true, bar.resolution)}${phase} · O ${decimal.format(bar.open)} · H ${decimal.format(bar.high)} · B ${decimal.format(bar.low)} · C ${decimal.format(bar.close)}${volumeVisible ? ' · Vol. ' + printedVolume : ''}`;
}

const overlays = new Map(trendLines.map(line => [line.key, chart.addSeries(LineSeries, {
  priceScaleId: 'left', color: line.color, lineWidth: line.kind === 'h4' ? 2 : 1,
  crosshairMarkerVisible: false, lastValueVisible: false, priceLineVisible: false,
  visible: false, autoscaleInfoProvider: () => null
})]));

function updateTrend() {
  const available = Boolean(trendVisible && candles.length);
  trendValues = available ? calculateTrend(
    candles, data?.trendHours, time => exchangeDate(time, {dateStyle:'short'}), data?.asOf
  ) : null;
  for (const [key, overlay] of overlays) {
    overlay.applyOptions({ visible: available });
    overlay.setData(available ? candles.map((bar, index) => trendValues[key][index] == null
      ? {time:bar.time} : {time:bar.time, value:trendValues[key][index]}) : []);
  }
  clouds.requestUpdate?.();
  renderTrendLegend(candles.length - 1);
}

function renderTrendLegend(index) {
  const legend = $('#marketTrendLegend');
  legend.hidden = !trendVisible || index < 0 || !trendValues;
  if (legend.hidden) return;
  const labels = trendLines.map(line => {
    const value = trendValues[line.key][index];
    const label = el('span', `${line.label} ${Number.isFinite(value) ? decimal.format(value) : '—'}`);
    label.style.color = line.color;
    return label;
  });
  if (trendLoading) labels.push(el('span', 'Historique H4 en cours…'));
  legend.replaceChildren(...labels);
}

async function loadTrendData() {
  if (!selected || !data?.bars?.length || data.trendHours) return;
  const token = ++trendRequest;
  const chartToken = chartRequest;
  trendLoading = true;
  renderTrendLegend(candles.length - 1);
  try {
    const result = await api('/api/trading/history?' + historyQuery(selected, Boolean(data.archiveLoaded)));
    if (token !== trendRequest || chartToken !== chartRequest || !trendVisible) return;
    data.trendHours = result.trendHours;
  } catch {
    // The local moving averages remain usable when the underlying H4 data is unavailable.
  } finally {
    if (token === trendRequest && chartToken === chartRequest) {
      trendLoading = false;
      updateTrend();
    }
  }
}

class TrendClouds {
  constructor() {
    this.view = { zOrder: () => 'bottom', renderer: () => this };
  }
  attached(params) { this.requestUpdate = params.requestUpdate; }
  paneViews() { return [this.view]; }

  draw(target) {
    if (!trendValues || !trendVisible) return;
    const timeScale = chart.timeScale();
    const range = timeScale.getVisibleLogicalRange();
    if (!range) return;
    const from = Math.max(0, Math.floor(range.from) - 1);
    const to = Math.min(candles.length - 1, Math.ceil(range.to) + 1);
    target.useMediaCoordinateSpace(({context:ctx, mediaSize}) => {
      const stride = Math.max(1, Math.floor((to - from) / (mediaSize.width || 1)));
      const x = index => timeScale.timeToCoordinate(candles[index].time);
      const y = value => value == null ? null : series.priceToCoordinate(value);
      const fill = (fromIndex, toIndex, a, b, color) => {
        const points = [x(fromIndex), x(toIndex), y(a[fromIndex]), y(a[toIndex]), y(b[toIndex]), y(b[fromIndex])];
        if (points.some(value => value == null)) return;
        const [x1, x2, y1, y2, y3, y4] = points;
        ctx.fillStyle = color;
        ctx.beginPath();
        ctx.moveTo(x1, y1);
        ctx.lineTo(x2, y2);
        ctx.lineTo(x2, y3);
        ctx.lineTo(x1, y4);
        ctx.closePath();
        ctx.fill();
      };
      for (let i = from; i < to; i += stride) {
        const j = Math.min(to, i + stride);
        if (candles[i].resolution !== candles[j].resolution) continue;
        const {ema13, ema25, ema32, ema200, sma200} = trendValues;
        const bull = ema13[j] >= ema25[j] && ema25[j] >= ema32[j];
        const bear = ema13[j] <= ema25[j] && ema25[j] <= ema32[j];
        const shade = bull ? '#16886d28' : bear ? '#d34c5b28' : '#718a7d18';
        fill(i, j, ema13, ema25, shade);
        fill(i, j, ema25, ema32, shade);
        fill(i, j, ema200, sma200, ema200[j] >= sma200[j] ? '#8e54bf22' : '#bc4e7a25');
      }
    });
  }
}
const clouds = new TrendClouds();
series.attachPrimitive(clouds);

class Ruler {
  constructor() {
    this.points = [];
    this.saved = null;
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
  compute(start, end, short) {
    if (!start || !end || start.price === 0) return null;
    const change = (end.price - start.price) * (short ? -1 : 1);
    return { start, end, short, change, percent: change / Math.abs(start.price) * 100, duration: durationText(end.time - start.time) };
  }
  result(end = this.points[1] || this.preview) {
    return this.compute(this.points[0], end, $('#marketSide').value === 'short');
  }
  update() {
    this.requestUpdate?.();
    const node = $('#marketMeasureResult');
    node.hidden = !measureActive;
    const save = $('#marketMeasureSave');
    const complete = this.points.length === 2;
    save.disabled = !complete && !this.saved;
    save.setAttribute('aria-pressed', String(Boolean(this.saved) && !complete));
    const label = complete ? 'Enregistrer cette mesure de façon permanente' : this.saved ? 'Retirer la mesure enregistrée' : 'Tracez une mesure pour l’enregistrer';
    save.title = label; save.setAttribute('aria-label', label);
    if (!measureActive) return;
    const result = this.result(this.points[1] || null);
    node.textContent = result
      ? `${result.short ? 'Short' : 'Long'} ${percentText(result.percent)} · ${money(result.start.price, data?.currency)} → ${money(result.end.price, data?.currency)} · ${result.duration} · hors frais`
      : this.points.length ? 'Choisissez le niveau de sortie.' : 'Choisissez un niveau d’entrée puis un niveau de sortie.';
  }
  setSaved(saved) {
    this.saved = saved || null;
    this.update();
  }
  draw(target) {
    if (this.saved) this.drawOne(target, this.saved.start, this.saved.end, this.saved.short);
    if (this.points[0]) this.drawOne(target, this.points[0], this.result()?.end ?? null, $('#marketSide').value === 'short', true);
  }
  drawOne(target, start, end, short, live = false) {
    const point = value => [timeToX(value.time), series.priceToCoordinate(value.price)];
    const [x1, y1] = point(start);
    if (x1 == null || y1 == null) return;
    const result = end ? this.compute(start, end, short) : null;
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
        if (!live) ctx.setLineDash([6, 4]);
        ctx.beginPath(); ctx.moveTo(x1, y1); ctx.lineTo(x2, y2); ctx.stroke();
        ctx.setLineDash([]);
        ctx.beginPath(); ctx.arc(x2, y2, 4, 0, 2 * Math.PI); ctx.fill();
        const label = percentText(result.percent);
        ctx.font = 'bold 24px system-ui, sans-serif';
        const bigWidth = ctx.measureText(label).width;
        ctx.font = 'bold 14px system-ui, sans-serif';
        const width = Math.max(bigWidth, ctx.measureText(result.duration).width) + 22;
        const x = Math.max(3, Math.min(mediaSize.width - width - 3, (x1+x2-width)/2));
        const y = Math.max(5, Math.min(mediaSize.height - 63, Math.min(y1,y2) - 67));
        ctx.beginPath();
        ctx.roundRect(x, y, width, 58, 7);
        ctx.fill();
        ctx.fillStyle = '#ffffff';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(result.duration, x + width/2, y + 47);
        ctx.font = 'bold 24px system-ui, sans-serif';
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
  renderReadout(candlesByTime.get(event.time) || candles.at(-1));
  if (trendVisible) renderTrendLegend(candleIndexByTime.get(event.time) ?? candles.length - 1);
  if (measureActive) ruler.hover(mousePoint(event));
});
let measureGesture = null;
function chartPointer(event) {
  const box = chartHost.getBoundingClientRect();
  const x = event.clientX - box.left - chart.priceScale("left").width(), y = event.clientY - box.top;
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

// Show the restored view state on the controls.
for (const option of $('#marketPeriods').querySelectorAll('[data-period]')) option.setAttribute('aria-pressed', String(option.dataset.period === period));
$('#marketVolume').setAttribute('aria-pressed', String(volumeVisible));
$('#marketExtended').setAttribute('aria-pressed', String(extended));
if (!volumeVisible) {
  volumeSeries.applyOptions({ visible: false });
  series.priceScale().applyOptions({ scaleMargins: { top: 0.13, bottom: 0.09 } });
}

$('#marketPeriods').addEventListener('click', event => {
  const button = event.target.closest('[data-period]');
  if (!button || period === button.dataset.period) return;
  period = button.dataset.period;
  setView('trading.period', period);
  for (const option of $('#marketPeriods').querySelectorAll('button')) option.setAttribute('aria-pressed', String(option === button));
  if (selected) select(selected);
});
$('#marketVolume').addEventListener('click', event => {
  volumeVisible = !volumeVisible;
  setView('trading.volume', volumeVisible);
  event.currentTarget.setAttribute('aria-pressed', String(volumeVisible));
  volumeSeries.applyOptions({ visible: volumeVisible });
  series.priceScale().applyOptions({ scaleMargins: { top: 0.13, bottom: volumeVisible ? 0.24 : 0.09 } });
  renderReadout(candles.at(-1));
});
$('#marketTrend').addEventListener('click', async event => {
  const button = event.currentTarget;
  const previous = trendVisible;
  trendVisible = !trendVisible;
  button.disabled = true;
  button.setAttribute('aria-pressed', String(trendVisible));
  if (!trendVisible) {
    trendRequest++;
    trendLoading = false;
  }
  updateTrend();
  if (trendVisible) loadTrendData();
  try {
    await api('/api/trading/preferences', {trend:trendVisible});
  } catch (error) {
    trendRequest++;
    trendLoading = false;
    trendVisible = previous;
    button.setAttribute('aria-pressed', String(previous));
    updateTrend();
    $('#marketArchiveStatus').textContent = 'Préférence Jell Trend non enregistrée : ' + error.message;
  } finally { button.disabled = false; }
});
$('#marketExtended').addEventListener('click', event => {
  extended = !extended;
  setView('trading.extended', extended);
  event.currentTarget.setAttribute('aria-pressed', String(extended));
  if (selected) select(selected);
});
$('#marketMeasure').addEventListener('click', event => {
  if (resistance.active) resistance.setActive(false);
  measureActive = !measureActive;
  measureGesture = null;
  event.currentTarget.setAttribute('aria-pressed', String(measureActive));
  $('#marketSideLabel').hidden = !measureActive;
  chartHost.classList.toggle('market-measuring', measureActive);
  chart.applyOptions({ handleScroll: { pressedMouseMove: !measureActive, horzTouchDrag: !measureActive } });
  ruler.clear();
});
$('#marketSide').addEventListener('change', () => ruler.update());
let measureRequest = 0;
async function loadMeasure(identifier) {
  const token = ++measureRequest;
  ruler.setSaved(null);
  if (!identifier) return;
  try {
    const result = await api('/api/trading/measure?identifier=' + encodeURIComponent(identifier));
    if (token === measureRequest && selected === identifier) ruler.setSaved(result.measure);
  } catch { /* the saved measure is optional */ }
}
$('#marketMeasureSave').addEventListener('click', async () => {
  const button = $('#marketMeasureSave');
  if (!selected || button.disabled) return;
  const identifier = selected, token = ++measureRequest;
  const complete = ruler.points.length === 2;
  button.disabled = true;
  try {
    const body = complete
      ? { identifier, start: { time: Math.round(ruler.points[0].time), price: ruler.points[0].price },
          end: { time: Math.round(ruler.points[1].time), price: ruler.points[1].price }, short: $('#marketSide').value === 'short' }
      : { identifier, remove: true };
    const result = await api('/api/trading/measure', body);
    if (token === measureRequest && selected === identifier) {
      ruler.points = []; ruler.preview = null; ruler.setSaved(result.measure);
      $('#marketStatus').textContent = result.measure ? 'Mesure enregistrée.' : 'Mesure retirée.';
    }
  } catch (error) { $('#marketStatus').textContent = error.message; }
  finally { ruler.update(); }
});
const trades = mountTrades({
  chart, series, host: chartHost, button: $('#marketTrades'), pruButton: $('#marketPru'), pruSelect: $('#marketPruSource'), api,
  getCandles: () => candles, getCurrency: () => data?.currency,
  formatTime: time => formatTime(time, true, '1h'), formatMoney: money,
  blocked: () => measureActive || resistance.active
});
const resistance = mountResistance({
  chart,series,host:chartHost,button:$('#marketResistance'),status:$('#marketDrawingStatus'),
  removeButton:$('#marketDeleteZone'),api,pricePoint:chartPointer,currentCandles:()=>candles,
  measuring:()=>measureActive,
  onMode(active) {
    if (active && measureActive) {
      measureActive = false;
      measureGesture = null;
      $('#marketMeasure').setAttribute('aria-pressed','false');
      $('#marketSideLabel').hidden = true;
      chartHost.classList.remove('market-measuring');
      ruler.clear();
    }
    const navigate = !active && !measureActive;
    chart.applyOptions({handleScroll:{pressedMouseMove:navigate,horzTouchDrag:navigate}});
  }
});
$('#watchNewFolder').addEventListener('click', watchlist.newFolder);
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

async function refresh() {
  try { await loadWatchlist(); }
  catch (error) { $('#marketStatus').textContent = error.message; }
}
api('/api/auth/me').then(({ user }) => {
  $('#tradingAccount').textContent = user.name.split(/\s+/).map(part => part[0]).join('').slice(0, 2).toUpperCase();
  refresh();
}).catch(error => { $('#marketStatus').textContent = error.message; });
setInterval(refresh, 3600_000);
setInterval(async () => {
  if (!preferencesLoaded || watchlist.busy || document.hidden) return;
  const token = listRequest;
  try {
    const state = await api('/api/trading');
    if (token === listRequest && !watchlist.busy) applyWatchState(state);
  } catch { /* The displayed list remains usable during a connection interruption. */ }
}, 60_000);
