import { createPositionTable } from '/positions.js?v=20261202-operation-history-v1';
import { nativePriceOnlyMarkup } from '/quotes.js?v=20261202-operation-history-v1';
import { renderPerformanceSummary } from '/stats.js?v=20261202-operation-history-v1';
const euro = new Intl.NumberFormat('fr-FR', { style: 'currency', currency: 'EUR', maximumFractionDigits: 0 });
const operationEuros = new Intl.NumberFormat('fr-FR', {style:'currency',currency:'EUR',maximumFractionDigits:4});
const operationNumber = new Intl.NumberFormat('fr-FR', {maximumFractionDigits:8});
const dollars = new Intl.NumberFormat('fr-FR', { style: 'currency', currency: 'USD', currencyDisplay:'code', maximumFractionDigits: 2 });
const decimal = new Intl.NumberFormat('fr-FR', { maximumFractionDigits: 2 });
const compact = new Intl.NumberFormat('fr-FR', { notation: 'compact', maximumFractionDigits: 1 });
const colors = ['#839ef6','#e78acb','#eaa65b','#aa8cf2','#5fc4a5','#e56c66','#78b9d2','#d4bd5d'];
const periods = { '1d': ['sur 1 jour', 864e5], '7d': ['sur 7 jours', 7*864e5], '1m': ['sur 1 mois', 30*864e5], '3m': ['sur 3 mois', 91*864e5], '6m': ['sur 6 mois', 183*864e5], ytd: ['depuis janvier', 'ytd'], '1y': ['sur 1 an', 365*864e5], all: ['depuis le début', Infinity] };
let portfolio;
let currentUser;
let selectedRange = '1d';
const allocationSelection = { group: null, sector: null };

