const cv = name => (window.cssVar ? window.cssVar(name) : '') || '#888';
import { mountPrivateToggle, mountPrivateTab } from '/private-assets.js?v=20261221-v159';
import { mountPortfolioPerformance, adjustForDeposits } from '/portfolio-performance.js?v=20261220-v155';
import { mountPerformanceCharts, mountEnvelopeChart, drawLines } from '/perf-charts.js?v=20261223-v160';
import { mountTreemap } from '/treemap.js?v=20261223-v164';
import { createPositionTable } from '/positions.js?v=20261221-v159';
import { formatNativePrice } from '/quotes.js?v=20261202-shared-performance';
import { performanceSummary, renderPerformanceSummary } from '/stats.js?v=20261220-v156';
import { aggregate, compactEuro, mountAllocation } from '/allocation.js?v=20261203-v120';
import { mountTabs } from '/tabs.js?v=20261220-v150';
import { comparisonPeriods, comparisonSeriesForPeriod } from '/comparison.js?v=20261220-v140';

import { getView, setView } from '/ui-state.js?v=20261220-v150';
const $ = selector => document.querySelector(selector);
const money = new Intl.NumberFormat((globalThis.LOCALE||'fr-FR'), { style:'currency', currency:'EUR', maximumFractionDigits:2 });
const dollars = new Intl.NumberFormat((globalThis.LOCALE||'fr-FR'), { style:'currency', currency:'USD', currencyDisplay:'code', maximumFractionDigits:2 });
const number = new Intl.NumberFormat((globalThis.LOCALE||'fr-FR'), { maximumFractionDigits:2 });
const escape = value => String(value).replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const signed = value => `${value>=0?'+':'−'}${money.format(Math.abs(value))}`;
const pct = value => Number.isFinite(value) ? `${value>=0?'+':''}${number.format(value)} %` : '—';
const date = timestamp => new Date(timestamp).toLocaleString((globalThis.LOCALE||'fr-FR'),{dateStyle:'short',timeStyle:'short'});
// Journal cell: logo when one was saved, stock name, then identifier and envelope.
const journalAsset = (identifier,name,group) => `<div class="journal-asset"><img class="journal-icon" src="/icons/${encodeURIComponent(identifier)}.png" alt="" onerror="this.remove()"><div><strong>${escape(name||identifier)}</strong><small class="table-note">${name?escape(identifier)+' · ':''}${escape(group)}</small></div></div>`;
const journalPrice = t => t.currency==='USD' ? `${dollars.format(t.original_price)}<small class="table-note">${money.format(t.price)} · 1 USD = ${number.format(t.fx_rate)} EUR</small>` : money.format(t.price);
let data;
let busy = false;
let quoteName = '';
let selectedPosition;
let positionMode;
let positionEditCurrency = 'EUR';
let selectedComparisonRange = getView('comparison.range', '1d', comparisonPeriods);
let comparisonRedraw = null;
let privateToggle = null, privateTab = null;
let quoteLookupTimer;
let quoteSequence = 0;
let quoteController;
let tradeEditVersion = 0;
let historyPage = 1;
// Displayed virtual portfolio and compared portfolios are part of the user's saved view state.
const storage = { get(key){return getView(key==='book'?'virtual.book':'comparison.books',null)}, set(key,value){setView(key==='book'?'virtual.book':'comparison.books',value)} };
let book = new URLSearchParams(location.search).get('pf') || storage.get('book') || '';
let books = [];
let comparedBooks = (storage.get('compare') || '').split(',').filter(Boolean);
const VIRTUAL_COLORS = ['#e89d4c','#3fb68b','#c45ab3','#d4b23a','#4bb3c9','#e0605e','#8a7cf0','#7f8c5a'];

function message(text, error=false) {
  const el = $('#pageMessage');
  el.textContent=text; el.classList.toggle('negative',error); el.hidden=!text;
}

async function api(path, body, options = {}) {
  // Every virtual operation targets the portfolio shown on the page.
  if (body && typeof body === 'object' && !('portfolio' in body) && document.body.dataset.page === 'virtual') body = { ...body, portfolio: book };
  const response = await fetch(path, {...(body === undefined ? {} : {method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)}),...options});
  if(response.status===401) { location.replace('/auth.html'); throw new Error('Connexion requise'); }
  const result=await response.json();
  if(!response.ok) throw new Error(result.error||'Opération impossible');
  return result;
}

const chartInputs = new WeakMap();
const chartResize = new ResizeObserver(entries => {
  for (const {target} of entries) {
    const input = chartInputs.get(target);
    if (input) drawChart(target, input.series, input.lines);
  }
});

function drawChart(svg, series, lines) {
  if (!chartInputs.has(svg)) chartResize.observe(svg);
  chartInputs.set(svg, {series, lines});
  const w = svg.clientWidth || 900;
  const h = svg.clientHeight || 280;
  const pad = {l: w < 450 ? 56 : 70, r: 18, t: 21, b: 28};
  svg.setAttribute('viewBox',`0 0 ${w} ${h}`);
  if (!series.length) {
    svg.innerHTML = `<text x="${w/2}" y="${h/2}" text-anchor="middle" fill="${cv('--muted')}" font-size="${w < 450 ? 11 : 14}">Aucun historique disponible pour le moment</text>`;
    return;
  }
  const values=series.flatMap(p=>lines.map(line=>p[line.key])).filter(Number.isFinite);
  if(!values.length) values.push(0);
  const min=Math.min(...values),max=Math.max(...values),spread=Math.max(max-min,lines.length>1?1:Math.abs(max)*.02,1);
  const lo=min-spread*.12,hi=max+spread*.12;
  const first=series[0].time,last=series[series.length-1].time;
  const x=t=>first===last?w/2:pad.l+(t-first)/(last-first)*(w-pad.l-pad.r);
  const y=v=>pad.t+(hi-v)/(hi-lo)*(h-pad.t-pad.b);
  let html=Array.from({length:4},(_,i)=>{const value=hi-i*(hi-lo)/3,yy=y(value);return `<line x1="${pad.l}" x2="${w-pad.r}" y1="${yy}" y2="${yy}" stroke="${cv('--line')}" stroke-dasharray="4 5"/><text x="${pad.l-10}" y="${yy+4}" text-anchor="end" fill="${cv('--muted')}" font-size="11">${lines.length>1?number.format(value)+' %':number.format(value)+' €'}</text>`}).join('');
  for(const line of lines) {
    const drawn=series.filter(p=>Number.isFinite(p[line.key]));
    if(drawn.length>1) html+=`<polyline points="${drawn.map(p=>`${x(p.time)},${y(p[line.key])}`).join(' ')}" stroke="${line.color}" stroke-width="3" fill="none" stroke-linecap="round"/>`;
    else if(drawn.length===1) html+=`<circle cx="${x(drawn[0].time)}" cy="${y(drawn[0][line.key])}" r="5" fill="${line.color}"/>`;
  }
  html+=`<text x="${pad.l}" y="${h-8}" fill="${cv('--muted')}" font-size="11">${escape(date(first))}</text>`;
  if(first!==last) html+=`<text x="${w-pad.r}" y="${h-8}" text-anchor="end" fill="${cv('--muted')}" font-size="11">${escape(date(last))}</text>`;
  svg.innerHTML=html;
}

