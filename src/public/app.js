import { mountPortfolioPerformance, adjustForDeposits, depositSteps, DEPOSIT_COLOR } from '/portfolio-performance.js?v=20261220-v155';
import { mountPerformanceCharts, mountEnvelopeChart } from '/perf-charts.js?v=20261223-v160';
import { mountTreemap } from '/treemap.js?v=20261223-v164';
import { createPositionTable } from '/positions.js?v=20261221-v159';
import { mountPrivateToggle, mountPrivateTab } from '/private-assets.js?v=20261221-v159';
import { nativePriceOnlyMarkup } from '/quotes.js?v=20261202-shared-performance';
import { renderPerformanceSummary } from '/stats.js?v=20261220-v156';
import { aggregate, compactEuro, mountAllocation } from '/allocation.js?v=20261203-v120';
import { mountTabs } from '/tabs.js?v=20261224-v174';
const euro = new Intl.NumberFormat((globalThis.LOCALE||'fr-FR'), { style: 'currency', currency: 'EUR', maximumFractionDigits: 0 });
const operationEuros = new Intl.NumberFormat((globalThis.LOCALE||'fr-FR'), {style:'currency',currency:'EUR',maximumFractionDigits:4});
const operationNumber = new Intl.NumberFormat((globalThis.LOCALE||'fr-FR'), {maximumFractionDigits:8});
const dollars = new Intl.NumberFormat((globalThis.LOCALE||'fr-FR'), { style: 'currency', currency: 'USD', currencyDisplay:'code', maximumFractionDigits: 2 });
const decimal = new Intl.NumberFormat((globalThis.LOCALE||'fr-FR'), { maximumFractionDigits: 2 });
let portfolio;
let currentUser;

