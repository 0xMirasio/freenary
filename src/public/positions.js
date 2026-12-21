import { nativePriceOnlyMarkup } from '/quotes.js?v=20261202-shared-performance';
import { getView, setView, page } from '/ui-state.js?v=20261220-v150';

export const variationPeriods = {'1d':'1J','7d':'7J','1m':'1M','3m':'3M','1y':'1Y',all:'All Time'};
const euro = new Intl.NumberFormat((globalThis.LOCALE||'fr-FR'),{style:'currency',currency:'EUR',maximumFractionDigits:2});
const decimal = new Intl.NumberFormat((globalThis.LOCALE||'fr-FR'),{maximumFractionDigits:2});
const shares = new Intl.NumberFormat((globalThis.LOCALE||'fr-FR'),{maximumFractionDigits:8});
export const escapePositionText = value => String(value==null?'':value).replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const money = value => Number.isFinite(value)?euro.format(value):'—';
const signed = value => Number.isFinite(value)?`${value>=0?'+':'−'}${euro.format(Math.abs(value))}`:'—';
const percent = value => Number.isFinite(value)?`${value>=0?'+':''}${decimal.format(value)} %`:'—';
const stateClass = value => !Number.isFinite(value)?'unavailable':value<0?'negative':'positive';

export function positionVariation(asset,range) {
  return (asset.variations&&asset.variations[range]) || {amount:null,percent:null};
}

function icon(asset) {
  if(asset.isCash)return `<span class="asset-icon fallback-icon">${asset.currency==='USD'?'$':'€'}</span>`;
  const label=escapePositionText((asset.isPrivate?asset.name:(asset.symbol||asset.name||'•')).slice(0,2));
  return `<img class="asset-icon" src="${escapePositionText(asset.icon||'/icons/'+asset.id+'.png')}" alt="" onerror="this.hidden=true;this.nextElementSibling.hidden=false"><span class="asset-icon fallback-icon" hidden>${label}</span>`;
}

export function positionRow(asset,total,range,{actions,onAccount,quantityFormat=shares,priceDigits}={}) {
  const variation=positionVariation(asset,range),weight=Number.isFinite(asset.value)&&total?asset.value/total*100:null;
  const name=escapePositionText(asset.name),group=escapePositionText(asset.group),id=escapePositionText(asset.id);
  const account=onAccount?`<button type="button" class="account-pill account-link" data-account="${group}">${group}</button>`:`<span class="account-pill">${group}</span>`;
  const since=variation.since?`Cours de référence : ${new Date(variation.since).toLocaleDateString((globalThis.LOCALE||'fr-FR'))}${variation.asOf?' · dernière cotation : '+new Date(variation.asOf).toLocaleString((globalThis.LOCALE||'fr-FR')):''}`:'Historique boursier indisponible pour cette période';
  const highlight = asset.totalReturnPercent >= 30 ? 'position-strong-gain' :
    asset.totalReturnPercent <= -30 ? 'position-strong-loss' : '';
  return `<tr class="${highlight}" data-position="${id}"><td><div class="asset-cell">${icon(asset)}<div><div class="asset-name">${name}</div><div class="asset-id">${asset.isPrivate?'ISIN privé':`${escapePositionText(asset.symbol||asset.id)} · ${id}`}</div><div class="asset-holding">${asset.isCash?'Liquidités en '+escapePositionText(asset.currency||'EUR'):quantityFormat.format(asset.shares)+' parts'}</div></div></div></td><td>${account}</td><td class="weight-cell"><div class="weight-label"><span>${weight===null?'—':decimal.format(weight)+' %'}</span></div><div class="weight-bar"><i style="width:${weight===null?0:Math.max(0,Math.min(100,weight))}%"></i></div></td><td>${quantityFormat.format(asset.shares)}</td><td>${asset.isCash?'—':nativePriceOnlyMarkup(asset.price,asset.currency,priceDigits)}</td><td>${asset.isCash?'—':nativePriceOnlyMarkup(asset.pruQuote,asset.pruQuoteCurrency,priceDigits)}</td><td><strong>${money(asset.value)}</strong></td><td class="${stateClass(asset.totalReturnPercent)}">${percent(asset.totalReturnPercent)}</td><td class="${stateClass(asset.totalReturn)}">${signed(asset.totalReturn)}</td>${actions?`<td>${actions(asset)}</td>`:''}<td data-column="variation" class="${stateClass(variation.amount)}" title="${escapePositionText(since)}">${signed(variation.amount)}<br><small>${percent(variation.percent)}</small></td></tr>`;
}