const virtualPerformance = $('#portfolioPerformance') ? mountPortfolioPerformance($('#portfolioPerformance'), {
  fractionDigits: 2,
  resetId: 'resetPaperGraph',
  emptyMessage: 'Aucun historique virtuel disponible sur cette période'
}) : null;

const performanceCharts = $('#performanceCharts') ? mountPerformanceCharts($('#performanceCharts')) : null;
const envelopeChart = $('#envelopeChart') ? mountEnvelopeChart($('#envelopeChart')) : null;
const treemap = $('#holdingsTreemap') ? mountTreemap($('#holdingsTreemap')) : null;
// Comparison: performance lines of every selected portfolio are drawn by the main chart; bars per day / month / year below.
const comparisonBars = $('#comparisonBars') ? mountPerformanceCharts($('#comparisonBars'), { showLine: false }) : null;

const virtualTable = document.body.dataset.page==='virtual'?createPositionTable({
  table:$('#virtualPositionsTable'),body:$('#virtualPositions'),search:$('#virtualSearchInput'),groupButton:$('#virtualGroupToggle'),variationSelect:$('#virtualVariationSelect'),
  priceDigits:2, quantityDigits:2,
  emptyText:'Votre portefeuille virtuel est vide. Simulez un achat pour ajouter une position.',
  actions:p=>p.isCash?`<div class="position-row-actions"><button type="button" class="soft-button edit-cash" data-currency="${p.currency}" data-group="${escape(p.group)}">Modifier</button></div>`:`<div class="position-row-actions"><button type="button" class="soft-button edit-position" data-index="${p.originalIndex}">Modifier</button><button type="button" class="soft-button sell-position" data-index="${p.originalIndex}">Supprimer / vendre</button></div>`,
  onAction:event=>{const cash=event.target.closest('.edit-cash');if(cash)return openCashDialog(cash.dataset.group,cash.dataset.currency);const button=event.target.closest('.edit-position,.sell-position');if(button)openPosition(data.positions[Number(button.dataset.index)],button.classList.contains('edit-position')?'edit':'sell');}
}):null;

const allocations = document.body.dataset.page==='virtual'?{
  group: mountAllocation({donut:$('#groupDonut'),legend:$('#groupLegend'),idle:(items,total)=>({value:compactEuro(total),label:'Total'})}),
  sector: mountAllocation({donut:$('#sectorDonut'),legend:$('#sectorLegend'),idle:items=>({value:String(items.length),label:'secteurs'})}),
  asset: mountAllocation({donut:$('#assetDonut'),legend:$('#assetLegend'),idle:items=>({value:String(items.length),label:'lignes'})})
}:null;

/* Liquidities appear as ordinary lines of the investments table: one per envelope (EUR, and USD when held). */
function liquidityLines(account, envelopeList=[]) {
  const rate=account.usd_rate||1;
  const line=(group,currency,amount,fx)=>({
    id:currency==='USD'?'LIQUIDITY_USD':'LIQUIDITY_EURO',identifier:currency==='USD'?'LIQUIDITY_USD':'LIQUIDITY_EURO',
    name:currency==='USD'?'Liquidités (USD)':'Liquidités',symbol:currency,group,sector:'Liquidités',
    shares:amount,price:1,currency,fx,value:amount*fx,cost:amount*fx,totalReturn:0,totalReturnPercent:0,isCash:true
  });
  return envelopeList.flatMap(envelope=>[line(envelope.name,'EUR',envelope.cash||0,1),...(envelope.cashUsd>0?[line(envelope.name,'USD',envelope.cashUsd,rate)]:[])]);
}

const dividendChart = $('#dividendDonut') ? mountAllocation({donut:$('#dividendDonut'),legend:$('#dividendLegend'),idle:(items,total)=>({value:compactEuro(total),label:'12 mois'})}) : null;
function renderVirtualDividends() {
  const list=data.positions.flatMap(p=>(p.upcomingDividends||[]).map(event=>({p,event}))).sort((a,b)=>a.event.date.localeCompare(b.event.date));
  const total=list.reduce((sum,{p,event})=>sum+p.shares*event.amountPerShare,0);
  $('#dividendTotal').textContent=money.format(total);
  dividendChart.update(aggregate(list.map(({p,event})=>({id:p.identifier,name:p.name,value:p.shares*event.amountPerShare})),'id',(id,item)=>item.name),total);
  $('#dividendList').innerHTML=list.length?list.map(({p,event})=>{const day=new Date(`${event.date}T12:00:00`),source=event.sourceUrl?`<a href="${escape(event.sourceUrl)}" target="_blank" rel="noopener">${escape(event.source||'')}</a>`:escape(event.source||'');return `<div class="dividend-item"><div class="date-box"><strong>${day.getDate()}</strong>${day.toLocaleDateString((globalThis.LOCALE||'fr-FR'),{month:'short'}).replace('.','')}</div><div class="dividend-info"><div class="name"><img class="journal-icon" src="/icons/${encodeURIComponent(p.identifier)}.png" alt="" onerror="this.remove()">${escape(p.name)} <span class="account-pill">${escape(p.group)}</span></div><div class="meta">${number.format(p.shares)} parts · ${number.format(event.amountPerShare)} € / part · déclaré${source?' · '+source:''}</div></div><div class="dividend-amount">+ ${money.format(p.shares*event.amountPerShare)}</div></div>`}).join(''):'<p class="muted">Aucun dividende futur déclaré pour vos positions simulées.</p>';
}

const cashDialog=$('#cashDialog');
let editingCurrency='EUR',editingGroup='';
function openCashDialog(group,currency) {
  editingCurrency=currency;editingGroup=group;
  const envelope=(data.envelopes||[]).find(item=>item.name===group)||{};
  $('#cashTitle').textContent=`Liquidités ${currency} · ${group}`;
  $('#cashLabel').textContent=`Montant disponible (${currency==='USD'?'USD $':'EUR €'})`;
  $('#cashForm').elements.amount.value=currency==='USD'?(envelope.cashUsd||0):(envelope.cash||0);
  $('#cashError').textContent='';
  cashDialog.showModal();$('#cashForm').elements.amount.select();
}