const $ = selector => document.querySelector(selector);
const $$ = selector => [...document.querySelectorAll(selector)];
const escapeHtml = value => String(value).replace(/[&<>'"]/g, char => ({'&':'&amp;','<':'&lt;','>':'&gt;',"'":'&#039;','"':'&quot;'}[char]));
const pct = value => Number.isFinite(value) ? `${value >= 0 ? '+' : ''}${decimal.format(value)} %` : '—';
const signedEuro = value => Number.isFinite(value) ? `${value >= 0 ? '+' : '−'}${euro.format(Math.abs(value))}` : '—';
const money = value => Number.isFinite(value) ? euro.format(value) : '—';
const assetIcon = asset => asset.isCash?'<span class="asset-icon fallback-icon">€</span>':`<img class="asset-icon" src="${asset.icon}" alt="" onerror="this.hidden=true;this.nextElementSibling.hidden=false"><span class="asset-icon fallback-icon" hidden>${escapeHtml((asset.symbol ? asset.symbol.slice(0,2) : '')||'•')}</span>`;

const allocations = {
  group: mountAllocation({ donut: $('#groupDonut'), legend: $('#groupLegend'), idle: (items, total) => ({ value: compactEuro(total), label: 'Total' }) }),
  sector: mountAllocation({ donut: $('#sectorDonut'), legend: $('#sectorLegend'), idle: items => ({ value: String(items.length), label: 'secteurs' }) }),
  asset: mountAllocation({ donut: $('#assetDonut'), legend: $('#assetLegend'), idle: items => ({ value: String(items.length), label: 'lignes' }) })
};

const performance = mountPortfolioPerformance($('#portfolioPerformance'));
const performanceCharts = mountPerformanceCharts($('#performanceCharts'));
const envelopeChart = mountEnvelopeChart($('#envelopeChart'));
const treemap = mountTreemap($('#holdingsTreemap'));

const positionsTable = createPositionTable({
  table:$('#positionsTable'),body:$('#assetRows'),search:$('#searchInput'),groupButton:$('#groupToggle'),variationSelect:$('#variationSelect'),
  actions:asset=>asset.isCash
    ?`<div class="position-row-actions"><button type="button" class="soft-button real-edit-cash" data-index="${asset.originalIndex}">Modifier</button>${asset.empty?'':`<button type="button" class="soft-button real-remove-cash" data-index="${asset.originalIndex}">Supprimer</button>`}</div>`
    :`<div class="position-row-actions">
    <button type="button" class="soft-button real-edit-position" data-index="${asset.originalIndex}">Modifier</button>
    <button type="button" class="soft-button real-sell-position" data-index="${asset.originalIndex}">Vendre</button>
  </div>`,
  onAction:event=>{
    const button=event.target.closest('.real-edit-position,.real-sell-position,.real-remove-cash,.real-edit-cash');
    if (!button) return;
    const asset=tableLines[Number(button.dataset.index)];
    if (button.classList.contains('real-remove-cash')) removeRealCash(asset, button);
    else if (button.classList.contains('real-edit-cash')) openCashDialog(asset);
    else if (button.classList.contains('real-edit-position')) openRealEdit(asset);
    else openRealSell(asset);
  },
  onAccount:openAccount,emptyText:'Votre portefeuille est vide. Importez un CSV pour ajouter vos investissements.'
});
// One liquidity line per envelope, at 0 € when the envelope holds no cash yet.
let tableLines=[];
function renderAssets() {
  const held=new Set(portfolio.assets.filter(asset=>asset.isCash&&asset.currency==='EUR').map(asset=>asset.group));
  const empty=(portfolio.envelopes||[]).filter(envelope=>!held.has(envelope.name)).map(envelope=>({
    id:'LIQUIDITY_EURO',name:'Liquidités',symbol:'EUR',group:envelope.name,sector:'Liquidités',shares:0,price:1,currency:'EUR',fx:1,
    value:0,cost:0,totalReturn:0,totalReturnPercent:0,isCash:true,empty:true,variations:{}}));
  tableLines=[...portfolio.assets,...empty];
  positionsTable.update(tableLines.map((asset,index)=>({...asset,originalIndex:index})),portfolio.value);
}

async function removeRealCash(asset, button) {
  const amount = new Intl.NumberFormat((globalThis.LOCALE||'fr-FR'), {style:'currency', currency:asset.currency||'EUR'}).format(asset.shares);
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

const cashDialog=$('#cashDialog'),cashForm=$('#cashForm');
let editingCash=null;
function openCashDialog(asset) {
  editingCash=asset;
  const code=asset.currency||'EUR';
  $('#cashTitle').textContent=`Liquidités ${code} · ${asset.group}`;
  $('#cashLabel').textContent=`Montant disponible (${code==='USD'?'USD $':'EUR €'})`;
  cashForm.elements.amount.value=asset.shares;
  $('#cashError').textContent='';
  cashDialog.showModal();
  cashForm.elements.amount.select();
}
for (const selector of ['#closeCash','#cancelCash']) $(selector).addEventListener('click',()=>cashDialog.close());
cashForm.addEventListener('submit',async event=>{
  event.preventDefault();
  const button=cashForm.querySelector('button[type="submit"]');
  button.disabled=true;
  try {
    const response=await fetch('/api/portfolio/cash/set',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({group:editingCash.group,currency:editingCash.currency||'EUR',amount:cashForm.elements.amount.value})});
    if (response.status===401) return location.replace('/auth.html');
    const result=await response.json();
    if (!response.ok) throw new Error(result.error||'Mise à jour impossible.');
    portfolio=result;
    cashDialog.close();
    render();
    toast('Liquidités mises à jour');
  } catch(error) {
    $('#cashError').textContent=error.message;
  } finally { button.disabled=false; }
});

/* ---------- envelopes and deposits (v1.5.2): an operation needs an existing envelope, a purchase its cash ---------- */
const envelopeEuro = new Intl.NumberFormat((globalThis.LOCALE||'fr-FR'), { style: 'currency', currency: 'EUR', maximumFractionDigits: 2 });
function fillEnvelopeSelects(extra) {
  const names=(portfolio?.envelopes||[]).map(envelope=>envelope.name);
  if(extra&&!names.includes(extra))names.push(extra);
  for(const select of document.querySelectorAll('.envelope-select')){
    const current=select.value;
    select.replaceChildren(...names.map(name=>new Option(name,name)));
    if(names.includes(current))select.value=current;
  }
}
function envelopeGainCell(envelope){if(!(envelope.deposits>0))return '<td>—</td>';const gain=envelope.value-envelope.deposits;return `<td class="${gain<0?'negative':'positive'}">${gain>=0?'+':'−'}${envelopeEuro.format(Math.abs(gain))}<small class="table-note">${(gain/envelope.deposits*100).toLocaleString(globalThis.LOCALE||'fr-FR',{maximumFractionDigits:2})} %</small></td>`;}
function renderEnvelopes() {
  fillEnvelopeSelects();
  $('#envelopeRows').innerHTML=(portfolio.envelopes||[]).map(envelope=>`<tr><td><strong>${escapeHtml(envelope.name)}</strong></td><td>${envelopeEuro.format(envelope.value)}</td><td>${envelopeEuro.format(envelope.cashEur||0)}${envelope.cashUsd>0?`<small class="table-note">${envelope.cashUsd.toLocaleString(globalThis.LOCALE||'fr-FR',{style:'currency',currency:'USD'})}</small>`:''}</td><td>${envelopeEuro.format(envelope.deposits)}</td>${envelopeGainCell(envelope)}<td>${envelope.lines}</td><td><div class="position-row-actions"><button type="button" class="soft-button" data-envelope-cash="${escapeHtml(envelope.name)}">Liquidités</button><button type="button" class="soft-button" data-envelope-rename="${escapeHtml(envelope.name)}">Renommer</button><button type="button" class="soft-button" data-envelope-delete="${escapeHtml(envelope.name)}">Supprimer</button></div></td></tr>`).join('')||'<tr><td colspan="7" class="empty-paper">Aucune enveloppe.</td></tr>';
}
async function postPortfolio(path, body) {
  const response=await fetch(path,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)});
  if(response.status===401){location.replace('/auth.html');return;}
  const data=await response.json();
  if(!response.ok)throw new Error(data.error||'Opération impossible');
  portfolio=data; render(); return data;
}
$('#realDepositForm').addEventListener('submit',async event=>{
  event.preventDefault();const form=event.currentTarget,button=form.querySelector('button[type="submit"]');button.disabled=true;
  try{await postPortfolio('/api/portfolio/deposit',{group:form.elements.group.value,amount:form.elements.amount.value});form.elements.amount.value='';toast('Versement enregistré');}
  catch(error){toast(error.message);} finally{button.disabled=false;}
});
$('#envelopeCreateForm').addEventListener('submit',async event=>{
  event.preventDefault();const form=event.currentTarget;
  try{await postPortfolio('/api/portfolio/envelope',{action:'create',name:form.elements.name.value});toast(`Enveloppe « ${form.elements.name.value.trim()} » créée`);form.reset();}
  catch(error){toast(error.message);}
});
$('#envelopeRows').addEventListener('click',async event=>{
  const button=event.target.closest('button');if(!button)return;
  if(button.dataset.envelopeCash!==undefined){const envelope=(portfolio.envelopes||[]).find(item=>item.name===button.dataset.envelopeCash);return openCashDialog({group:envelope.name,currency:'EUR',shares:envelope.cashEur||0});}
  const name=button.dataset.envelopeRename??button.dataset.envelopeDelete;
  try{
    if(button.dataset.envelopeRename!==undefined){const next=window.prompt('Nouveau nom de l’enveloppe',name);if(next===null||next.trim()===name)return;await postPortfolio('/api/portfolio/envelope',{action:'rename',name,newName:next});toast('Enveloppe renommée');}
    else{if(!window.confirm(`Supprimer l’enveloppe « ${name} » ?`))return;await postPortfolio('/api/portfolio/envelope',{action:'delete',name});toast('Enveloppe supprimée');}
  }catch(error){toast(error.message);}
});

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
  // Operations and deposits in one journal, most recent first.
  const deposits=(portfolio.deposits||[]).map(item=>({deposit:true,recorded_at:item.time,amount:item.amount,group_name:item.group}));
  const trades=[...(portfolio.trades||[]),...deposits].sort((a,b)=>b.recorded_at-a.recorded_at);
  realHistoryPage=Math.min(realHistoryPage,Math.max(1,Math.ceil(trades.length/pageSize)));
  const items=trades.slice((realHistoryPage-1)*pageSize,realHistoryPage*pageSize);
  const labels={buy:'Achat',sell:'Vente',edit:'Correction'};
  const when=time=>new Date(time).toLocaleString((globalThis.LOCALE||'fr-FR'),{dateStyle:'short',timeStyle:'short'});
  $('#realTradeHistory').innerHTML=items.map(trade=>{
    if(trade.deposit) return `<tr class="journal-deposit"><td>${when(trade.recorded_at)}</td>
      <td><span class="trade-side ${trade.amount>=0?'deposit':'withdrawal'}">${trade.amount>=0?'Versement':'Retrait'}</span></td>
      <td><div class="journal-asset"><span class="journal-icon deposit-icon">€</span><div><strong>${escapeHtml(trade.group_name)}</strong></div></div></td>
      <td>—</td><td>—</td><td class="${trade.amount>=0?'positive':'negative'}">${trade.amount>=0?'+':'−'}${envelopeEuro.format(Math.abs(trade.amount))}</td></tr>`;
    const amount=operationEuros.format(trade.shares*trade.price);
    const total=trade.side==='edit'?'—':trade.currency==='USD'
      ?dollars.format(trade.shares*trade.original_price)+`<small class="table-note">${amount}</small>`:amount;
    return `<tr><td>${new Date(trade.recorded_at).toLocaleString((globalThis.LOCALE||'fr-FR'),{dateStyle:'short',timeStyle:'short'})}</td>
      <td><span class="trade-side ${trade.side==='buy'?'buy':trade.side==='sell'?'sell':''}">${labels[trade.side]||'Opération'}</span></td>
      <td><div class="journal-asset"><img class="journal-icon" src="/icons/${encodeURIComponent(trade.identifier)}.png" alt="" onerror="this.remove()"><div><strong>${escapeHtml(trade.name||trade.identifier)}</strong><small class="table-note">${trade.name?escapeHtml(trade.identifier)+' · ':''}${escapeHtml(trade.group_name)}</small></div></div></td>
      <td>${operationNumber.format(trade.shares)}</td><td>${tradePrice(trade)}${trade.side==='edit'?'<small class="table-note">Nouveau PRU</small>':''}</td>
      <td>${total}</td></tr>`;
  }).join('') || '<tr><td colspan="6" class="empty-paper">Vos opérations, corrections et versements apparaîtront ici.</td></tr>';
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

