/* Donut charts and legends shared by the real and virtual portfolios. */
const palette = ['#839ef6', '#e78acb', '#eaa65b', '#aa8cf2', '#5fc4a5', '#e56c66', '#78b9d2', '#d4bd5d'];
export const sliceColor = index => index < palette.length ? palette[index] : `hsl(${Math.round(index * 137.508) % 360} 52% 62%)`;
const locale = () => globalThis.LOCALE || 'fr-FR';
const decimal = () => new Intl.NumberFormat(locale(), { maximumFractionDigits: 2 });
const euro = () => new Intl.NumberFormat(locale(), { style: 'currency', currency: 'EUR', maximumFractionDigits: 0 });
const compact = () => new Intl.NumberFormat(locale(), { notation: 'compact', maximumFractionDigits: 1 });
const escapeHtml = value => String(value).replace(/[&<>'"]/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', "'": '&#039;', '"': '&quot;' }[char]));

/** Sum positive values by key. `label` turns the key into a display name. */
export function aggregate(items, key, label = value => value) {
  const totals = new Map();
  for (const item of items) {
    if (!Number.isFinite(item.value) || item.value <= 0) continue;
    const name = label(item[key], item);
    totals.set(name, (totals.get(name) || 0) + item.value);
  }
  return [...totals].map(([name, value]) => ({ name, value })).sort((a, b) => b.value - a.value);
}

/** idle(items,total) → {value,label} shown in the donut centre when no slice is selected. */
export function mountAllocation({ donut, legend, idle }) {
  let items = [], total = 0, selected = null;
  function paint() {
    const centre = donut.firstElementChild;
    if (!items.length || !total) {
      donut.style.background = 'var(--s3)';
      centre.innerHTML = '<strong>—</strong><span>Aucune donnée</span>';
      donut.onclick = null;
      legend.innerHTML = '<span class="muted">Aucune donnée à répartir.</span>';
      return;
    }
    let cursor = 0;
    donut.style.background = `conic-gradient(${items.map((item, index) => {
      const start = cursor; cursor += item.value / total * 100;
      return `${sliceColor(index)} ${start}% ${cursor}%`;
    }).join(',')})`;
    const current = items.find(item => item.name === selected);
    const base = idle(items, total);
    centre.innerHTML = current
      ? `<strong>${decimal().format(current.value / total * 100)} %</strong><span title="${escapeHtml(current.name)}">${escapeHtml(current.name)}</span>`
      : `<strong>${escapeHtml(base.value)}</strong><span>${escapeHtml(base.label)}</span>`;
    donut.setAttribute('aria-label', current ? `${current.name}, ${decimal().format(current.value / total * 100)} %` : 'Cliquer sur une couleur pour afficher son détail');
    donut.onclick = event => {
      const box = donut.getBoundingClientRect();
      const angle = (Math.atan2(event.clientY - (box.top + box.height / 2), event.clientX - (box.left + box.width / 2)) * 180 / Math.PI + 450) % 360;
      let sum = 0;
      const hit = items.findIndex(item => (sum += item.value / total * 360) >= angle);
      selected = items[Math.max(0, hit)].name;
      paint();
    };
    legend.innerHTML = items.map((item, index) => `<button type="button" class="legend-row${selected === item.name ? ' selected' : ''}" data-name="${escapeHtml(item.name)}"><i class="legend-dot" style="background:${sliceColor(index)}"></i><span class="legend-name">${escapeHtml(item.name)}</span><span class="legend-value"><strong>${euro().format(item.value)}</strong><span>${decimal().format(item.value / total * 100)} %</span></span></button>`).join('');
    legend.querySelectorAll('.legend-row').forEach(row => row.addEventListener('click', () => { selected = row.dataset.name; paint(); }));
  }
  return { update(nextItems, nextTotal) { items = nextItems; total = nextTotal; paint(); } };
}

export const compactEuro = value => `${compact().format(value)} €`;