// Autocomplete of envelopes and sectors: every value already typed in the real and virtual portfolios.
let savedOptions={groups:[],sectors:[]};
function loadSavedOptions() { return api('/api/suggestions').then(result=>{savedOptions=result;if(data?.account)fillOptions();}).catch(()=>{}); }
function fillOptions() {
  const fill=(id,values)=>{const unique=new Map();for(const value of values.filter(Boolean)){const key=value.toLocaleLowerCase();if(!unique.has(key)||unique.get(key)>value)unique.set(key,value);}$(id).replaceChildren(...[...unique.values()].sort((a,b)=>a.localeCompare(b)).map(value=>new Option(value)))};
  fill('#groupOptions',[...data.positions.map(p=>p.group),...savedOptions.groups,'Virtuel']);
  fill('#sectorOptions',[...data.positions.map(p=>p.sector),...savedOptions.sectors,'Actions générales']);
}

/* ---------- several virtual portfolios: header switcher and the Gestion view ---------- */
const currentBook = () => books.find(item => String(item.key) === book);
function nextBookName() {
  const names = new Set(books.map(item => item.name.toLowerCase()));
  let index = books.length + 1;
  while (names.has(`virtuel ${index}`)) index++;
  return `Virtuel ${index}`;
}

function switchBook(key) {
  if (busy || String(key) === book) return;
  book = String(key); storage.set('book', book); historyPage = 1;
  const url = new URL(location.href); url.searchParams.set('pf', book); history.replaceState(null, '', url);
  action($('#bookSwitcher'), async () => { await load(); message(`Portefeuille « ${currentBook()?.name || ''} » affiché.`); });
}

function renderBooks() {
  const switcher = $('#bookSwitcher');
  if (!switcher) return;
  const active = currentBook();
  switcher.replaceChildren(...books.map(item => new Option(item.name, item.key, false, String(item.key) === book)),
    new Option('＋ Nouveau portefeuille…', '__new'), new Option('⚙ Gérer les portefeuilles…', '__manage'));
  switcher.hidden = !books.length;
  $('#virtualTitle').textContent = active ? active.name : 'Mon portefeuille virtuel';
  $('#bookCreateForm').elements.name.value ||= nextBookName();
  $('#bookRows').innerHTML = books.map(item => {
    const current = String(item.key) === book;
    return `<tr class="${current ? 'book-current' : ''}"><td><strong>${escape(item.name)}</strong>${current ? '<small class="table-note">Affiché</small>' : ''}</td><td>${money.format(item.initialCash)}</td><td>${money.format(item.value)}</td><td class="${item.gain < 0 ? 'negative' : 'positive'}">${signed(item.gain)}<small class="table-note">${pct(item.gainPercent)}</small></td><td>${money.format(item.cash)}</td><td>${item.lines}</td><td>${item.operations}</td><td>${escape(date(item.createdAt))}</td><td><div class="position-row-actions">${current ? '' : `<button type="button" class="soft-button" data-book-open="${item.key}">Ouvrir</button>`}<button type="button" class="soft-button" data-book-rename="${item.key}">Renommer</button><button type="button" class="soft-button" data-book-delete="${item.key}">Supprimer</button></div></td></tr>`;
  }).join('') || '<tr><td colspan="9" class="empty-paper">Aucun portefeuille virtuel.</td></tr>';
}

async function bookAction(path, body, done) {
  const result = await api(path, body);
  books = result.portfolios || books;
  if (result.portfolio !== undefined && result.portfolio !== null) book = String(result.portfolio);
  else if (!books.some(item => String(item.key) === book)) book = books.length ? String(books[0].key) : '';
  storage.set('book', book);
  const url = new URL(location.href); url.searchParams.delete('pf'); history.replaceState(null, '', url);
  await load(); message(done);
}

/* ---------- envelopes and deposits of the displayed virtual portfolio (v1.5.2) ---------- */
function fillEnvelopeSelects(extra) {
  const names=(data?.envelopes||[]).map(envelope=>envelope.name);
  if(extra&&!names.includes(extra))names.push(extra);
  for(const select of document.querySelectorAll('.envelope-select')){
    const current=select.value;
    select.replaceChildren(...names.map(name=>new Option(name,name)));
    if(names.includes(current))select.value=current;
  }
}
function renderEnvelopes() {
  fillEnvelopeSelects();
  $('#envelopeRows').innerHTML=(data.envelopes||[]).map(envelope=>`<tr><td><strong>${escape(envelope.name)}</strong></td><td>${money.format(envelope.value)}</td><td>${money.format(envelope.cash||0)}${envelope.cashUsd>0?`<small class="table-note">${dollars.format(envelope.cashUsd)}</small>`:''}</td><td>${money.format(envelope.deposits)}</td><td class="${envelope.deposits>0&&envelope.value<envelope.deposits?'negative':'positive'}">${envelope.deposits>0?signed(envelope.value-envelope.deposits)+`<small class="table-note">${pct((envelope.value-envelope.deposits)/envelope.deposits*100)}</small>`:'—'}</td><td>${envelope.lines}</td><td><div class="position-row-actions"><button type="button" class="soft-button" data-envelope-cash="${escape(envelope.name)}">Liquidités</button><button type="button" class="soft-button" data-envelope-rename="${escape(envelope.name)}">Renommer</button><button type="button" class="soft-button" data-envelope-delete="${escape(envelope.name)}">Supprimer</button></div></td></tr>`).join('')||'<tr><td colspan="7" class="empty-paper">Aucune enveloppe.</td></tr>';
}