// A line typed by mistake (wrong ISIN…): removed with its operations and history, its purchases refunded.
let editedAsset=null;
$('#deleteRealLine').addEventListener('click',async()=>{
  const asset=editedAsset;
  if(!asset||!window.confirm(`Supprimer la ligne « ${asset.name} » (${asset.group}) ? Les liquidités ne sont pas modifiées. Pour une vraie vente, utilisez « Vendre ».`))return;
  try{await postPortfolio('/api/portfolio/position/delete',{identifier:asset.id,group:asset.group,confirmed:true});$('#realEditDialog').close();toast('Ligne supprimée');}
  catch(error){$('#realEditError').textContent=error.message;}
});
function openRealEdit(asset) {
  editedAsset=asset;
  editingAsset=asset;
  editForm.reset();
  $('#realEditTitle').textContent=`${asset.name} · ${asset.group}`;
  $('#realEditError').textContent='';
  const position=portfolio.assets.filter(row=>row.id.toUpperCase()===asset.id.toUpperCase()&&row.group===asset.group);
  const shares=position.reduce((total,row)=>total+row.shares,0);
  const averageEur=position.reduce((total,row)=>total+row.shares*row.pruEur,0)/shares;
  const usd=asset.pruQuoteCurrency==='USD';
  const averageUsd=usd?position.reduce((total,row)=>total+row.shares*row.pruQuote,0)/shares:null;
  fillEnvelopeSelects(asset.group);
  editForm.elements.newGroup.value=asset.group;
  editForm.elements.sector.value=asset.sector||'Actions générales';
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

function renderRealTradePreview(){const form=$('#realTradeForm'),usd=form.elements.currency.value==='USD',price=Number(form.elements.price.value),shares=Number(form.elements.shares.value),rate=usd?Number(form.elements.fxRate.value):1;$('#realTradeTotal').textContent=price>0&&shares>0&&rate>0?`Montant estimé : ${usd?new Intl.NumberFormat((globalThis.LOCALE||'fr-FR'),{style:'currency',currency:'USD',maximumFractionDigits:2}).format(price*shares)+' ≈ ':''}${operationEuros.format(price*shares*rate)}`:'';}
async function lookupRealQuote(){const identifier=$('#realTradeForm').elements.identifier.value.trim();if(!identifier)return;try{const quote=await api('/api/virtual/quote?identifier='+encodeURIComponent(identifier));if($('#realTradeForm').elements.identifier.value.trim()!==identifier)return;realQuoteName=quote.name;const form=$('#realTradeForm'),usd=quote.currency==='USD';form.elements.currency.value=usd?'USD':'EUR';form.elements.price.value=usd||quote.currency==='EUR'?quote.originalPrice:quote.priceEur;form.elements.fxRate.value=usd?quote.fxRate:'';form.elements.fxRate.disabled=!usd;form.elements.fxRate.required=usd;$('#realFxFields').hidden=!usd;$('#realPriceLabel').textContent=`Prix d’achat par action (${usd?'USD $':'EUR €'})`;$('#realQuoteStatus').textContent=`${quote.name} · ${quote.identifier} · ${quote.currency} ${quote.originalPrice}`;renderRealTradePreview();}catch(error){$('#realQuoteStatus').textContent=error.message;}}
function openRealSell(asset){realSellPosition=asset;const form=$('#realSellForm');$('#realSellTitle').textContent=`${asset.name} · ${asset.group}`;$('#realSellInfo').textContent=`Disponible : ${decimal.format(asset.shares)} actions. Le produit de la vente sera ajouté aux liquidités de l’enveloppe (modifiables ensuite sur la ligne Liquidités).`;form.reset();form.elements.mode.value='all';form.elements.currency.value=asset.currency==='USD'?'USD':'EUR';form.elements.fxRate.value=asset.currency==='USD'?(asset.fx||''):'';form.elements.fxRate.disabled=asset.currency!=='USD';form.elements.fxRate.required=asset.currency==='USD';$('#realSellFxFields').hidden=asset.currency!=='USD';$('#realSellPriceLabel').textContent=`Prix de vente par action (${asset.currency==='USD'?'USD $':'EUR €'})`;$('#realSellSharesField').hidden=true;form.elements.shares.disabled=true;form.elements.shares.max=asset.shares;$('#realSellError').textContent='';$('#realSellPreview').textContent='';$('#realSellDialog').showModal();}
function realSellPreview(){if(!realSellPosition)return;const form=$('#realSellForm'),qty=form.elements.mode.value==='all'?realSellPosition.shares:Number(form.elements.shares.value),price=Number(form.elements.price.value),rate=form.elements.currency.value==='USD'?Number(form.elements.fxRate.value):1;$('#realSellPreview').textContent=qty>0&&qty<=realSellPosition.shares&&form.elements.price.value!==''&&rate>0?`Produit estimé : ${operationEuros.format(qty*price*rate)}`:'';}

const dividendChart = mountAllocation({ donut: $('#dividendDonut'), legend: $('#dividendLegend'), idle: (items, total) => ({ value: compactEuro(total), label: '12 mois' }) });
function renderDividends() {
  const list=portfolio.assets.flatMap(asset=>(asset.upcomingDividends||[]).map(event=>({asset,event}))).sort((a,b)=>a.event.date.localeCompare(b.event.date));
  const total=list.reduce((sum,item)=>sum+item.event.amountPerShare*item.asset.shares,0);
  $('#dividendTotal').textContent=euro.format(total);
  $('#dividendPeriod').textContent='12 mois';
  dividendChart.update(aggregate(list.map(({asset,event})=>({id:asset.id,name:asset.name,value:event.amountPerShare*asset.shares})),'id',(id,item)=>item.name),total);
  $('#dividendList').innerHTML=list.length?list.map(({asset:a,event})=>{const date=new Date(`${event.date}T12:00:00`),source=event.sourceUrl?`<a href="${escapeHtml(event.sourceUrl)}" target="_blank" rel="noopener">${escapeHtml(event.source)}</a>`:escapeHtml(event.source||''),status=event.estimated?'estimé':'déclaré';return `<div class="dividend-item"><div class="date-box"><strong>${date.getDate()}</strong>${date.toLocaleDateString((globalThis.LOCALE||'fr-FR'),{month:'short'}).replace('.','')}</div><div class="dividend-info"><div class="name"><img class="journal-icon" src="/icons/${encodeURIComponent(a.id)}.png" alt="" onerror="this.remove()">${escapeHtml(a.name)} <span class="account-pill">${escapeHtml(a.group)}</span></div><div class="meta">${decimal.format(a.shares)} parts · ${decimal.format(event.amountPerShare)} € / part · ${status}${source?` · ${source}`:''}</div></div><div class="dividend-amount">+ ${euro.format(a.shares*event.amountPerShare)}</div></div>`}).join(''):'<p class="muted">Aucun dividende futur déclaré ou estimé dans le CSV.</p>';
}

function renderDialog() {
  const groups=aggregate(portfolio.assets,'group');
  $('#dialogEyebrow').textContent='DÉTAIL DES COMPTES';$('#dialogTitle').textContent='Vos enveloppes d’investissement';$('#dialogSubtitle').textContent='Cliquez sur un compte pour ouvrir son tableau de bord.';
  $('#dialogGroups').innerHTML=groups.length?groups.map(group=>`<button type="button" class="account-summary" data-account="${escapeHtml(group.name)}"><span><strong>${escapeHtml(group.name)}</strong><small>${portfolio.assets.filter(a=>a.group===group.name).length} actifs</small></span><b>${euro.format(group.value)}</b><i>→</i></button>`).join(''):'<div class="import-success">Aucun compte à afficher. Importez votre premier fichier CSV.</div>';
  $$('#dialogGroups [data-account]').forEach(button=>button.addEventListener('click',()=>openAccount(button.dataset.account)));
}

function accountChart(series,deposits) {
  if(series.length<2)return '<div class="account-chart-empty">Le suivi de ce compte commence avec la valeur actuelle.</div>';
  // Value over time, and the money put in as a dashed blue line: the gap between them is the gain.
  const w=720,h=180,p=10,t0=series[0].time,t1=series.at(-1).time,steps=depositSteps(deposits,t0,t1);
  const values=[...series,...steps].map(point=>point.value),min=Math.min(...values),max=Math.max(...values),spread=max-min||Math.max(max*.02,1);
  const x=time=>p+(t1>t0?(time-t0)/(t1-t0):.5)*(w-p*2),y=v=>p+(max+spread*.1-v)/(spread*1.2)*(h-p*2),line=points=>points.map(point=>`${x(point.time)},${y(point.value)}`).join(' ');
  return `<svg class="account-chart" viewBox="0 0 ${w} ${h}" preserveAspectRatio="none" aria-label="Historique du compte"><polyline points="${line(series)}" fill="none" stroke="#e89d4c" stroke-width="3" vector-effect="non-scaling-stroke"/>${steps.length?`<polyline points="${line(steps)}" fill="none" stroke="${DEPOSIT_COLOR}" stroke-width="2" stroke-dasharray="6 4" vector-effect="non-scaling-stroke"/>`:''}</svg>`;
}

function openAccount(name) {
  const assets=portfolio.assets.filter(asset=>asset.group===name),total=assets.reduce((sum,a)=>sum+(Number.isFinite(a.value)?a.value:0),0),series=(portfolio.accountSeries&&portfolio.accountSeries[name])||[];
  const held=assets.filter(a=>!a.isCash),groupCost=held.reduce((sum,a)=>sum+(Number.isFinite(a.cost)?a.cost:0),0),latentGain=held.reduce((sum,a)=>sum+(Number.isFinite(a.totalReturn)?a.totalReturn:0),0),latentPercent=groupCost?latentGain/groupCost*100:0;
  // Deposits are not gains: total gain = value − deposits, realised = total − latent, and a deposit-corrected %.
  const deposits=(portfolio.deposits||[]).filter(item=>item.group===name),deposited=deposits.reduce((sum,item)=>sum+item.amount,0),known=deposited>0;
  const totalGain=known?total-deposited:null,realized=known?totalGain-latentGain:null;
  const index=adjustForDeposits(series,deposits),performance=index.length>1&&index[0].value?(index.at(-1).value/index[0].value-1)*100:null;
  const tone=value=>value===null?'':value<0?'negative':'positive';
  const kpi=(label,value,figure,note='')=>`<div><span>${label}</span><strong class="${tone(value)}">${figure}${note?` <small>${note}</small>`:''}</strong></div>`;
  $('#dialogEyebrow').textContent='COMPTE';$('#dialogTitle').textContent=name;$('#dialogSubtitle').textContent=`${assets.length} actif${assets.length>1?'s':''} dans cette enveloppe`;
  $('#dialogGroups').innerHTML=`<section class="account-dashboard"><div class="account-kpis account-gains">${kpi('Valeur du compte',null,euro.format(total))}${kpi('Versements',null,known?euro.format(deposited):'—')}${kpi('Plus-value totale',totalGain,known?signedEuro(totalGain):'—',known?pct(totalGain/deposited*100):'')}${kpi('Plus-value latente',latentGain,signedEuro(latentGain),pct(latentPercent))}${kpi('Plus-value réalisée',realized,known?signedEuro(realized):'—')}${kpi('Performance depuis le début',performance,performance===null?'—':pct(performance))}</div>${accountChart(series,deposits)}<div class="account-assets"><h3>Positions</h3>${assets.map(a=>`<div class="dialog-asset"><div class="asset-cell">${assetIcon(a)}<div><div class="asset-name">${escapeHtml(a.name)}</div><div class="asset-id">${escapeHtml(a.symbol)} · ${escapeHtml(a.id)}</div></div></div><span class="dialog-metric"><small>Parts</small><strong>${decimal.format(a.shares)}</strong></span><span class="dialog-metric"><small>PRU</small>${a.isCash?'—':nativePriceOnlyMarkup(a.pruQuote,a.pruQuoteCurrency)}</span><span class="dialog-metric"><small>Valeur</small><strong>${money(a.value)}</strong></span><span class="dialog-metric ${Number.isFinite(a.totalReturn)?a.totalReturn<0?'negative':'positive':'unavailable'}"><small>Perf. totale</small><strong>${pct(a.totalReturnPercent)}</strong></span><span class="dialog-metric ${Number.isFinite(a.totalReturn)?a.totalReturn<0?'negative':'positive':'unavailable'}"><small>Gain total</small><strong>${signedEuro(a.totalReturn)}</strong></span></div>`).join('')}</div></section>`;
  if(!$('#groupDialog').open)$('#groupDialog').showModal();
}

// Autocomplete of envelopes and sectors: every value already typed in the real and virtual portfolios.
let savedOptions={groups:[],sectors:[]};
function loadSavedOptions(){return fetch('/api/suggestions').then(r=>r.ok?r.json():null).then(result=>{if(result){savedOptions=result;if(portfolio)fillOptions();}}).catch(()=>{});}
function fillOptions() {
  const fill=(id,values)=>{const unique=new Map();for(const value of values.filter(Boolean)){const key=value.toLocaleLowerCase();if(!unique.has(key)||unique.get(key)>value)unique.set(key,value);}$(id).replaceChildren(...[...unique.values()].sort((a,b)=>a.localeCompare(b)).map(value=>new Option(value)))};
  fill('#groupOptions',[...portfolio.assets.filter(a=>!a.isCash).map(a=>a.group),...savedOptions.groups,'CTO Général']);
  fill('#sectorOptions',[...portfolio.assets.filter(a=>!a.isCash).map(a=>a.sector),...savedOptions.sectors,'Actions générales']);
}

function render() {
  fillOptions();
  $('#resetGraphButton').disabled = false;
  performance.update(portfolio);
  performanceCharts.update([{ name: 'Réel', color: '#839ef6', series: portfolio.series || [], deposits: portfolio.deposits || [] }]);
  envelopeChart.update(portfolio.accountSeries || {}, portfolio.deposits || []);
  treemap.update(portfolio.assets, portfolio.trades || []);
  renderEnvelopes();
  $('#updatedAt').textContent=new Date(portfolio.updatedAt).toLocaleTimeString((globalThis.LOCALE||'fr-FR'),{hour:'2-digit',minute:'2-digit'});
  $('#sourceName').textContent=`Source CSV · ${portfolio.sourceName}`;
  $('#showIssues').hidden=!portfolio.issues.length;
  $('#showIssues').textContent=`${portfolio.issues.length} actif${portfolio.issues.length>1?'s':''} à vérifier`;
  allocations.group.update(aggregate(portfolio.assets,'group'),portfolio.value);
  allocations.sector.update(aggregate(portfolio.assets,'sector'),portfolio.value);
  allocations.asset.update(aggregate(portfolio.assets,'id',(id,asset)=>asset.isCash?asset.name:asset.name||id),portfolio.value);
  renderAssets(); renderDividends(); renderDialog(); renderPerformanceSummary(portfolio.assets, $('#performanceSummary'), 'BILAN DES POSITIONS', { value: portfolio.value, depositTotal: portfolio.depositTotal || 0, envelopes: portfolio.envelopes || [] }); renderRealHistory();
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
async function load(force=false){const button=$('#refreshButton');button.classList.add('loading');window.freenarySync?.start();try{const response=await fetch(`/api/portfolio${force?'?refresh=1':''}`);if(response.status===401)return location.replace('/auth.html');const data=await response.json();if(!response.ok)throw new Error(data.error||'Données indisponibles');portfolio=data;render();if(force)toast('Cours et portefeuille actualisés')}catch(error){toast(error.message)}finally{button.classList.remove('loading');window.freenarySync?.end()}}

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
    performance.update(portfolio);
    toast('Historique du graphique réinitialisé');
    await load();
  } catch (error) {
    toast(error.message);
  } finally {
    button.disabled = false;
    button.textContent = 'RESET graph';
  }
}