const $ = selector => document.querySelector(selector);
const $$ = selector => [...document.querySelectorAll(selector)];
const escapeHtml = value => String(value).replace(/[&<>'"]/g, char => ({'&':'&amp;','<':'&lt;','>':'&gt;',"'":'&#039;','"':'&quot;'}[char]));
const pct = value => Number.isFinite(value) ? `${value >= 0 ? '+' : ''}${decimal.format(value)} %` : '—';
const signedEuro = value => Number.isFinite(value) ? `${value >= 0 ? '+' : '−'}${euro.format(Math.abs(value))}` : '—';
const money = value => Number.isFinite(value) ? euro.format(value) : '—';
const assetIcon = asset => asset.isCash?'<span class="asset-icon fallback-icon">€</span>':`<img class="asset-icon" src="${asset.icon}" alt="" onerror="this.hidden=true;this.nextElementSibling.hidden=false"><span class="asset-icon fallback-icon" hidden>${escapeHtml((asset.symbol ? asset.symbol.slice(0,2) : '')||'•')}</span>`;

function aggregate(items, key) {
  const map = new Map();
  items.filter(item => Number.isFinite(item.value)).forEach(item => map.set(item[key], (map.get(item[key]) || 0) + item.value));
  return [...map.entries()].map(([name, value]) => ({ name, value })).sort((a,b) => b.value-a.value);
}

function donut(element, items, total, kind) {
  const center=element.firstElementChild;
  if (!items.length || !total) { element.style.background='#eceee9'; center.innerHTML='<strong>—</strong><span>Aucune donnée</span>'; element.onclick=null; return; }
  let cursor = 0;
  const slices = items.map((item, i) => {
    const start = cursor; cursor += item.value / total * 100;
    return `${colors[i % colors.length]} ${start}% ${cursor}%`;
  });
  element.style.background = `conic-gradient(${slices.join(',')})`;
  const selected=items.find(item=>item.name===allocationSelection[kind]);
  center.innerHTML=selected?`<strong>${decimal.format(selected.value/total*100)} %</strong><span title="${escapeHtml(selected.name)}">${escapeHtml(selected.name)}</span>`:`<strong>${kind==='group'?compact.format(total)+' €':items.length}</strong><span>${kind==='group'?'Total':'secteurs'}</span>`;
  element.setAttribute('aria-label', selected?`${selected.name}, ${decimal.format(selected.value/total*100)} %`:'Cliquer sur une couleur pour afficher son détail');
  element.onclick=event=>{const rect=element.getBoundingClientRect(),x=event.clientX-(rect.left+rect.width/2),y=event.clientY-(rect.top+rect.height/2);let angle=(Math.atan2(y,x)*180/Math.PI+90+360)%360,cumulative=0;const index=items.findIndex(item=>{cumulative+=item.value/total*360;return angle<=cumulative});allocationSelection[kind]=items[Math.max(0,index)].name;renderAllocation(kind,items,total)};
}

function renderLegend(element, items, total, kind) {
  element.innerHTML = items.length?items.map((item, i) => `<button type="button" class="legend-row${allocationSelection[kind]===item.name?' selected':''}" data-name="${escapeHtml(item.name)}"><i class="legend-dot" style="background:${colors[i%colors.length]}"></i><span class="legend-name">${escapeHtml(item.name)}</span><span class="legend-value"><strong>${euro.format(item.value)}</strong><span>${decimal.format(item.value/total*100)} %</span></span></button>`).join(''):'<span class="muted">Aucune donnée à répartir.</span>';
  element.querySelectorAll('.legend-row').forEach(row=>row.addEventListener('click',()=>{allocationSelection[kind]=row.dataset.name;renderAllocation(kind,items,total)}));
}

function renderAllocation(kind,items,total) {
  const prefix=kind==='group'?'group':'sector';
  donut($(`#${prefix}Donut`),items,total,kind);
  renderLegend($(`#${prefix}Legend`),items,total,kind);
}

function filteredSeries() {
  const series = portfolio.series || [];
  const now = Date.now();
  const period = periods[selectedRange][1];
  let start = period === 'ytd' ? new Date(new Date().getFullYear(),0,1).getTime() : period === Infinity ? 0 : now-period;
  let result = series.filter(point => point.time >= start);
  return result;
}

function drawChart() {
  $('#chartTooltip').hidden = true;
  const svg = $('#mainChart');
  const series = filteredSeries();
  if (series.length < 2) {svg.setAttribute('viewBox','0 0 800 260');svg.innerHTML=series.length?'<line x1="70" y1="160" x2="730" y2="160" stroke="#eceeea" stroke-dasharray="4 5"/><circle cx="400" cy="160" r="5" fill="#e89d4c"/><text x="400" y="205" text-anchor="middle" fill="#8d938f" font-size="12">Le suivi commence avec la valeur enregistrée aujourd’hui</text>':'<text x="400" y="135" text-anchor="middle" fill="#8d938f" font-size="12">Importez un CSV pour commencer le suivi</text>';$('#rangeGain').textContent=euro.format(0);$('#rangePercent').textContent=pct(0);$('#periodLabel').textContent=periods[selectedRange][0];return;}
  const w = svg.clientWidth || 800, h = svg.clientHeight || 260, pad = {t:18,r:8,b:25,l:56};
  const values = series.map(p=>p.value), min = Math.min(...values), max = Math.max(...values), spread = max-min || max*.02;
  const lo=min-spread*.12, hi=max+spread*.12;
  const x=i=>pad.l+i/(series.length-1)*(w-pad.l-pad.r), y=v=>pad.t+(hi-v)/(hi-lo)*(h-pad.t-pad.b);
  const pts=series.map((p,i)=>`${x(i)},${y(p.value)}`).join(' ');
  const area=`${x(0)},${h-pad.b} ${pts} ${x(series.length-1)},${h-pad.b}`;
  const grid=Array.from({length:4},(_,i)=>{const yy=pad.t+i*(h-pad.t-pad.b)/3;const val=hi-i*(hi-lo)/3;return `<line x1="${pad.l}" y1="${yy}" x2="${w-pad.r}" y2="${yy}" stroke="#eceeea" stroke-dasharray="4 5"/><text x="${pad.l-10}" y="${yy+4}" text-anchor="end" fill="#9aa09c" font-size="10">${compact.format(val)} €</text>`}).join('');
  const labels=[0,Math.floor((series.length-1)/2),series.length-1].map((i,n)=>`<text x="${x(i)}" y="${h-4}" text-anchor="${n===0?'start':n===2?'end':'middle'}" fill="#9aa09c" font-size="10">${new Date(series[i].time).toLocaleDateString('fr-FR',{day:'2-digit',month:'short'})}</text>`).join('');
  svg.setAttribute('viewBox',`0 0 ${w} ${h}`);
  svg.innerHTML=`<defs><linearGradient id="area" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#eaa65b" stop-opacity=".24"/><stop offset="1" stop-color="#eaa65b" stop-opacity="0"/></linearGradient></defs>${grid}<polygon points="${area}" fill="url(#area)"/><polyline points="${pts}" fill="none" stroke="#e89d4c" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/><line id="hoverLine" visibility="hidden" y1="${pad.t}" y2="${h-pad.b}" stroke="#d59c59" stroke-dasharray="3 3"/><circle id="hoverDot" visibility="hidden" r="4" fill="#e89d4c" stroke="#fff" stroke-width="2"/>${labels}<rect id="chartHit" x="${pad.l}" y="${pad.t}" width="${w-pad.l-pad.r}" height="${h-pad.t-pad.b}" fill="transparent"/>`;
  const first=series[0].value,last=series[series.length-1].value,gain=last-first,percent=first?gain/first*100:0;
  $('#rangeGain').textContent=signedEuro(gain); $('#rangePercent').textContent=pct(percent); $('#periodLabel').textContent=periods[selectedRange][0];
  [$('#rangeGain'),$('#rangePercent')].forEach(el=>el.classList.toggle('loss',gain<0));
  $('#chartHit').addEventListener('pointermove',event=>{const rect=svg.getBoundingClientRect(),mx=(event.clientX-rect.left)/rect.width*w;const i=Math.max(0,Math.min(series.length-1,Math.round((mx-pad.l)/(w-pad.l-pad.r)*(series.length-1))));const px=x(i),py=y(series[i].value);$('#hoverLine').setAttribute('x1',px);$('#hoverLine').setAttribute('x2',px);$('#hoverLine').setAttribute('visibility','visible');$('#hoverDot').setAttribute('cx',px);$('#hoverDot').setAttribute('cy',py);$('#hoverDot').setAttribute('visibility','visible');const tip=$('#chartTooltip');tip.hidden=false;tip.style.left=`${px/w*100}%`;tip.style.top=`${py/h*100}%`;tip.innerHTML=`<strong>${euro.format(series[i].value)}</strong><br><span>${new Date(series[i].time).toLocaleDateString('fr-FR')}</span>`});
  $('#chartHit').addEventListener('pointerleave',()=>{$('#hoverLine').setAttribute('visibility','hidden');$('#hoverDot').setAttribute('visibility','hidden');$('#chartTooltip').hidden=true});
}

const positionsTable = createPositionTable({
  table:$('#positionsTable'),body:$('#assetRows'),search:$('#searchInput'),groupButton:$('#groupToggle'),variationSelect:$('#variationSelect'),
  actions:asset=>asset.isCash
    ?`<button type="button" class="soft-button real-remove-cash" data-index="${asset.originalIndex}">Supprimer</button>`
    :`<div class="position-row-actions">
    <button type="button" class="soft-button real-edit-position" data-index="${asset.originalIndex}">Modifier</button>
    <button type="button" class="soft-button real-sell-position" data-index="${asset.originalIndex}">Vendre</button>
  </div>`,
  onAction:event=>{
    const button=event.target.closest('.real-edit-position,.real-sell-position,.real-remove-cash');
    if (!button) return;
    const asset=portfolio.assets[Number(button.dataset.index)];
    if (button.classList.contains('real-remove-cash')) removeRealCash(asset, button);
    else if (button.classList.contains('real-edit-position')) openRealEdit(asset);
    else openRealSell(asset);
  },
  onAccount:openAccount,emptyText:'Votre portefeuille est vide. Importez un CSV pour ajouter vos investissements.'
});
function renderAssets() { positionsTable.update(portfolio.assets.map((asset,index)=>({...asset,originalIndex:index})),portfolio.value); }

async function removeRealCash(asset, button) {
  const amount = new Intl.NumberFormat('fr-FR', {style:'currency', currency:'EUR'}).format(asset.shares);
  if (!window.confirm(`Supprimer la ligne de liquidités de ${amount} dans « ${asset.group} » ?`)) return;
  button.disabled = true;
  try {
    const response = await fetch('/api/portfolio/cash/remove', {
      method:'POST', headers:{'Content-Type':'application/json'},
      body:JSON.stringify({group:asset.group, shares:asset.shares, confirmed:true})
    });
    if (response.status === 401) return location.replace('/auth.html');
    const result = await response.json();
    if (!response.ok) throw new Error(result.error || 'Suppression impossible.');
    portfolio = result;
    render();
    toast('Ligne de liquidités supprimée');
  } catch (error) {
    toast(error.message);
  } finally { button.disabled = false; }
}


const pageSize=50;
let realHistoryPage=1, realSellPosition=null, realQuoteName='', realQuoteTimer;
async function api(path) {
  const response = await fetch(path);
  if (response.status === 401) location.replace('/auth.html');
  const result = await response.json();
  if (!response.ok) throw new Error(result.error || 'Données indisponibles');
  return result;
}
function renderPages(nav,total,current,setPage) {
  const pages=Math.ceil(total/pageSize); nav.innerHTML=pages>1?`<button type="button" data-page="${Math.max(1,current-1)}" ${current===1?'disabled':''} aria-label="Page précédente">←</button>${Array.from({length:pages},(_,i)=>i+1).filter(p=>p===1||p===pages||Math.abs(p-current)<=1).map((p,i,a)=>`${i&&p-a[i-1]>1?'<span>…</span>':''}<button type="button" data-page="${p}" class="${p===current?'active':''}" ${p===current?'aria-current="page"':''}>${p}</button>`).join('')}<button type="button" data-page="${Math.min(pages,current+1)}" ${current===pages?'disabled':''} aria-label="Page suivante">→</button>`:'';
  nav.onclick=event=>{const button=event.target.closest('[data-page]');if(button&&!button.disabled){setPage(Number(button.dataset.page));}};
}
function tradePrice(t){return t.currency==='USD'?`${dollars.format(t.original_price)}<small class="table-note">${operationEuros.format(t.price)} · 1 USD = ${operationNumber.format(t.fx_rate)} EUR</small>`:operationEuros.format(t.price);}
function renderRealHistory() {
  const trades=portfolio.trades||[];
  realHistoryPage=Math.min(realHistoryPage,Math.max(1,Math.ceil(trades.length/pageSize)));
  const items=trades.slice((realHistoryPage-1)*pageSize,realHistoryPage*pageSize);
  const labels={buy:'Achat',sell:'Vente',edit:'Correction'};
  $('#realTradeHistory').innerHTML=items.map(trade=>{
    const amount=operationEuros.format(trade.shares*trade.price);
    const total=trade.side==='edit'?'—':trade.currency==='USD'
      ?dollars.format(trade.shares*trade.original_price)+`<small class="table-note">${amount}</small>`:amount;
    return `<tr><td>${new Date(trade.recorded_at).toLocaleString('fr-FR',{dateStyle:'short',timeStyle:'short'})}</td>
      <td><span class="trade-side ${trade.side==='buy'?'buy':trade.side==='sell'?'sell':''}">${labels[trade.side]||'Opération'}</span></td>
      <td>${escapeHtml(trade.identifier)}<small class="table-note">${escapeHtml(trade.name)} · ${escapeHtml(trade.group_name)}</small></td>
      <td>${operationNumber.format(trade.shares)}</td><td>${tradePrice(trade)}${trade.side==='edit'?'<small class="table-note">Nouveau PRU</small>':''}</td>
      <td>${total}</td></tr>`;
  }).join('') || '<tr><td colspan="6" class="empty-paper">Vos opérations et corrections apparaîtront ici.</td></tr>';
  renderPages($('#realTradePages'),trades.length,realHistoryPage,page=>{
    realHistoryPage=page;
    renderRealHistory();
  });
}

const editDialog=$('#realEditDialog');
const editForm=$('#realEditForm');
let editingAsset=null;

function setEditCurrency() {
  const usd=editForm.elements.currency.value==='USD';
  editForm.elements.fxRate.disabled=!usd;
  editForm.elements.fxRate.required=usd;
  $('#realEditFxFields').hidden=!usd;
  $('#realEditPriceLabel').textContent=`PRU par action (${usd?'USD':'EUR'})`;
}

function openRealEdit(asset) {
  editingAsset=asset;
  editForm.reset();
  $('#realEditTitle').textContent=`${asset.name} · ${asset.group}`;
  $('#realEditError').textContent='';
  const position=portfolio.assets.filter(row=>row.id.toUpperCase()===asset.id.toUpperCase()&&row.group===asset.group);
  const shares=position.reduce((total,row)=>total+row.shares,0);
  const averageEur=position.reduce((total,row)=>total+row.shares*row.pruEur,0)/shares;
  const usd=asset.pruQuoteCurrency==='USD';
  const averageUsd=usd?position.reduce((total,row)=>total+row.shares*row.pruQuote,0)/shares:null;
  editForm.elements.shares.value=shares;
  editForm.elements.currency.value=usd?'USD':'EUR';
  const price=usd?averageUsd:averageEur;
  editForm.elements.pru.value=Number.isFinite(price)?price:'';
  if (usd) editForm.elements.fxRate.value=averageUsd>0&&averageEur>0?averageEur/averageUsd:asset.fx||'';
  setEditCurrency();
  editDialog.showModal();
  editForm.elements.pru.focus();
}

editForm.elements.currency.addEventListener('change',()=>{
  editForm.elements.pru.value='';
  editForm.elements.fxRate.value='';
  setEditCurrency();
});
$('#realEditFxButton').addEventListener('click',async ()=>{
  const asset=editingAsset;
  try {
    const {rate}=await api('/api/virtual/fx?currency=USD');
    if (editDialog.open&&asset===editingAsset&&editForm.elements.currency.value==='USD') editForm.elements.fxRate.value=rate;
  } catch(error) {
    if (editDialog.open) $('#realEditError').textContent=error.message;
  }
});
for (const selector of ['#closeRealEdit','#cancelRealEdit']) {
  $(selector).addEventListener('click',()=>editDialog.close());
}
editForm.addEventListener('submit',async event=>{
  event.preventDefault();
  const button=editForm.querySelector('button[type="submit"]');
  button.disabled=true;
  $('#realEditError').textContent='';
  try {
    const values=Object.fromEntries(new FormData(editForm));
    const {id:identifier,group,name}=editingAsset;
    const response=await fetch('/api/portfolio/position/edit',{
      method:'POST',headers:{'Content-Type':'application/json'},
      body:JSON.stringify({...values,identifier,group,name})
    });
    if (response.status===401) return location.replace('/auth.html');
    const result=await response.json();
    if (!response.ok) throw new Error(result.error||'Correction impossible.');
    portfolio=result;
    realHistoryPage=1;
    editDialog.close();
    render();
    toast('Position corrigée');
  } catch(error) {
    $('#realEditError').textContent=error.message;
  } finally { button.disabled=false; }
});

function renderRealTradePreview(){const form=$('#realTradeForm'),usd=form.elements.currency.value==='USD',price=Number(form.elements.price.value),shares=Number(form.elements.shares.value),rate=usd?Number(form.elements.fxRate.value):1;$('#realTradeTotal').textContent=price>0&&shares>0&&rate>0?`Montant estimé : ${usd?new Intl.NumberFormat('fr-FR',{style:'currency',currency:'USD',maximumFractionDigits:2}).format(price*shares)+' ≈ ':''}${operationEuros.format(price*shares*rate)}`:'';}
async function lookupRealQuote(){const identifier=$('#realTradeForm').elements.identifier.value.trim();if(!identifier)return;try{const quote=await api('/api/virtual/quote?identifier='+encodeURIComponent(identifier));if($('#realTradeForm').elements.identifier.value.trim()!==identifier)return;realQuoteName=quote.name;const form=$('#realTradeForm'),usd=quote.currency==='USD';form.elements.currency.value=usd?'USD':'EUR';form.elements.price.value=usd||quote.currency==='EUR'?quote.originalPrice:quote.priceEur;form.elements.fxRate.value=usd?quote.fxRate:'';form.elements.fxRate.disabled=!usd;form.elements.fxRate.required=usd;$('#realFxFields').hidden=!usd;$('#realPriceLabel').textContent=`Prix d’achat par action (${usd?'USD $':'EUR €'})`;$('#realQuoteStatus').textContent=`${quote.name} · ${quote.identifier} · ${quote.currency} ${quote.originalPrice}`;renderRealTradePreview();}catch(error){$('#realQuoteStatus').textContent=error.message;}}
function openRealSell(asset){realSellPosition=asset;const form=$('#realSellForm');$('#realSellTitle').textContent=`${asset.name} · ${asset.group}`;$('#realSellInfo').textContent=`Disponible : ${decimal.format(asset.shares)} actions. Le produit de la vente sera ajouté au journal.`;form.reset();form.elements.mode.value='all';form.elements.currency.value=asset.currency==='USD'?'USD':'EUR';form.elements.fxRate.value=asset.currency==='USD'?(asset.fx||''):'';form.elements.fxRate.disabled=asset.currency!=='USD';form.elements.fxRate.required=asset.currency==='USD';$('#realSellFxFields').hidden=asset.currency!=='USD';$('#realSellPriceLabel').textContent=`Prix de vente par action (${asset.currency==='USD'?'USD $':'EUR €'})`;$('#realSellSharesField').hidden=true;form.elements.shares.disabled=true;form.elements.shares.max=asset.shares;$('#realSellError').textContent='';$('#realSellPreview').textContent='';$('#realSellDialog').showModal();}
function realSellPreview(){if(!realSellPosition)return;const form=$('#realSellForm'),qty=form.elements.mode.value==='all'?realSellPosition.shares:Number(form.elements.shares.value),price=Number(form.elements.price.value),rate=form.elements.currency.value==='USD'?Number(form.elements.fxRate.value):1;$('#realSellPreview').textContent=qty>0&&qty<=realSellPosition.shares&&form.elements.price.value!==''&&rate>0?`Produit estimé : ${operationEuros.format(qty*price*rate)}`:'';}

function renderDividends() {
  const list=portfolio.assets.flatMap(asset=>(asset.upcomingDividends||[]).map(event=>({asset,event}))).sort((a,b)=>a.event.date.localeCompare(b.event.date));
  const total=list.reduce((sum,item)=>sum+item.event.amountPerShare*item.asset.shares,0);
  $('#dividendTotal').textContent=euro.format(total);
  $('#dividendPeriod').textContent='12 mois';
  $('#dividendList').innerHTML=list.length?list.map(({asset:a,event})=>{const date=new Date(`${event.date}T12:00:00`),source=event.sourceUrl?`<a href="${escapeHtml(event.sourceUrl)}" target="_blank" rel="noopener">${escapeHtml(event.source)}</a>`:escapeHtml(event.source||''),status=event.estimated?'estimé':'déclaré';return `<div class="dividend-item"><div class="date-box"><strong>${date.getDate()}</strong>${date.toLocaleDateString('fr-FR',{month:'short'}).replace('.','')}</div><div><div class="name">${escapeHtml(a.name)} <span class="account-pill">${escapeHtml(a.group)}</span></div><div class="meta">${decimal.format(a.shares)} parts · ${decimal.format(event.amountPerShare)} € / part · ${status}${source?` · ${source}`:''}</div></div><div class="dividend-amount">+ ${euro.format(a.shares*event.amountPerShare)}</div></div>`}).join(''):'<p class="muted">Aucun dividende futur déclaré ou estimé dans le CSV.</p>';
}

function renderDialog() {
  const groups=aggregate(portfolio.assets,'group');
  $('#dialogEyebrow').textContent='DÉTAIL DES COMPTES';$('#dialogTitle').textContent='Vos enveloppes d’investissement';$('#dialogSubtitle').textContent='Cliquez sur un compte pour ouvrir son tableau de bord.';
  $('#dialogGroups').innerHTML=groups.length?groups.map(group=>`<button type="button" class="account-summary" data-account="${escapeHtml(group.name)}"><span><strong>${escapeHtml(group.name)}</strong><small>${portfolio.assets.filter(a=>a.group===group.name).length} actifs</small></span><b>${euro.format(group.value)}</b><i>→</i></button>`).join(''):'<div class="import-success">Aucun compte à afficher. Importez votre premier fichier CSV.</div>';
  $$('#dialogGroups [data-account]').forEach(button=>button.addEventListener('click',()=>openAccount(button.dataset.account)));
}

function accountChart(series) {
  if(series.length<2)return '<div class="account-chart-empty">Le suivi de ce compte commence avec la valeur actuelle.</div>';
  const w=720,h=180,p=10,values=series.map(point=>point.value),min=Math.min(...values),max=Math.max(...values),spread=max-min||Math.max(max*.02,1),x=i=>p+i/(series.length-1)*(w-p*2),y=v=>p+(max+spread*.1-v)/(spread*1.2)*(h-p*2),points=series.map((point,i)=>`${x(i)},${y(point.value)}`).join(' ');
  return `<svg class="account-chart" viewBox="0 0 ${w} ${h}" preserveAspectRatio="none" aria-label="Historique du compte"><polyline points="${points}" fill="none" stroke="#e89d4c" stroke-width="3" vector-effect="non-scaling-stroke"/></svg>`;
}

function openAccount(name) {
  const assets=portfolio.assets.filter(asset=>asset.group===name),total=assets.reduce((sum,a)=>sum+(Number.isFinite(a.value)?a.value:0),0),series=(portfolio.accountSeries&&portfolio.accountSeries[name])||[],first=series.length?series[0].value:null,change=Number.isFinite(first)?total-first:null,changePct=first?change/first*100:0;
  const groupCost=assets.reduce((sum,a)=>sum+(Number.isFinite(a.cost)?a.cost:0),0),latentGain=total-groupCost,latentPercent=groupCost?latentGain/groupCost*100:0;
  $('#dialogEyebrow').textContent='COMPTE';$('#dialogTitle').textContent=name;$('#dialogSubtitle').textContent=`${assets.length} actif${assets.length>1?'s':''} dans cette enveloppe`;
  $('#dialogGroups').innerHTML=`<section class="account-dashboard"><div class="account-kpis"><div><span>Valeur du compte</span><strong>${euro.format(total)}</strong></div><div><span>Plus-value latente</span><strong class="${latentGain<0?'negative':'positive'}">${signedEuro(latentGain)} <small>${pct(latentPercent)}</small></strong></div><div><span>Depuis le début du suivi</span><strong class="${change<0?'negative':'positive'}">${signedEuro(change)} <small>${pct(changePct)}</small></strong></div></div>${accountChart(series)}<div class="account-assets"><h3>Positions</h3>${assets.map(a=>`<div class="dialog-asset"><div class="asset-cell">${assetIcon(a)}<div><div class="asset-name">${escapeHtml(a.name)}</div><div class="asset-id">${escapeHtml(a.symbol)} · ${escapeHtml(a.id)}</div></div></div><span class="dialog-metric"><small>Parts</small><strong>${decimal.format(a.shares)}</strong></span><span class="dialog-metric"><small>PRU</small>${a.isCash?'—':nativePriceOnlyMarkup(a.pruQuote,a.pruQuoteCurrency)}</span><span class="dialog-metric"><small>Valeur</small><strong>${money(a.value)}</strong></span><span class="dialog-metric ${Number.isFinite(a.totalReturn)?a.totalReturn<0?'negative':'positive':'unavailable'}"><small>Perf. totale</small><strong>${pct(a.totalReturnPercent)}</strong></span><span class="dialog-metric ${Number.isFinite(a.totalReturn)?a.totalReturn<0?'negative':'positive':'unavailable'}"><small>Gain total</small><strong>${signedEuro(a.totalReturn)}</strong></span></div>`).join('')}</div></section>`;
  if(!$('#groupDialog').open)$('#groupDialog').showModal();
}

function render() {
  $('#resetGraphButton').disabled = false;
  $('#totalValue').textContent=euro.format(portfolio.value);
  $('#latentGain').textContent=signedEuro(portfolio.latentGain);$('#latentPercent').textContent=pct(portfolio.latentGainPercent);
  [$('#latentGain'),$('#latentPercent')].forEach(element=>{element.classList.toggle('positive',portfolio.latentGain>=0);element.classList.toggle('negative',portfolio.latentGain<0)});
  $('#updatedAt').textContent=new Date(portfolio.updatedAt).toLocaleTimeString('fr-FR',{hour:'2-digit',minute:'2-digit'});
  $('#sourceName').textContent=`Source CSV · ${portfolio.sourceName}`;
  $('#showIssues').hidden=!portfolio.issues.length;
  $('#showIssues').textContent=`${portfolio.issues.length} actif${portfolio.issues.length>1?'s':''} à vérifier`;
  const groups=aggregate(portfolio.assets,'group'); renderAllocation('group',groups,portfolio.value);
  const sectors=aggregate(portfolio.assets,'sector'); renderAllocation('sector',sectors,portfolio.value);
  renderAssets(); renderDividends(); renderDialog(); renderPerformanceSummary(portfolio.assets, $('#performanceSummary')); renderRealHistory(); requestAnimationFrame(drawChart);
  const live=portfolio.liveCount>0; $('#syncBadge').classList.toggle('offline',!live); $('#syncBadge').innerHTML=`<i></i> ${live?`${portfolio.liveCount}/${portfolio.trackedCount} cours en direct`:portfolio.assets.length?'Données CSV':'Portefeuille vide'}`;
}

function showImportResult(issues, imported, sourceName) {
  const hasIssues=issues.length>0;
  $('#importTitle').textContent=hasIssues?'Import terminé avec des points à vérifier':'Portefeuille mis à jour';
  $('#importSummary').textContent=imported?`${imported} lignes importées depuis ${sourceName}.`:`Source ${sourceName} · résolution automatique des actifs.`;
  $('#importIssues').innerHTML=hasIssues?issues.map(issue=>`<article class="issue-card"><strong>${escapeHtml(issue.identifier)} · ${escapeHtml(issue.name)}</strong><span>${escapeHtml(issue.group)}</span><p>Information manquante : ${escapeHtml(issue.missing)}</p></article>`).join(''):'<div class="import-success">Tous les actifs ont été identifiés et cotés avec succès.</div>';
  $('#importDialog').showModal();
}

function showValidationErrors(details, sourceName) {
  $('#importTitle').textContent='Import impossible';
  $('#importSummary').textContent=`${sourceName} contient des données invalides. Le portefeuille actuel a été conservé.`;
  $('#importIssues').innerHTML=details.map(detail=>`<article class="issue-card"><strong>CSV non traité</strong><p>${escapeHtml(detail)}</p></article>`).join('');
  $('#importDialog').showModal();
}

function toast(message){const el=$('#toast');el.textContent=message;el.classList.add('show');setTimeout(()=>el.classList.remove('show'),2500)}
async function load(force=false){const button=$('#refreshButton');button.classList.add('loading');try{const response=await fetch(`/api/portfolio${force?'?refresh=1':''}`);if(response.status===401)return location.replace('/auth.html');const data=await response.json();if(!response.ok)throw new Error(data.error||'Données indisponibles');portfolio=data;render();if(force)toast('Cours et portefeuille actualisés')}catch(error){toast(error.message)}finally{button.classList.remove('loading')}}

async function resetGraph() {
  const button = $('#resetGraphButton');
  if (button.disabled || !window.confirm('Réinitialiser le graphique ?\n\nTout l’historique de votre portefeuille et de vos actifs sera définitivement effacé. Le suivi repartira de la valeur actuelle. Vos positions et votre CSV seront conservés.')) return;
  button.disabled = true;
  button.textContent = 'Réinitialisation…';
  try {
    const response = await fetch('/api/portfolio/reset-graph', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ confirmed: true })
    });
    if (response.status === 401) return location.replace('/auth.html');
    const data = await response.json();
    if (!response.ok) throw new Error(data.error || 'Réinitialisation impossible');
    portfolio.series = [];
    portfolio.accountSeries = {};
    drawChart();
    toast('Historique du graphique réinitialisé');
    await load();
  } catch (error) {
    toast(error.message);
  } finally {
    button.disabled = false;
    button.textContent = 'RESET graph';
  }
}