function renderVirtual() {
  const exists=!!data.account;
  // Without any virtual portfolio, only "Gestion" is shown: portfolios are created there.
  for(const button of document.querySelectorAll('#viewTabs [data-tab]')) button.hidden=!exists&&button.dataset.tab!=='manage';
  if(!exists&&location.hash!=='#manage') location.hash='manage';
  $('#envelopeSection').hidden=!exists;
  $('#resetSimulationButton').hidden=!exists;
  if(!exists) return;
  fillOptions();
  $('#resetPaperGraph').disabled=false;
  const {total} = performanceSummary(data.positions);
  virtualPerformance.update({
    series: data.series,
    value: data.value,
    latentGain: total.gain,
    latentGainPercent: total.percent,
    deposits: data.deposits || [],
    depositTotal: data.depositTotal || 0
  });
  performanceCharts.update([{ name: currentBook()?.name || 'Virtuel', color: '#e89d4c', series: data.series, deposits: data.deposits || [] }]);
  envelopeChart.update(data.accountSeries || {}, data.deposits || []);
  renderEnvelopes();
  $('#paperGain').textContent=signed(data.gain);
  $('#paperGainPercent').textContent=pct(data.gainPercent);
  $('#paperGain').className=data.gain<0?'negative':'positive';
  $('#paperGainPercent').className=data.gain<0?'negative':'positive';
  $('#initialCapital').textContent=`Capital de référence : ${money.format(data.account.initial_cash)} · créé le ${date(data.account.created_at)}`;
  const lines=data.positions.map((p,index)=>({
    ...p,id:p.identifier,symbol:p.quoteSymbol||p.identifier,originalIndex:index,
    price:p.quotePrice===null||p.quotePrice===undefined?p.price:p.quotePrice,currency:p.quoteCurrency||'EUR',
    totalReturn:p.gain,totalReturnPercent:p.gainPercent
  })).concat(liquidityLines(data.account,data.envelopes||[]));
  virtualTable.update(lines,data.value);
  treemap.update(lines, data.trades || []);
  allocations.group.update(aggregate(lines,'group'),data.value);
  allocations.sector.update(aggregate(lines,'sector'),data.value);
  allocations.asset.update(aggregate(lines,'id',(id,line)=>line.name||id),data.value);
  renderVirtualDividends();
  // Operations and deposits in one journal, most recent first.
  const journal=[...data.trades,...(data.deposits||[]).map(item=>({deposit:true,recorded_at:item.time,amount:item.amount,group_name:item.group}))].sort((a,b)=>b.recorded_at-a.recorded_at);
  const pages=Math.max(1,Math.ceil(journal.length/50));historyPage=Math.min(historyPage,pages);const operations=journal.slice((historyPage-1)*50,historyPage*50);
  $('#tradeHistory').innerHTML=operations.length?operations.map(t=>t.deposit?`<tr class="journal-deposit"><td>${date(t.recorded_at)}</td><td><span class="trade-side ${t.amount>=0?'deposit':'withdrawal'}">${t.amount>=0?'Versement':'Retrait'}</span></td><td><div class="journal-asset"><span class="journal-icon deposit-icon">€</span><div><strong>${escape(t.group_name)}</strong></div></div></td><td>—</td><td>—</td><td class="${t.amount>=0?'positive':'negative'}">${t.amount>=0?'+':'−'}${money.format(Math.abs(t.amount))}</td></tr>`:`<tr><td>${date(t.recorded_at)}</td><td><span class="trade-side ${t.side==='buy'?'buy':'sell'}">${t.side==='buy'?'Achat':t.side==='edit'?'Correction':'Vente'}</span></td><td>${journalAsset(t.identifier,t.name,t.group_name||'Virtuel')}</td><td>${number.format(t.shares)}</td><td>${journalPrice(t)}${t.side==='edit'?'<small class="table-note">Nouveau PRU</small>':''}</td><td>${t.currency==='USD'?dollars.format(t.shares*t.original_price)+'<small class="table-note">'+money.format(t.shares*t.price)+'</small>':money.format(t.shares*t.price)}${t.side==='edit'?'<small class="table-note">Coût corrigé, sans flux</small>':''}</td></tr>`).join(''):'<tr><td colspan="6" class="empty-paper">Vos opérations simulées et corrections apparaîtront ici.</td></tr>';
  const nav=$('#virtualTradePages');nav.innerHTML=pages>1?`<button type="button" data-page="${Math.max(1,historyPage-1)}" ${historyPage===1?'disabled':''}>←</button>${Array.from({length:pages},(_,i)=>i+1).filter(p=>p===1||p===pages||Math.abs(p-historyPage)<=1).map((p,i,a)=>`${i&&p-a[i-1]>1?'<span>…</span>':''}<button type="button" data-page="${p}" class="${p===historyPage?'active':''}" ${p===historyPage?'aria-current="page"':''}>${p}</button>`).join('')}<button type="button" data-page="${Math.min(pages,historyPage+1)}" ${historyPage===pages?'disabled':''}>→</button>`:'';
  nav.onclick=event=>{const button=event.target.closest('[data-page]');if(button&&!button.disabled){historyPage=Number(button.dataset.page);renderVirtual();}};
  renderPerformanceSummary(data.positions,$('#performanceSummary'),'BILAN DES POSITIONS',{value:data.value,depositTotal:data.depositTotal||0,envelopes:data.envelopes||[]});

}

function openPosition(position,mode) {
  if(busy) return;
  selectedPosition=position; positionMode=mode;
  const edit=mode==='edit';
  $('#positionDialogLabel').textContent=edit?'CORRIGER UNE POSITION':'VENTE DE LA POSITION';
  $('#positionDialogTitle').textContent=`${position.name} · ${position.group}`;
  $('#positionDialogInfo').textContent=edit?'Modifiez la quantité et le PRU. Cette correction ne déplace pas de liquidités. Vous pouvez ensuite réinitialiser le graphique si nécessaire.':`Vendre les ${number.format(position.shares)} actions et supprimer cette ligne ? Le produit de la vente sera ajouté à vos liquidités virtuelles et l’opération sera conservée dans le journal.`;
  $('#positionEditFields').hidden=!edit; $('#positionSellFields').hidden=edit; $('#positionMetaFields').hidden=!edit;
  fillEnvelopeSelects(position.group);$('#positionGroup').value=position.group; $('#positionSector').value=position.sector||'Actions générales';
  $('#positionShares').required=edit; $('#positionPru').required=edit; $('#positionSalePrice').required=!edit;
  $('#positionShares').disabled=!edit; $('#positionPru').disabled=!edit; $('#positionSalePrice').disabled=edit;
  positionEditCurrency=position.pruQuoteCurrency==='USD'?'USD':'EUR';
  const usdEdit=edit&&positionEditCurrency==='USD';
  $('#positionShares').value=position.shares; $('#positionPru').value=usdEdit?position.pruQuote:position.pru;
  $('#positionPruLabel').textContent=`PRU par action en ${usdEdit?'USD ($)':'EUR (€)'}`;
  $('#positionPruFxFields').hidden=!usdEdit;$('#positionPruFxRate').required=usdEdit;$('#positionPruFxRate').disabled=!usdEdit;
  $('#positionPruFxRate').value=usdEdit?(position.pruQuote>0?position.pru/position.pruQuote:position.quoteFx||1):'';
  $('#positionSalePrice').value=''; $('#saleProceeds').textContent=''; $('#positionError').textContent='';
  $('#positionSaleCurrency').value='EUR';$('#positionSaleCurrency').disabled=edit;
  $('#positionSalePriceLabel').textContent='Quel était le prix de vente par action en EUR ?';
  $('#positionSaleFxFields').hidden=true;$('#positionSaleFxRate').value='';$('#positionSaleFxRate').disabled=true;$('#positionSaleFxRate').required=false;
  if(!edit&&position.quoteCurrency==='USD') {
    $('#positionSaleCurrency').value='USD';$('#positionSaleFxFields').hidden=false;
    $('#positionSaleFxRate').disabled=false;$('#positionSaleFxRate').required=true;
    $('#positionSaleFxRate').value=position.quoteFx||'';
    $('#positionSalePriceLabel').textContent='Quel était le prix de vente par action en USD ($) ?';
  }
  $('#savePosition').textContent=edit?'Enregistrer la correction':'Confirmer la vente et supprimer';
  $('#positionSaleMode').value='all';$('#positionSaleMode').disabled=edit;$('#positionSaleShares').value='';
  $('#deletePositionLine').hidden=!edit;
  updateSaleMode();
  $('#positionDialog').showModal();
  (edit?$('#positionShares'):$('#positionSalePrice')).focus();
}

