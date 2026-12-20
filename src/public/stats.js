const amount = new Intl.NumberFormat((globalThis.LOCALE||'fr-FR'), { style: 'currency', currency: 'EUR', maximumFractionDigits: 2 });
const percent = new Intl.NumberFormat((globalThis.LOCALE||'fr-FR'), { maximumFractionDigits: 2 });
const escape = value => String(value).replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));

export function performanceSummary(assets) {
  const groups = new Map();
  const total = { cost: 0, gain: 0, missing: 0, count: 0 };
  for (const asset of assets) {
    if (asset.isCash) continue;
    const name = asset.group || 'Sans enveloppe';
    if (!groups.has(name)) groups.set(name, { name, cost: 0, gain: 0, missing: 0, count: 0 });
    const group = groups.get(name);
    if (!Number.isFinite(asset.value) || !Number.isFinite(asset.cost)) {
      group.missing++; total.missing++; continue;
    }
    group.cost += asset.cost; total.cost += asset.cost;
    group.gain += asset.value - asset.cost; total.gain += asset.value - asset.cost;
    group.count++; total.count++;
  }
  const finish = row => ({ ...row, percent: row.cost ? row.gain / row.cost * 100 : null });
  return { total: finish(total), groups: [...groups.values()].map(finish).sort((a,b) => a.name.localeCompare(b.name)) };
}

/** Gains summary. With the portfolio's value and deposits (options), the realised gain (sales, dividends, fees)
    and the total gain (value − deposits) are shown next to the latent one, also per envelope. */
export function renderPerformanceSummary(assets, container, label = 'BILAN DES POSITIONS', { value, depositTotal = 0, envelopes = [] } = {}) {
  const summary = performanceSummary(assets);
  const signed = value => `${value >= 0 ? '+' : '−'}${amount.format(Math.abs(value))}`;
  const rate = value => value === null || !Number.isFinite(value) ? '—' : `${value >= 0 ? '+' : ''}${percent.format(value)} %`;
  const tone = value => value < 0 ? 'negative' : 'positive';
  const known = depositTotal > 0 && Number.isFinite(value);
  const totalGain = known ? value - depositTotal : null;
  const realized = known ? totalGain - summary.total.gain : null;
  const byEnvelope = new Map(envelopes.filter(item => item.deposits > 0).map(item => [item.name, item.value - item.deposits]));
  const extra = item => {
    if (!known) return '';
    const total = byEnvelope.has(item.name) ? byEnvelope.get(item.name) : null;
    const done = total === null ? null : total - item.gain;
    return `<td class="${tone(done)}">${done === null ? '—' : signed(done)}</td><td class="${tone(total)}">${total === null ? '—' : signed(total)}</td>`;
  };
  const row = item => `<tr><th scope="row">${escape(item.name)}${item.missing ? ' · partiel' : ''}</th><td>${amount.format(item.cost)}</td><td class="${tone(item.gain)}">${item.count ? signed(item.gain) : '—'}</td><td class="${tone(item.gain)}">${rate(item.percent)}</td>${extra(item)}</tr>`;
  const tile = (name, figure, cls) => `<div><span>${name}</span><strong class="${cls}">${figure}</strong></div>`;
  const tiles = tile('Plus / moins-value latente', summary.total.count ? signed(summary.total.gain) : '—', tone(summary.total.gain))
    + tile('Performance pondérée', rate(summary.total.percent), tone(summary.total.gain))
    + (known ? tile('Plus-value réalisée', signed(realized), tone(realized)) + tile('Plus-value totale', `${signed(totalGain)} <small>${rate(totalGain / depositTotal * 100)}</small>`, tone(totalGain)) : '');
  const head = `<th>Enveloppe</th><th>Coût d’acquisition</th><th>Latente</th><th>Performance</th>${known ? '<th>Réalisée</th><th>Totale</th>' : ''}`;
  container.innerHTML = `<div class="card-heading"><div><p class="eyebrow">${escape(label)}</p><h2>Plus / moins-value générale</h2></div></div><div class="summary-total">${tiles}</div>${summary.groups.length ? `<div class="table-wrap"><table class="summary-table"><thead><tr>${head}</tr></thead><tbody>${summary.groups.map(row).join('')}</tbody></table></div>` : '<p class="muted">Aucune position à récapituler.</p>'}${summary.total.missing ? `<p class="summary-explanation">Bilan partiel : ${summary.total.missing} position(s) sans valeur ou coût disponible sont exclues.</p>` : ''}`;
}
