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

export function renderPerformanceSummary(assets, container, label = 'BILAN DES POSITIONS') {
  const summary = performanceSummary(assets);
  const signed = value => `${value >= 0 ? '+' : '−'}${amount.format(Math.abs(value))}`;
  const rate = value => value === null ? '—' : `${value >= 0 ? '+' : ''}${percent.format(value)} %`;
  const row = item => `<tr><th scope="row">${escape(item.name)}${item.missing ? ' · partiel' : ''}</th><td>${amount.format(item.cost)}</td><td class="${item.gain < 0 ? 'negative' : 'positive'}">${item.count ? signed(item.gain) : '—'}</td><td class="${item.gain < 0 ? 'negative' : 'positive'}">${rate(item.percent)}</td></tr>`;
  container.innerHTML = `<div class="card-heading"><div><p class="eyebrow">${escape(label)}</p><h2>Plus / moins-value générale</h2></div></div><p class="summary-explanation">Somme des plus et moins-values latentes des positions ouvertes, hors liquidités. Performance = gain total ÷ coût d’acquisition total.</p><div class="summary-total"><div><span>Plus / moins-value totale</span><strong class="${summary.total.gain < 0 ? 'negative' : 'positive'}">${summary.total.count ? signed(summary.total.gain) : '—'}</strong></div><div><span>Performance pondérée</span><strong class="${summary.total.gain < 0 ? 'negative' : 'positive'}">${rate(summary.total.percent)}</strong></div></div>${summary.groups.length ? `<div class="table-wrap"><table class="summary-table"><thead><tr><th>Enveloppe</th><th>Coût d’acquisition</th><th>Plus / moins-value</th><th>Performance</th></tr></thead><tbody>${summary.groups.map(row).join('')}</tbody></table></div>` : '<p class="muted">Aucune position à récapituler.</p>'}${summary.total.missing ? `<p class="summary-explanation">Bilan partiel : ${summary.total.missing} position(s) sans valeur ou coût disponible sont exclues.</p>` : ''}`;
}
