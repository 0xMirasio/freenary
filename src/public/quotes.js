const decimal = new Intl.NumberFormat('fr-FR', { maximumFractionDigits: 6 });
const euros = new Intl.NumberFormat('fr-FR', { style:'currency', currency:'EUR', maximumFractionDigits:6 });
const escape = value => String(value).replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));

export function formatNativePrice(price, currency, display = 'code') {
  if (!Number.isFinite(price) || !currency) return '—';
  if (currency === 'GBp') return `${decimal.format(price)} GBp`;
  try {
    return new Intl.NumberFormat('fr-FR', {style:'currency',currency,currencyDisplay:display,maximumFractionDigits:6}).format(price);
  } catch (_) { return `${decimal.format(price)} ${currency}`; }
}

export function nativePriceOnlyMarkup(price, currency) {
  if (!Number.isFinite(price) || !currency) return '—';
  const display = currency==='USD'||currency==='EUR'?'narrowSymbol':'code';
  return `<span class="dual-quote"><strong>${escape(formatNativePrice(price,currency,display))}</strong></span>`;
}

export function nativeQuoteMarkup(price, currency, priceEur) {
  if (!Number.isFinite(price) || !currency) return Number.isFinite(priceEur)?escape(euros.format(priceEur)):'—';
  return `<span class="dual-quote"><strong>${escape(formatNativePrice(price,currency))}</strong>${currency!=='EUR'&&Number.isFinite(priceEur)?`<small>${escape(euros.format(priceEur))}</small>`:''}</span>`;
}
