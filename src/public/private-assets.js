/* Private ISINs (v1.5.9): instruments the site does not track. The user names them when adding an operation;
   their price (EUR) is changed by hand in the "ISIN privés" tab of the real and the virtual pages. */

const eur = new Intl.NumberFormat((globalThis.LOCALE || 'fr-FR'), { style: 'currency', currency: 'EUR', maximumFractionDigits: 4 });
const escape = value => String(value).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const DAY = 86_400_000;

async function request(path, body) {
  const response = await fetch(path, body === undefined ? {} : { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  if (response.status === 401) { location.replace('/auth.html'); throw new Error('Connexion requise'); }
  const data = await response.json();
  if (!response.ok) throw new Error(data.error || 'Opération impossible');
  return data;
}

/** The "ISIN privé" switch of an operation form: a name replaces the ISIN, nothing is looked up, euros only. */
export function mountPrivateToggle({ form, label, quoteButton, status, onChange = () => {} }) {
  const toggle = form.elements.private, input = form.elements.identifier, currency = form.elements.currency;
  const original = { label: label.textContent, placeholder: input.placeholder, maxlength: input.maxLength };
  let datalist = document.getElementById('privateNames');
  if (!datalist) { datalist = document.createElement('datalist'); datalist.id = 'privateNames'; document.body.append(datalist); }
  const apply = () => {
    const on = toggle.checked;
    label.textContent = on ? 'Nom du fonds' : original.label;
    input.placeholder = on ? 'Fidelity World Fund A-ACC-EUR' : original.placeholder;
    input.maxLength = on ? 60 : original.maxlength;
    if (on) input.setAttribute('list', 'privateNames'); else input.removeAttribute('list');
    quoteButton.hidden = on;
    if (on) { currency.value = 'EUR'; currency.dispatchEvent(new Event('change')); }
    currency.disabled = on;
    if (status) status.textContent = '';
    onChange(on);
  };
  toggle.addEventListener('change', apply);
  return {
    isPrivate: () => toggle.checked,
    setNames(names) { datalist.replaceChildren(...names.map(name => new Option(name))); },
    reset() { if (toggle.checked) { toggle.checked = false; apply(); } },
  };
}

/** The "ISIN privés" tab: list, change the price, delete the unused ones. */
export function mountPrivateTab({ rows, onChange = async () => {}, onLoaded = () => {}, message = () => {} }) {
  const body = typeof rows === 'string' ? document.querySelector(rows) : rows;
  let assets = [];
  function render() {
    body.innerHTML = assets.map(asset => {
      const age = Math.floor((Date.now() - asset.updatedAt) / DAY);
      const stale = age >= 30 ? ' class="private-stale"' : '';
      const held = asset.realLines + asset.virtualLines > 0;
      const where = [asset.realLines ? `Réel · ${asset.realLines}` : '', asset.virtualLines ? `Virtuel · ${asset.virtualLines}` : ''].filter(Boolean).join(' · ') || '—';
      return `<tr><td><strong>${escape(asset.name)}</strong><small class="table-note">${escape(asset.identifier)}</small></td><td>${eur.format(asset.price)}</td>`
        + `<td${stale}>${new Date(asset.updatedAt).toLocaleDateString((globalThis.LOCALE || 'fr-FR'))}<small class="table-note">${age <= 0 ? 'aujourd’hui' : `il y a ${age} j`}</small></td><td>${escape(where)}</td>`
        + `<td><div class="position-row-actions"><button type="button" class="soft-button" data-private-price="${escape(asset.identifier)}">Modifier le prix</button>`
        + `${held ? '' : `<button type="button" class="soft-button" data-private-delete="${escape(asset.identifier)}">Supprimer</button>`}</div></td></tr>`;
    }).join('') || '<tr><td colspan="5" class="empty-paper">Aucun ISIN privé. Cochez « ISIN privé » dans « Ajouter une opération » pour en créer un.</td></tr>';
  }
  async function refresh() {
    assets = (await request('/api/private')).assets;
    render(); onLoaded(assets);
  }
  body.addEventListener('click', async event => {
    const button = event.target.closest('button');
    if (!button) return;
    const price = button.dataset.privatePrice, remove = button.dataset.privateDelete;
    const asset = assets.find(item => item.identifier === (price || remove));
    if (!asset) return;
    try {
      if (price) {
        const typed = window.prompt(`Nouveau prix de « ${asset.name} » (EUR)`, String(asset.price));
        if (typed === null || Number(typed.replace(',', '.')) === asset.price) return;
        button.disabled = true;
        assets = (await request('/api/private/price', { identifier: asset.identifier, price: typed.replace(',', '.') })).assets;
        message(`Prix de « ${asset.name} » mis à jour.`);
      } else {
        if (!window.confirm(`Supprimer l’ISIN privé « ${asset.name} » ?`)) return;
        assets = (await request('/api/private/delete', { identifier: asset.identifier })).assets;
        message(`ISIN privé « ${asset.name} » supprimé.`);
      }
      render(); onLoaded(assets); await onChange();
    } catch (error) { message(error.message, true); } finally { button.disabled = false; }
  });
  return { refresh, assets: () => assets };
}