function updateSaleMode() {
  const partial=positionMode==='sell'&&$('#positionSaleMode').value==='partial';
  $('#positionSaleSharesField').hidden=!partial;
  $('#positionSaleShares').disabled=!partial;$('#positionSaleShares').required=partial;
  $('#positionSaleShares').max=selectedPosition.shares;
  if(positionMode==='sell') {
    $('#positionDialogInfo').textContent=`Disponible : ${number.format(selectedPosition.shares)} actions. ${partial?'Seule la quantité choisie sera vendue.':'Toute la position sera vendue et la ligne supprimée.'} Le produit de la vente sera ajouté aux liquidités virtuelles.`;
    $('#savePosition').textContent=partial?'Confirmer la vente':'Confirmer la vente et supprimer';
  }
  updateSalePreview();
}

function updateSalePreview() {
  const usd=$('#positionSaleCurrency').value==='USD';
  const shares=$('#positionSaleMode').value==='partial'?Number($('#positionSaleShares').value):selectedPosition?.shares;
  const price=Number($('#positionSalePrice').value),rate=usd?Number($('#positionSaleFxRate').value):1;
  const valid=selectedPosition&&shares>0&&shares<=selectedPosition.shares&&$('#positionSalePrice').value!==''&&Number.isFinite(price)&&price>=0&&Number.isFinite(rate)&&rate>0;
  const proceeds=valid?price*shares*rate:0;
  $('#saleProceeds').textContent=valid?`Produit de vente : ${usd?dollars.format(price*shares)+' ≈ ':''}${money.format(proceeds)} · Plus / moins-value réalisée : ${signed(proceeds-selectedPosition.cost*shares/selectedPosition.shares)}`:'';
}

async function loadSaleFx() {
  const position=selectedPosition,previous=$('#positionSaleFxRate').value;
  $('#positionError').textContent='';
  try {
    const fx=await api('/api/virtual/fx?currency=USD');
    if(selectedPosition===position&&positionMode==='sell'&&$('#positionDialog').open&&$('#positionSaleCurrency').value==='USD'&&$('#positionSaleFxRate').value===previous) $('#positionSaleFxRate').value=fx.rate;
    updateSalePreview();
  } catch(error) { $('#positionError').textContent=error.message; }
}

function updateTradePreview() {
  const form=$('#tradeForm'),usd=form.elements.currency.value==='USD';
  const price=Number(form.elements.price.value),shares=Number(form.elements.shares.value),rate=usd?Number(form.elements.fxRate.value):1;
  $('#tradeTotal').textContent=price>0&&shares>0&&rate>0?`Montant simulé : ${usd?dollars.format(price*shares)+' ≈ ':''}${money.format(price*shares*rate)}${usd?' · taux utilisé : '+number.format(rate)+' EUR pour 1 USD':''}`:'';
}

async function loadTradeFx() {
  const previous=$('#tradeForm').elements.fxRate.value;
  const fx=await api('/api/virtual/fx?currency=USD');
  if($('#tradeForm').elements.currency.value==='USD' && $('#tradeForm').elements.fxRate.value===previous) $('#tradeForm').elements.fxRate.value=fx.rate;
  updateTradePreview();
}

async function lookupTrackerQuote(explicit = false, requestedEditVersion = tradeEditVersion) {
  clearTimeout(quoteLookupTimer);
  if(quoteController)quoteController.abort();
  const sequence=++quoteSequence,form=$('#tradeForm'),identifier=form.elements.identifier.value.trim();
  if(!identifier) { if(explicit)throw new Error('Indiquez d’abord un ticker ou un ISIN.');return; }
  const editVersion=requestedEditVersion;
  const controller=new AbortController();quoteController=controller;
  $('#quoteStatus').textContent='Recherche du cours et de la devise du tracker…';
  try {
    const quote=await api('/api/virtual/quote?identifier='+encodeURIComponent(identifier),undefined,{signal:controller.signal});
    if(sequence!==quoteSequence||form.elements.identifier.value.trim()!==identifier)return;
    quoteName=quote.name;
    if(editVersion===tradeEditVersion) {
      const currency=quote.currency==='USD'?'USD':'EUR',usd=currency==='USD';
      form.elements.currency.value=currency;form.elements.fxRate.required=usd;form.elements.fxRate.disabled=!usd;
      $('#tradeFxFields').hidden=!usd;$('#tradePriceLabel').textContent=`Prix simulé / part (${currency}${usd?' $':' €'})`;
      form.elements.fxRate.value=usd?quote.fxRate:'';
      form.elements.price.value=(quote.currency===currency?quote.originalPrice:quote.priceEur).toFixed(6);
    }
    $('#quoteStatus').textContent=`${quote.name} · ${quote.identifier} · ${formatNativePrice(quote.originalPrice,quote.currency,'code',2)}${quote.currency!=='EUR'?' ≈ '+money.format(quote.priceEur):''}${quote.quotedAt?' · cours du '+date(quote.quotedAt*1000):''}. ${quote.currency==='EUR'||quote.currency==='USD'?'Devise de cotation détectée.':'Saisie de simulation convertie en EUR.'} Prix modifiable pour la simulation.`;
    updateTradePreview();
  } catch(error) {
    if(error.name==='AbortError'||sequence!==quoteSequence)return;
    $('#quoteStatus').textContent=error.message;
    if(explicit)throw error;
  }
}

/* Percent change of every portfolio corrected for its deposits (time-weighted): money put in is not performance.
   Each line starts at its own first observation; values are carried forward between observations. */
function adjustedComparison(real,virtuals) {
  const entries=[['real',adjustForDeposits(real.series,real.deposits)],...virtuals.map(v=>['v'+v.key,adjustForDeposits(v.series,v.deposits)])].filter(([,points])=>points.length);
  if(entries.length<2) return [];
  const times=[...new Set(entries.flatMap(([,points])=>points.map(point=>point.time)))].sort((a,b)=>a-b);
  const cursor={};
  return times.map(time=>{
    const point={time};
    for(const [key,points] of entries){
      let i=cursor[key]??-1;
      while(i+1<points.length&&points[i+1].time<=time)i++;
      cursor[key]=i;
      point[key]=i<0?null:(points[i].value/points[0].value-1)*100;
    }
    return point;
  });
}