export function createPositionTable({table,body,search,groupButton,variationSelect,actions,onAccount,onAction,priceDigits,quantityDigits=8,emptyText='Aucune position à afficher.',viewKey=`${page}.positions`}) {
  // Grouping, variation period and sort are restored as the user left them.
  let assets=[],total=0,grouped=getView(`${viewKey}.grouped`,false,[true,false]),range=getView(`${viewKey}.variation`,variationSelect.value||'1d',variationPeriods),sort=getView(`${viewKey}.sort`,{key:null,direction:'desc'});
  if(!sort||typeof sort!=='object')sort={key:null,direction:'desc'};
  variationSelect.value=range;groupButton.classList.toggle('active',grouped);groupButton.setAttribute('aria-pressed',String(grouped));
  const columns=actions?11:10;
  const quantityFormat=new Intl.NumberFormat((globalThis.LOCALE||'fr-FR'),{maximumFractionDigits:quantityDigits});
  const sortValue=asset=>sort.key==='variation'?positionVariation(asset,range).amount:sort.key==='weight'?(total?asset.value/total:null):asset[sort.key];
  function render() {
    const query=search.value.trim().toLocaleLowerCase((globalThis.LOCALE||'fr-FR'));
    const rows=assets.filter(a=>!query||`${a.name} ${a.symbol||''} ${a.id} ${a.group}`.toLocaleLowerCase((globalThis.LOCALE||'fr-FR')).includes(query));
    if(sort.key)rows.sort((a,b)=>{const x=sortValue(a),y=sortValue(b);if(!Number.isFinite(x))return Number.isFinite(y)?1:0;if(!Number.isFinite(y))return -1;return(x-y)*(sort.direction==='asc'?1:-1);});
    let html='';
    const row=asset=>positionRow(asset,total,range,{actions,onAccount,quantityFormat,priceDigits});
    if(grouped) {
      const groups=new Map();for(const asset of rows){if(!groups.has(asset.group))groups.set(asset.group,[]);groups.get(asset.group).push(asset);}
      for(const [name,items] of groups) {
        const label=escapePositionText(name),value=items.reduce((sum,a)=>sum+(Number.isFinite(a.value)?a.value:0),0);
        html+=`<tr class="group-row"><th colspan="${columns}" scope="rowgroup">${onAccount?`<button class="group-row-button" data-account="${label}">${label} · ${money(value)} ↗</button>`:`${label} · ${money(value)}`}</th></tr>`+items.map(row).join('');
      }
    } else html=rows.map(row).join('');
    body.innerHTML=html||`<tr class="empty-row"><td colspan="${columns}">${escapePositionText(query?'Aucun actif ne correspond à la recherche.':emptyText)}</td></tr>`;
    const heading=table.querySelector('[data-variation-label]');heading.textContent='Var. '+variationPeriods[range];
    for(const button of table.querySelectorAll('.sort-button')) {
      const active=button.dataset.sort===sort.key;button.classList.toggle('active',active);
      const arrow=button.querySelector('[data-sort-arrow]')||button.querySelector('span:last-child');
      if(arrow)arrow.textContent=active?(sort.direction==='asc'?'↑':'↓'):'↕';
      button.closest('th').setAttribute('aria-sort',active?(sort.direction==='asc'?'ascending':'descending'):'none');
    }
  }
  search.addEventListener('input',render);
  groupButton.addEventListener('click',()=>{grouped=!grouped;setView(`${viewKey}.grouped`,grouped);groupButton.classList.toggle('active',grouped);groupButton.setAttribute('aria-pressed',String(grouped));render();});
  variationSelect.addEventListener('change',()=>{range=variationPeriods[variationSelect.value]?variationSelect.value:'1d';setView(`${viewKey}.variation`,range);render();});
  table.querySelector('thead').addEventListener('click',event=>{const button=event.target.closest('[data-sort]');if(!button)return;sort=sort.key===button.dataset.sort?{key:sort.key,direction:sort.direction==='asc'?'desc':'asc'}:{key:button.dataset.sort,direction:'desc'};setView(`${viewKey}.sort`,sort);render();});
  body.addEventListener('click',event=>{const account=event.target.closest('[data-account]');if(account&&onAccount)onAccount(account.dataset.account);if(onAction)onAction(event);});
  return {update(nextAssets,nextTotal){assets=nextAssets;total=nextTotal;render();}};
}