window.addEventListener('freenary:csv-imported',event=>{const data=event.detail;event.preventDefault();portfolio=data.portfolio;render();showImportResult(data.issues,data.imported,data.file);toast(`${data.imported} lignes importées`)});
window.addEventListener('freenary:csv-import-failed',event=>{const error=event.detail;event.preventDefault();if(error.details)showValidationErrors(error.details,error.file);toast(error.message)});

async function boot(){try{const response=await fetch('/api/auth/me');if(!response.ok)return location.replace('/auth.html');currentUser=(await response.json()).user;$('#welcomeName').textContent=currentUser.name.split(/\s+/)[0];$('#accountButton').textContent=currentUser.name.split(/\s+/).map(part=>part[0]).join('').slice(0,2).toUpperCase();await load();loadSavedOptions();privateTab.refresh().catch(()=>{})}catch(error){toast(error.message)}}

$('#resetGraphButton').addEventListener('click', resetGraph);
$('#refreshButton').addEventListener('click',()=>load(true));
[$('#openGroups'),$('#openGroupsBottom')].forEach(button=>button.addEventListener('click',()=>{renderDialog();$('#groupDialog').showModal()}));$('#closeDialog').addEventListener('click',()=>$('#groupDialog').close());$('#groupDialog').addEventListener('click',event=>{if(event.target===$('#groupDialog'))$('#groupDialog').close()});
$('#showIssues').addEventListener('click',()=>showImportResult(portfolio.issues,0,portfolio.sourceName));$('#closeImportDialog').addEventListener('click',()=>$('#importDialog').close());$('#importDialog').addEventListener('click',event=>{if(event.target===$('#importDialog'))$('#importDialog').close()});
const realForm=$('#realTradeForm');
// Private ISINs: a name instead of an ISIN, never quoted, priced by hand in the "ISIN privés" tab.
const privateToggle=mountPrivateToggle({form:realForm,label:$('#realIdentifierLabel'),quoteButton:$('#realQuoteButton'),status:$('#realQuoteStatus')});
const privateTab=mountPrivateTab({rows:'#privateRows',onChange:()=>load(),onLoaded:assets=>privateToggle.setNames(assets.map(asset=>asset.name)),message:(text,error)=>toast(text)});
realForm.elements.identifier.addEventListener('input',()=>{clearTimeout(realQuoteTimer);realQuoteName='';if(privateToggle.isPrivate())return;$('#realQuoteStatus').textContent='Recherche de la cotation…';realQuoteTimer=setTimeout(lookupRealQuote,500)});
$('#realQuoteButton').addEventListener('click',lookupRealQuote);
for(const name of ['shares','price','fxRate'])realForm.elements[name].addEventListener('input',renderRealTradePreview);
realForm.elements.currency.addEventListener('change',()=>{const usd=realForm.elements.currency.value==='USD';realForm.elements.price.value='';realForm.elements.fxRate.value='';realForm.elements.fxRate.disabled=!usd;realForm.elements.fxRate.required=usd;$('#realFxFields').hidden=!usd;$('#realPriceLabel').textContent=`Prix d’achat par action (${usd?'USD $':'EUR €'})`;renderRealTradePreview()});
$('#realFxButton').addEventListener('click',async()=>{try{const result=await fetch('/api/virtual/fx?currency=USD').then(r=>r.json());if(!result.rate)throw new Error(result.error||'Taux indisponible');realForm.elements.fxRate.value=result.rate;renderRealTradePreview()}catch(error){$('#realQuoteStatus').textContent=error.message}});
realForm.addEventListener('submit',async event=>{event.preventDefault();const button=$('#realTradeSubmit');button.disabled=true;try{const isPrivate=privateToggle.isPrivate();const payload={private:isPrivate,identifier:realForm.elements.identifier.value,name:isPrivate?realForm.elements.identifier.value:realQuoteName,group:realForm.elements.group.value,side:'buy',sector:realForm.elements.sector.value,shares:realForm.elements.shares.value,price:realForm.elements.price.value,currency:realForm.elements.currency.value,fxRate:realForm.elements.fxRate.value};const response=await fetch('/api/portfolio/trade',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(payload)}),data=await response.json();if(!response.ok)throw new Error(data.error||'Achat impossible');portfolio=data;render();realForm.elements.shares.value='';renderRealTradePreview();if(isPrivate)privateTab.refresh();toast('Achat ajouté au portefeuille réel')}catch(error){$('#realQuoteStatus').textContent=error.message}finally{button.disabled=false}});
const sellForm=$('#realSellForm');
sellForm.elements.mode.addEventListener('change',()=>{const partial=sellForm.elements.mode.value==='partial';$('#realSellSharesField').hidden=!partial;sellForm.elements.shares.disabled=!partial;sellForm.elements.shares.required=partial;realSellPreview()});
for(const name of ['shares','price','fxRate'])sellForm.elements[name].addEventListener('input',realSellPreview);
sellForm.elements.currency.addEventListener('change',()=>{const usd=sellForm.elements.currency.value==='USD';sellForm.elements.fxRate.value='';sellForm.elements.fxRate.disabled=!usd;sellForm.elements.fxRate.required=usd;$('#realSellFxFields').hidden=!usd;$('#realSellPriceLabel').textContent=`Prix de vente par action (${usd?'USD $':'EUR €'})`;realSellPreview()});
$('#realSellFxButton').addEventListener('click',async()=>{try{const result=await fetch('/api/virtual/fx?currency=USD').then(r=>r.json());if(!result.rate)throw new Error(result.error||'Taux indisponible');sellForm.elements.fxRate.value=result.rate;realSellPreview()}catch(error){$('#realSellError').textContent=error.message}});
for(const selector of ['#closeRealSell','#cancelRealSell'])$(selector).addEventListener('click',()=>$('#realSellDialog').close());
sellForm.addEventListener('submit',async event=>{event.preventDefault();if(!realSellPosition)return;const button=$('#confirmRealSell');button.disabled=true;try{const payload={identifier:realSellPosition.id,group:realSellPosition.group,name:realSellPosition.name,side:'sell',confirmed:true,shares:sellForm.elements.mode.value==='all'?realSellPosition.shares:sellForm.elements.shares.value,price:sellForm.elements.price.value,currency:sellForm.elements.currency.value,fxRate:sellForm.elements.fxRate.value};const response=await fetch('/api/portfolio/trade',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(payload)}),data=await response.json();if(!response.ok)throw new Error(data.error||'Vente impossible');$('#realSellDialog').close();portfolio=data;render();toast('Vente enregistrée · produit ajouté aux liquidités')}catch(error){$('#realSellError').textContent=error.message}finally{button.disabled=false}});
mountTabs($('#viewTabs'),{initial:'value'});
boot();setInterval(()=>{if(portfolio&&!document.hidden)load()},5*60_000); // live prices while the page is open
