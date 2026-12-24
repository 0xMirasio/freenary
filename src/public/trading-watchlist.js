import { sessionIcon } from '/trading-session.js?v=20261224-v174';
const folderIcon = '<svg aria-hidden="true" viewBox="0 0 24 24"><path d="M3 6h6l2 2h10v11H3z"/></svg>';
const trashIcon = '<svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="M4 7h16M9 7V4h6v3m3 0-1 13H7L6 7m4 4v5m4-5v5"/></svg>';

export function mountWatchlist({list, rootDrop, status, api, logo, select, reload, applyState, decimal, signedText, percentText, direction}) {
  const scroller = list.closest('.watch-scroll');
  let nodes = new Map(), children = new Map(), drag = null, suppressClickUntil = 0, busy = false;

  function el(tag, text, cls) {
    const node = document.createElement(tag);
    if (text != null) node.textContent = text;
    if (cls) node.className = cls;
    return node;
  }

  async function organize(data) {
    if (busy) return;
    busy = true;
    status.textContent = '';
    try {
      applyState(await api('/api/trading/organization', data));
    } catch (error) {
      status.textContent = error.message;
    } finally { busy = false; }
  }

  function folderName(parent = null) {
    const name = window.prompt('Nom du nouveau dossier');
    if (name?.trim()) organize({action:'create', name, parent});
  }

  function watchMenu(folder, details) {
    const summary = el('summary', '•••');
    summary.setAttribute('aria-label', `Options du dossier ${folder.name}`);
    const actions = el('div');
    const add = (name, action) => {
      const button = el('button', name);
      button.type = 'button';
      button.addEventListener('click', () => { details.open = false; action(); });
      actions.append(button);
    };
    add('Renommer', () => {
      const name = window.prompt('Nouveau nom du dossier', folder.name);
      if (name?.trim()) organize({action:'rename', id:folder.id, name});
    });
    add('Sous-dossier', () => folderName(folder.id));
    if (folder.parent != null) add('Déplacer à la racine', () => organize({action:'move', node:folder.key, parent:null}));
    add('Supprimer', () => {
      if (window.confirm(`Supprimer « ${folder.name} » ? Son contenu remontera au niveau supérieur.`)) {
        organize({action:'delete', id:folder.id});
      }
    });
    details.append(summary, actions);
  }

  function folderRow(folder, depth) {
    const row = el('tr', null, 'watch-folder-row');
    const cell = el('td');
    cell.colSpan = 3;
    cell.style.paddingInlineStart = (4 + Math.min(depth, 7) * 11) + 'px';
    const line = el('div', null, 'watch-folder-line');
    const button = el('button', null, 'watch-folder-toggle watch-drag-handle');
    button.type = 'button';
    button.setAttribute('aria-expanded', String(!folder.collapsed));
    button.append(el('span', folder.collapsed ? '▸' : '▾'));
    button.insertAdjacentHTML('beforeend', folderIcon);
    button.append(el('span', folder.name));
    button.title = folder.collapsed ? 'Déplier le dossier' : 'Replier le dossier';
    button.addEventListener('click', () => organize({action:'collapse', id:folder.id, collapsed:!folder.collapsed}));
    const details = el('details', null, 'watch-folder-menu');
    watchMenu(folder, details);
    line.append(button, details);
    cell.append(line);
    row.append(cell);
    return row;
  }

  function trackerRow(item, depth, selected, focused) {
    const row = el('tr');
    const active = item.identifier === selected;
    if (active) row.classList.add('market-selected');
    if (item.changePercent >= 10) row.classList.add('watch-strong-gain');
    if (item.changePercent <= -10) row.classList.add('watch-strong-loss');
    const button = el('button', null, 'watch-instrument watch-drag-handle');
    button.type = 'button';
    button.dataset.instrument = item.identifier;
    button.setAttribute('aria-current', String(active));
    button.title = [item.name, item.identifier, ...item.sources].filter(Boolean).join(' · ');
    const identity = el('span');
    const symbol = item.symbol || item.identifier;
    const detail = item.name && item.name !== symbol ? item.name : item.identifier;
    identity.append(el('strong', symbol), el('small', detail));
    button.append(logo(item), identity);
    button.addEventListener('click', () => select(item.identifier));
    const first = el('td');
    first.style.paddingInlineStart = (10 + Math.min(depth, 3) * 9) + 'px';
    first.append(button);
    // Price, day change and, outside the session, the pre or post-market quote.
    const quote = el('td', null, 'watch-quote');
    const price = el('span', Number.isFinite(item.price) ? decimal.format(item.price) : '—', 'watch-price');
    if (item.currency) price.append(el('small', item.currency));
    const day = el('span', null, `watch-day ${direction(item.change)}`);
    day.append(el('span', signedText(item.change)), el('span', percentText(item.changePercent)));
    quote.append(price, day);
    if (item.pmPhase && Number.isFinite(item.pmPercent)) {
      const pm = el('span', null, 'watch-pm');
      pm.innerHTML = sessionIcon(item.pmPhase);
      if (Number.isFinite(item.pmPrice)) pm.append(el('span', decimal.format(item.pmPrice)));
      const move = el('span', null, `watch-pm-move ${direction(item.pmPercent)}`);
      if (Number.isFinite(item.pmChange)) move.append(el('span', signedText(item.pmChange)));
      move.append(el('span', percentText(item.pmPercent)));
      pm.append(move);
      quote.append(pm);
    }
    const actions = el('td');
    const remove = el('button', null, 'watch-remove');
    remove.type = 'button';
    remove.setAttribute('aria-label', `Retirer ${item.identifier} de la liste de suivi`);
    remove.title = 'Retirer de la liste de suivi';
    remove.innerHTML = trashIcon;
    remove.addEventListener('click', async () => {
      if (!window.confirm(`Retirer ${symbol} (${item.identifier}) de la liste de suivi ? Les positions du portefeuille seront conservées.`)) return;
      remove.disabled = true;
      status.textContent = '';
      try {
        await api('/api/trading/watchlist', {identifier:item.identifier, remove:true});
        await reload();
        status.textContent = `${symbol} retiré. Tu peux le rajouter avec « + ».`;
      } catch (error) {
        status.textContent = error.message;
        remove.disabled = false;
      }
    });
    actions.append(remove);
    row.append(first, quote, actions);
    row.addEventListener('click', event => { if (!event.target.closest('button')) select(item.identifier); });
    if (focused === item.identifier) requestAnimationFrame(() => button.focus({preventScroll:true}));
    return row;
  }

  function render(instruments, folders, selected) {
    if (drag?.active) return;
    const scrollPosition = scroller.scrollTop;
    const focused = document.activeElement?.dataset.instrument;
    nodes = new Map();
    const add = (key, node) => nodes.set(key, {...node, key});
    for (const folder of folders) add(`folder:${folder.id}`, {...folder, folder:true, label:folder.name});
    for (const item of instruments) add(`tracker:${item.identifier}`, {...item, label:item.identifier});
    children = new Map();
    for (const node of nodes.values()) {
      if (node.parent != null && !nodes.has(`folder:${node.parent}`)) node.parent = null;
      const group = children.get(node.parent ?? null) || [];
      group.push(node);
      children.set(node.parent ?? null, group);
    }
    for (const group of children.values()) {
      group.sort((a,b) => (a.position ?? Infinity)-(b.position ?? Infinity) || a.label.localeCompare(b.label));
    }
    list.replaceChildren();
    function addBranch(parent, depth) {
      for (const node of children.get(parent) || []) {
        const row = node.folder ? folderRow(node, depth) : trackerRow(node, depth, selected, focused);
        row.dataset.node = node.key;
        list.append(row);
        if (node.folder && !node.collapsed) addBranch(node.id, depth+1);
      }
    }
    addBranch(null, 0);
    if (!nodes.size) {
      const row = el('tr'), cell = el('td', 'Aucun instrument suivi.');
      cell.colSpan = 3;
      row.append(cell);
      list.append(row);
    }
    scroller.scrollTop = scrollPosition;
  }

  function unmark() {
    if (drag?.mark) drag.mark.classList.remove('watch-drop-before', 'watch-drop-after', 'watch-drop-inside');
    if (drag) { drag.mark = null; drag.target = null; }
  }

  function updateTarget() {
    unmark();
    const under = document.elementFromPoint(drag.x, drag.y);
    if (under?.closest('#watchRootDrop')) {
      drag.target = {parent:null, before:null};
      drag.mark = rootDrop;
      rootDrop.classList.add('watch-drop-inside');
      return;
    }
    const row = under?.closest('tr[data-node]');
    const next = row && nodes.get(row.dataset.node);
    if (!next || next.key === drag.key) return;
    const rect = row.getBoundingClientRect();
    const fraction = (drag.y - rect.top) / rect.height;
    const parent = next.parent ?? null;
    const mode = next.folder && fraction >= .26 && fraction <= .74 ? 'inside' : fraction < .5 ? 'before' : 'after';
    const siblings = children.get(parent) || [];
    const index = siblings.findIndex(node => node.key === next.key);
    const target = mode === 'inside' ? {parent:next.id, before:null} :
      {parent, before:mode === 'before' ? next.key : siblings[index+1]?.key ?? null};
    for (let ancestor = target.parent; ancestor != null; ancestor = nodes.get(`folder:${ancestor}`)?.parent) {
      if (`folder:${ancestor}` === drag.key) return;
    }
    drag.target = target;
    drag.mark = row;
    row.classList.add('watch-drop-' + mode);
  }

  function scrollDuringDrag() {
    if (!drag?.active) return;
    const bounds = scroller.getBoundingClientRect();
    if (drag.x >= bounds.left && drag.x <= bounds.right && drag.y >= bounds.top && drag.y <= bounds.bottom) {
      const move = drag.y < bounds.top+24 ? -9 : drag.y > bounds.bottom-24 ? 9 : 0;
      if (move) { scroller.scrollTop += move; updateTarget(); }
    }
    drag.frame = requestAnimationFrame(scrollDuringDrag);
  }

  list.addEventListener('pointerdown', event => {
    if (busy || event.button !== 0 || !event.target.closest('.watch-drag-handle')) return;
    // With a finger the list must scroll: a row is moved by its logo (or folder icon) only.
    if (event.pointerType === 'touch' && !event.target.closest('.market-logo, svg')) return;
    const row = event.target.closest('tr[data-node]');
    if (!row) return;
    drag = {key:row.dataset.node, id:event.pointerId, x:event.clientX, y:event.clientY, active:false};
  });
  window.addEventListener('pointermove', event => {
    if (event.pointerId !== drag?.id) return;
    if (!drag.active) {
      if (Math.hypot(event.clientX-drag.x,event.clientY-drag.y)<6) return;
      drag.active = true;
      rootDrop.hidden = false;
      scrollDuringDrag();
    }
    drag.x = event.clientX;
    drag.y = event.clientY;
    if (event.cancelable) event.preventDefault();
    updateTarget();
  }, {passive:false});
  function stop(event, drop) {
    if (event.pointerId !== drag?.id) return;
    const {key, active, target, frame} = drag;
    unmark();
    drag = null;
    if (!active) return;
    cancelAnimationFrame(frame);
    rootDrop.hidden = true;
    suppressClickUntil = performance.now() + 250;
    if (drop && target) organize({action:'move', node:key, ...target});
  }
  window.addEventListener('pointerup', event => stop(event, true));
  window.addEventListener('pointercancel', event => stop(event, false));
  list.addEventListener('click', event => {
    if (event.detail && performance.now() < suppressClickUntil) {
      event.preventDefault();
      event.stopImmediatePropagation();
    }
  }, true);
  return {render, newFolder:() => folderName(), get busy() {return busy || Boolean(drag?.active);}};
}