function renderComparison() {
  const real=data.real, virtuals=(data.virtuals||[]).filter(v=>v.account);
  const selected=new Set(comparedBooks);
  const colorOf=key=>VIRTUAL_COLORS[Math.max(0,books.findIndex(item=>String(item.key)===String(key)))%VIRTUAL_COLORS.length];
  // Chips: every virtual portfolio can be added to or removed from the chart.
  $('#comparisonBooks').innerHTML=books.map(item=>{const on=selected.has(String(item.key));return `<button type="button" class="book-chip${on?' active':''}" data-compare="${item.key}" aria-pressed="${on}"><i class="legend-dot" style="background:${colorOf(item.key)}"></i>${escape(item.name)}</button>`}).join('')+(books.length?'':'<span class="muted">Aucun portefeuille virtuel.</span>');
  $('#comparisonEmpty').hidden=!!virtuals.length && !!real.assets.length;
  $('#comparisonEmpty').innerHTML=!books.length?'Créez votre portefeuille <a href="/virtuel.html">virtuel</a> pour commencer la comparaison.':!virtuals.length?'Sélectionnez au moins un portefeuille virtuel à comparer.':!real.assets.length?'Importez vos positions dans le <a href="/index.html">portefeuille réel</a> pour comparer les portefeuilles.':'';
  const series=comparisonSeriesForPeriod(adjustedComparison(real,virtuals),selectedComparisonRange), latest=series[series.length-1];
  const startOf=key=>series.find(point=>Number.isFinite(point[key]));
  const periodLabel=comparisonPeriods[selectedComparisonRange].label;
  for(const button of document.querySelectorAll('#comparisonRangeTabs button')) {
    const active=button.dataset.range===selectedComparisonRange;
    button.classList.toggle('active',active);button.setAttribute('aria-pressed',String(active));
  }
  const lines=[{key:'real',color:'#839ef6',name:'Réel'},...virtuals.map(v=>({key:'v'+v.key,color:colorOf(v.key),name:v.name}))];
  $('#comparisonLegend').innerHTML=lines.map(line=>`<span><i class="legend-dot" style="background:${line.color}"></i> ${escape(line.name)}</span>`).join('');
  const kpi=(label,color,value,performance,note='')=>`<article class="card"><span><i class="legend-dot" style="background:${color}"></i> ${escape(label)}</span><strong>${value}</strong><small>${performance}${note}</small></article>`;
  $('#comparisonKpis').innerHTML=kpi('Portefeuille réel','#839ef6',money.format(real.value),latest?pct(latest.real):'—',` · ${periodLabel}`)+virtuals.map(v=>{
    // The gap is measured over the same window: since this portfolio's first point in the period.
    const value=latest?latest['v'+v.key]:undefined, start=startOf('v'+v.key);
    const realSince=start&&latest&&Number.isFinite(start.real)?((100+latest.real)/(100+start.real)-1)*100:undefined;
    const gap=Number.isFinite(value)&&Number.isFinite(realSince)?value-realSince:undefined;
    const since=start&&series[0]&&start.time>series[0].time?` · depuis le ${date(start.time)}`:'';
    return kpi(v.name,colorOf(v.key),money.format(v.value),Number.isFinite(value)?pct(value):'—',(Number.isFinite(gap)?` · écart ${gap>=0?'+':''}${number.format(gap)} points vs réel`:'')+since);
  }).join('');
  $('#comparisonKpis').style.gridTemplateColumns=`repeat(${Math.min(4,virtuals.length+1)},minmax(0,1fr))`;
  $('#comparisonChart').setAttribute('aria-label',`Comparaison des portefeuilles en pourcentage sur la période ${periodLabel}`);
  $('#valuationWarning').hidden=!real.issues.length && !virtuals.some(v=>(v.positions||[]).some(p=>!p.quoteAvailable));
  // Same chart engine as the dashboards: real time axis (hours on 1J) and a tooltip listing every portfolio.
  const svg=$('#comparisonChart');
  if(!svg.nextElementSibling?.classList.contains('perf-tooltip')) svg.insertAdjacentHTML('afterend','<div class="chart-tooltip perf-tooltip" hidden></div>');
  if(!svg.parentElement.classList.contains('perf-wrap')) { const wrap=document.createElement('div'); wrap.className='chart-wrap perf-wrap comparison-wrap'; svg.before(wrap); wrap.append(svg,svg.nextElementSibling); }
  const comparisonLines=lines.map(line=>({...line,points:series.filter(point=>Number.isFinite(point[line.key])).map(point=>({time:point.time,value:point[line.key]}))}));
  const redraw=()=>drawLines(svg,svg.nextElementSibling,comparisonLines);
  redraw();
  if(!svg.dataset.observed){svg.dataset.observed='1';new ResizeObserver(()=>comparisonRedraw?.()).observe(svg);}
  comparisonRedraw=redraw;
  comparisonBars.update([{name:'Réel',color:'#839ef6',series:real.series||[],deposits:real.deposits||[]},...virtuals.map(v=>({name:v.name,color:colorOf(v.key),series:v.series||[],deposits:v.deposits||[]}))]);
  $('#comparisonSummaries').replaceChildren();
  const summary=(positions,title,book)=>{const node=document.createElement('section');node.className='card performance-summary';$('#comparisonSummaries').append(node);renderPerformanceSummary(positions,node,title,{value:book.value,depositTotal:book.depositTotal||0,envelopes:book.envelopes||[]});};
  summary(real.assets,'PORTEFEUILLE RÉEL',real);
  for(const v of virtuals) summary(v.positions||[],v.name.toUpperCase(),v);
}

async function load(refresh=false) {
  const comparison=document.body.dataset.page==='comparison';
  window.freenarySync?.start();
  try {
    data=await api(comparison
      ?'/api/comparison?portfolios='+encodeURIComponent(comparedBooks.join(','))+(refresh?'&refresh=1':'')
      :'/api/virtual?portfolio='+encodeURIComponent(book)+(refresh?'&refresh=1':''));
  } finally { window.freenarySync?.end(); }
  books=data.portfolios||[];
  if(comparison) { comparedBooks=(data.selected||[]).map(String); storage.set('compare',comparedBooks.join(',')); renderComparison(); }
  else { book=String(data.portfolio??''); if(books.length) storage.set('book',book); renderBooks(); renderVirtual(); }
}

async function action(button, task) {
  if(busy) return;
  busy=true; button.disabled=true;
  try { message(''); await task(); }
  catch(error) { message(error.message,true); }
  finally { busy=false; button.disabled=false; }
}