async function importCsv(file){const button=$('#importButton');button.classList.add('loading');button.lastChild.textContent=' Analyse…';try{const response=await fetch('/api/import',{method:'POST',headers:{'Content-Type':'text/csv; charset=utf-8','X-Filename':file.name},body:await file.text()});const data=await response.json();if(response.status===401)return location.replace('/auth.html');if(!response.ok){if(data.details)showValidationErrors(data.details,file.name);throw new Error(data.error||'Import impossible')}portfolio=data.portfolio;render();showImportResult(data.issues,data.imported,file.name);toast(`${data.imported} lignes importées`)}catch(error){toast(error.message)}finally{button.classList.remove('loading');button.lastChild.textContent=' Importer';$('#csvInput').value=''}}

async function boot(){try{const response=await fetch('/api/auth/me');if(!response.ok)return location.replace('/auth.html');currentUser=(await response.json()).user;$('#welcomeName').textContent=currentUser.name.split(/\s+/)[0];$('#accountButton').textContent=currentUser.name.split(/\s+/).map(part=>part[0]).join('').slice(0,2).toUpperCase();await load()}catch(error){toast(error.message)}}

$('#rangeTabs').addEventListener('click',event=>{const button=event.target.closest('button');if(!button)return;selectedRange=button.dataset.range;$$('#rangeTabs button').forEach(b=>b.classList.toggle('active',b===button));drawChart()});
$('#resetGraphButton').addEventListener('click', resetGraph);
$('#refreshButton').addEventListener('click',()=>load(true));
[$('#openGroups'),$('#openGroupsBottom')].forEach(button=>button.addEventListener('click',()=>{renderDialog();$('#groupDialog').showModal()}));$('#closeDialog').addEventListener('click',()=>$('#groupDialog').close());$('#groupDialog').addEventListener('click',event=>{if(event.target===$('#groupDialog'))$('#groupDialog').close()});
$('#importButton').addEventListener('click',()=>$('#csvInput').click());$('#csvInput').addEventListener('change',event=>{if(event.target.files[0])importCsv(event.target.files[0])});$('#showIssues').addEventListener('click',()=>showImportResult(portfolio.issues,0,portfolio.sourceName));$('#closeImportDialog').addEventListener('click',()=>$('#importDialog').close());$('#importDialog').addEventListener('click',event=>{if(event.target===$('#importDialog'))$('#importDialog').close()});
$('#accountButton').addEventListener('click',async()=>{await fetch('/api/auth/logout',{method:'POST'});location.replace('/auth.html')});
const realForm=$('#realTradeForm');
realForm.elements.identifier.addEventListener('input',()=>{clearTimeout(realQuoteTimer);realQuoteName='';$('#realQuoteStatus').textContent='Recherche de la cotation…';realQuoteTimer=setTimeout(lookupRealQuote,500)});
$('#realQuoteButton').addEventListener('click',lookupRealQuote);
for(const name of ['shares','price','fxRate'])realForm.elements[name].addEventListener('input',renderRealTradePreview);
realForm.elements.currency.addEventListener('change',()=>{const usd=realForm.elements.currency.value==='USD';realForm.elements.price.value='';realForm.elements.fxRate.value='';realForm.elements.fxRate.disabled=!usd;realForm.elements.fxRate.required=usd;$('#realFxFields').hidden=!usd;$('#realPriceLabel').textContent=`Prix d’achat par action (${usd?'USD $':'EUR €'})`;renderRealTradePreview()});
$('#realFxButton').addEventListener('click',async()=>{try{const result=await fetch('/api/virtual/fx?currency=USD').then(r=>r.json());if(!result.rate)throw new Error(result.error||'Taux indisponible');realForm.elements.fxRate.value=result.rate;renderRealTradePreview()}catch(error){$('#realQuoteStatus').textContent=error.message}});
realForm.addEventListener('submit',async event=>{event.preventDefault();const button=$('#realTradeSubmit');button.disabled=true;try{const payload={identifier:realForm.elements.identifier.value,name:realQuoteName,group:realForm.elements.group.value,side:'buy',shares:realForm.elements.shares.value,price:realForm.elements.price.value,currency:realForm.elements.currency.value,fxRate:realForm.elements.fxRate.value};const response=await fetch('/api/portfolio/trade',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(payload)}),data=await response.json();if(!response.ok)throw new Error(data.error||'Achat impossible');portfolio=data;render();realForm.elements.shares.value='';renderRealTradePreview();toast('Achat ajouté au portefeuille réel')}catch(error){$('#realQuoteStatus').textContent=error.message}finally{button.disabled=false}});
const sellForm=$('#realSellForm');
sellForm.elements.mode.addEventListener('change',()=>{const partial=sellForm.elements.mode.value==='partial';$('#realSellSharesField').hidden=!partial;sellForm.elements.shares.disabled=!partial;sellForm.elements.shares.required=partial;realSellPreview()});
for(const name of ['shares','price','fxRate'])sellForm.elements[name].addEventListener('input',realSellPreview);
sellForm.elements.currency.addEventListener('change',()=>{const usd=sellForm.elements.currency.value==='USD';sellForm.elements.fxRate.value='';sellForm.elements.fxRate.disabled=!usd;sellForm.elements.fxRate.required=usd;$('#realSellFxFields').hidden=!usd;$('#realSellPriceLabel').textContent=`Prix de vente par action (${usd?'USD $':'EUR €'})`;realSellPreview()});
$('#realSellFxButton').addEventListener('click',async()=>{try{const result=await fetch('/api/virtual/fx?currency=USD').then(r=>r.json());if(!result.rate)throw new Error(result.error||'Taux indisponible');sellForm.elements.fxRate.value=result.rate;realSellPreview()}catch(error){$('#realSellError').textContent=error.message}});
for(const selector of ['#closeRealSell','#cancelRealSell'])$(selector).addEventListener('click',()=>$('#realSellDialog').close());
sellForm.addEventListener('submit',async event=>{event.preventDefault();if(!realSellPosition)return;const button=$('#confirmRealSell');button.disabled=true;try{const payload={identifier:realSellPosition.id,group:realSellPosition.group,name:realSellPosition.name,side:'sell',confirmed:true,shares:sellForm.elements.mode.value==='all'?realSellPosition.shares:sellForm.elements.shares.value,price:sellForm.elements.price.value,currency:sellForm.elements.currency.value,fxRate:sellForm.elements.fxRate.value};const response=await fetch('/api/portfolio/trade',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(payload)}),data=await response.json();if(!response.ok)throw new Error(data.error||'Vente impossible');$('#realSellDialog').close();portfolio=data;render();toast('Vente ajoutée au journal')}catch(error){$('#realSellError').textContent=error.message}finally{button.disabled=false}});
window.addEventListener('resize',()=>portfolio&&drawChart());boot();setInterval(()=>{if(portfolio)load(true)},30*60_000);