$('#refreshButton').addEventListener('click',event=>action(event.currentTarget,async()=>{await load(true);message('Valeurs actualisées.');}));
if($('#comparisonBooks')) $('#comparisonBooks').addEventListener('click',event=>{
  const chip=event.target.closest('[data-compare]');
  if(!chip||busy) return;
  const key=chip.dataset.compare;
  comparedBooks=comparedBooks.includes(key)?comparedBooks.filter(item=>item!==key):[...comparedBooks,key];
  if(!comparedBooks.length) { message('Gardez au moins un portefeuille virtuel dans la comparaison.',true); comparedBooks=[key]; return; }
  storage.set('compare',comparedBooks.join(','));
  action(chip,()=>load());
});
if($('#comparisonRangeTabs')) $('#comparisonRangeTabs').addEventListener('click',event=>{
  const button=event.target.closest('button[data-range]');
  if(!button||!data||!comparisonPeriods[button.dataset.range]) return;
  selectedComparisonRange=button.dataset.range;setView('comparison.range',selectedComparisonRange);renderComparison();
});

if($('#bookCreateForm')) {
  $('#resetSimulationButton').addEventListener('click',()=>{
    if(busy||!data.account) return;
    $('#resetSimulationCapital').value=Math.max(.01,data.account.initial_cash||10000).toFixed(2);
    $('#resetSimulationError').textContent='';$('#resetSimulationDialog').showModal();$('#resetSimulationCapital').focus();
  });
  for(const selector of ['#closeResetSimulation','#cancelResetSimulation']) $(selector).addEventListener('click',()=>{if(!busy)$('#resetSimulationDialog').close();});
  $('#resetSimulationDialog').addEventListener('cancel',event=>{if(busy)event.preventDefault();});
  $('#resetSimulationForm').addEventListener('submit',event=>{event.preventDefault();action($('#confirmResetSimulation'),async()=>{
    $('#resetSimulationError').textContent='';
    try {
      await api('/api/virtual/reset-simulation',{confirmed:true,initialCash:$('#resetSimulationCapital').value});
      $('#resetSimulationDialog').close();
      $('#tradeForm').reset();$('#tradeForm').elements.fxRate.required=false;$('#tradeForm').elements.fxRate.disabled=true;
      clearTimeout(quoteLookupTimer);quoteSequence++;tradeEditVersion++;if(quoteController)quoteController.abort();
      $('#tradeFxFields').hidden=true;$('#tradePriceLabel').textContent='Prix simulé / part (EUR €)';quoteName='';selectedPosition=undefined;
      $('#quoteStatus').textContent='';updateTradePreview();
      await load();message('Simulation virtuelle réinitialisée avec le nouveau capital.');
    } catch(error) { if($('#resetSimulationDialog').open)$('#resetSimulationError').textContent=error.message;else message(error.message,true); }
  });});
  $('#resetPaperGraph').addEventListener('click',event=>action(event.currentTarget,async()=>{
    if(!window.confirm('Réinitialiser le graphique du portefeuille virtuel ? Son historique sera effacé et repartira de la valeur actuelle. Les positions, liquidités et opérations seront conservées.')) return;
    await api('/api/virtual/reset-graph',{confirmed:true});await load();message('Graphique du portefeuille virtuel réinitialisé.');
  }));
  for(const selector of ['#closePositionDialog','#cancelPositionDialog']) $(selector).addEventListener('click',()=>{if(!busy)$('#positionDialog').close();});
  $('#positionDialog').addEventListener('cancel',event=>{if(busy)event.preventDefault();});
  $('#positionSaleMode').addEventListener('change',updateSaleMode);
  $('#deletePositionLine').addEventListener('click',event=>{
    const position=selectedPosition;
    if(!position||!window.confirm(`Supprimer la ligne « ${position.name} » (${position.group}) ? Les liquidités ne sont pas modifiées. Pour une vraie vente, utilisez « Supprimer / vendre ».`))return;
    action(event.currentTarget,async()=>{
      try{await api('/api/virtual/position/delete',{identifier:position.identifier,group:position.group,confirmed:true});$('#positionDialog').close();await load();message('Ligne supprimée.');}
      catch(error){$('#positionError').textContent=error.message;}
    });
  });
  $('#positionSaleShares').addEventListener('input',updateSalePreview);
  $('#positionSalePrice').addEventListener('input',updateSalePreview);
  $('#positionSaleFxRate').addEventListener('input',updateSalePreview);
  $('#saleFxButton').addEventListener('click',event=>action(event.currentTarget,loadSaleFx));
  $('#positionSaleCurrency').addEventListener('change',()=>{
    const usd=$('#positionSaleCurrency').value==='USD';
    $('#positionSalePrice').value='';$('#positionSaleFxRate').value='';$('#positionSaleFxRate').required=usd;$('#positionSaleFxRate').disabled=!usd;
    $('#positionSaleFxFields').hidden=!usd;$('#positionSalePriceLabel').textContent=`Quel était le prix de vente par action en ${usd?'USD ($)':'EUR (€)'} ?`;
    updateSalePreview();if(usd)action($('#saleFxButton'),loadSaleFx);
  });
  $('#positionForm').addEventListener('submit',event=>{event.preventDefault();action($('#savePosition'),async()=>{
    $('#positionError').textContent='';
    try {
      const payload={identifier:selectedPosition.identifier,group:selectedPosition.group};
      if(positionMode==='edit') await api('/api/virtual/position/edit',{...payload,newGroup:$('#positionGroup').value,sector:$('#positionSector').value,shares:$('#positionShares').value,pru:$('#positionPru').value,currency:positionEditCurrency,fxRate:$('#positionPruFxRate').value});
      else await api('/api/virtual/position/sell',{...payload,sellAll:$('#positionSaleMode').value==='all',shares:$('#positionSaleMode').value==='all'?1:$('#positionSaleShares').value,price:$('#positionSalePrice').value,currency:$('#positionSaleCurrency').value,fxRate:$('#positionSaleFxRate').value,confirmed:true});
      $('#positionDialog').close();await load();message(positionMode==='edit'?'Position corrigée.':'Vente enregistrée.');
    } catch(error) { if($('#positionDialog').open)$('#positionError').textContent=error.message;else message(error.message,true); }
  });});
  for(const selector of ['#bookCreateForm']) $(selector).addEventListener('submit',event=>{event.preventDefault();const form=event.currentTarget;action(form.querySelector('button[type="submit"]'),async()=>{
    await bookAction('/api/virtual/portfolios/create',{name:form.elements.name.value,initialCash:form.elements.initialCash.value},`Portefeuille « ${form.elements.name.value.trim()} » créé.`);
    form.elements.name.value=nextBookName();
  });});
  $('#bookSwitcher').addEventListener('change',event=>{
    const value=event.target.value;
    if(value==='__new'||value==='__manage') {
      event.target.value=book;
      location.hash='manage';
      if(value==='__new') $('#bookCreateForm').elements.name.select();
      return;
    }
    switchBook(value);
  });
  $('#virtualDepositForm').addEventListener('submit',event=>{event.preventDefault();const form=event.currentTarget;action(form.querySelector('button[type="submit"]'),async()=>{
    await api('/api/virtual/deposit',{group:form.elements.group.value,amount:form.elements.amount.value});
    form.elements.amount.value='';await load();message('Versement enregistré.');
  });});
  $('#envelopeCreateForm').addEventListener('submit',event=>{event.preventDefault();const form=event.currentTarget;action(form.querySelector('button[type="submit"]'),async()=>{
    await api('/api/virtual/envelope',{action:'create',name:form.elements.name.value});
    const name=form.elements.name.value.trim();form.reset();await load();message(`Enveloppe « ${name} » créée.`);
  });});
  $('#envelopeRows').addEventListener('click',event=>{
    const button=event.target.closest('button');if(!button)return;
    if(button.dataset.envelopeCash!==undefined)return openCashDialog(button.dataset.envelopeCash,'EUR');
    const name=button.dataset.envelopeRename??button.dataset.envelopeDelete;
    if(button.dataset.envelopeRename!==undefined){
      const next=window.prompt('Nouveau nom de l’enveloppe',name);if(next===null||next.trim()===name)return;
      return action(button,async()=>{await api('/api/virtual/envelope',{action:'rename',name,newName:next});await load();message('Enveloppe renommée.');});
    }
    if(!window.confirm(`Supprimer l’enveloppe « ${name} » ?`))return;
    action(button,async()=>{await api('/api/virtual/envelope',{action:'delete',name});await load();message('Enveloppe supprimée.');});
  });
  $('#bookRows').addEventListener('click',event=>{
    const button=event.target.closest('button');
    if(!button) return;
    const key=button.dataset.bookOpen??button.dataset.bookRename??button.dataset.bookDelete;
    const target=books.find(item=>String(item.key)===key);
    if(!target) return;
    if(button.dataset.bookOpen!==undefined) return switchBook(key);
    if(button.dataset.bookRename!==undefined) {
      const name=window.prompt('Nouveau nom du portefeuille virtuel',target.name);
      if(name===null||name.trim()===target.name) return;
      return action(button,()=>bookAction('/api/virtual/portfolios/rename',{portfolio:key,name},`Portefeuille renommé en « ${name.trim()} ».`));
    }
    if(!window.confirm(`Supprimer le portefeuille virtuel « ${target.name} » ? Ses positions, son journal et l’historique de son graphique seront effacés définitivement.`)) return;
    action(button,()=>bookAction('/api/virtual/portfolios/delete',{portfolio:key,confirmed:true},`Portefeuille « ${target.name} » supprimé.`));
  });
  $('#tradeForm').addEventListener('submit',event=>{event.preventDefault();const form=event.currentTarget;action($('#tradeSubmit'),async()=>{
    const isPrivate=privateToggle.isPrivate();
    await api('/api/virtual/trade',{private:isPrivate,identifier:form.elements.identifier.value,group:form.elements.group.value,sector:form.elements.sector.value,side:form.elements.side.value,shares:form.elements.shares.value,price:form.elements.price.value,currency:form.elements.currency.value,fxRate:form.elements.fxRate.value,name:isPrivate?form.elements.identifier.value:quoteName});
    await load(); loadSavedOptions(); if(isPrivate)privateTab.refresh(); form.elements.shares.value=''; updateTradePreview(); message('Opération simulée enregistrée.');
  });});
  $('#quoteButton').addEventListener('click',event=>action(event.currentTarget,()=>lookupTrackerQuote(true)));
  // Private ISINs: a name instead of an ISIN, never quoted, priced by hand in the "ISIN privés" tab.
  privateToggle=mountPrivateToggle({form:$('#tradeForm'),label:$('#tradeIdentifierLabel'),quoteButton:$('#quoteButton'),status:$('#quoteStatus'),onChange:()=>{clearTimeout(quoteLookupTimer);quoteSequence++;quoteName='';$('#tradeForm').elements.price.value='';$('#tradeForm').elements.fxRate.value='';updateTradePreview();}});
  privateTab=mountPrivateTab({rows:'#privateRows',onChange:()=>load(),onLoaded:assets=>privateToggle.setNames(assets.map(asset=>asset.name)),message});
  $('#tradeForm').elements.identifier.addEventListener('input',()=>{
    if(privateToggle.isPrivate())return;
    clearTimeout(quoteLookupTimer);quoteSequence++;quoteName='';if(quoteController)quoteController.abort();
    $('#tradeForm').elements.price.value='';$('#tradeForm').elements.fxRate.value='';updateTradePreview();
    $('#quoteStatus').textContent='';
    const version=tradeEditVersion;
    if($('#tradeForm').elements.identifier.value.trim().length>=2)quoteLookupTimer=setTimeout(()=>lookupTrackerQuote(false,version),600);
  });
  for(const name of ['price','fxRate']) $('#tradeForm').elements[name].addEventListener('input',()=>{tradeEditVersion++;updateTradePreview();});
  $('#tradeForm').elements.shares.addEventListener('input',updateTradePreview);
  $('#fxButton').addEventListener('click',event=>action(event.currentTarget,loadTradeFx));
  $('#tradeForm').elements.currency.addEventListener('change',()=>{
    tradeEditVersion++;
    const form=$('#tradeForm'),usd=form.elements.currency.value==='USD';
    form.elements.price.value='';form.elements.fxRate.value='';
    form.elements.fxRate.required=usd;form.elements.fxRate.disabled=!usd;
    $('#tradeFxFields').hidden=!usd;$('#tradePriceLabel').textContent=usd?'Prix simulé / part (USD $)':'Prix simulé / part (EUR €)';
    $('#quoteStatus').textContent='';
    updateTradePreview();if(usd)action($('#fxButton'),loadTradeFx);
  });
}

if($('#cashForm')) {
  for(const selector of ['#closeCash','#cancelCash']) $(selector).addEventListener('click',()=>cashDialog.close());
  $('#cashForm').addEventListener('submit',event=>{event.preventDefault();action($('#cashForm').querySelector('button[type="submit"]'),async()=>{
    try {
      await api('/api/virtual/cash',{group:editingGroup,currency:editingCurrency,amount:$('#cashForm').elements.amount.value});
      cashDialog.close();await load();message('Liquidités mises à jour.');
    } catch(error) { if(cashDialog.open)$('#cashError').textContent=error.message;else message(error.message,true); }
  });});
}
if($('#viewTabs')) mountTabs($('#viewTabs'),{initial:'value'});

async function boot() {
  try {
    const {user}=await api('/api/auth/me');
    $('#accountButton').textContent=user.name.split(/\s+/).map(s=>s[0]).join('').slice(0,2).toUpperCase();
    await load();
    if(document.body.dataset.page==='virtual') { loadSavedOptions(); privateTab?.refresh().catch(()=>{}); }
  } catch(error) { message(error.message,true); }
}
boot();
setInterval(()=>{if(!busy&&!document.hidden)action($('#refreshButton'),()=>load());},5*60_000); // live prices while the page is open
