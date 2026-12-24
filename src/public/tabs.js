import { getView, setView, page } from '/ui-state.js?v=20261220-v150';
import { addTabIcon } from '/tab-icons.js?v=20261224-v176';
/* Tab bar shared by the real, virtual and news pages. Panels are [data-tab-panel] elements; the choice is kept in the URL hash. */
export function mountTabs(bar, { initial, onChange } = {}) {
  const buttons = [...bar.querySelectorAll('[data-tab]')];
  const panels = [...document.querySelectorAll('[data-tab-panel]')];
  buttons.forEach(addTabIcon);
  const known = new Set(buttons.map(button => button.dataset.tab));
  function select(name, { focus = false, remember = true } = {}) {
    if (name === 'private' && known.has('manage')) name = 'manage'; // private ISINs are part of "Gestion" now
    if (!known.has(name)) name = initial || buttons[0].dataset.tab;
    for (const button of buttons) {
      const active = button.dataset.tab === name;
      button.classList.toggle('active', active);
      button.setAttribute('aria-selected', String(active));
      button.tabIndex = active ? 0 : -1;
      if (active) {
        if (focus) button.focus();
        button.scrollIntoView?.({ block: 'nearest', inline: 'nearest' });
      }
    }
    for (const panel of panels) panel.hidden = panel.dataset.tabPanel !== name;
    if (remember && location.hash !== '#' + name) history.replaceState(null, '', '#' + name);
    setView(`${page}.tab`, name);
    window.dispatchEvent(new Event('resize')); // charts drawn while hidden measure themselves again
    onChange?.(name);
    return name;
  }
  bar.setAttribute('role', 'tablist');
  for (const button of buttons) button.setAttribute('role', 'tab');
  bar.addEventListener('click', event => {
    const button = event.target.closest('[data-tab]');
    if (!button) return;
    select(button.dataset.tab);
    // In the bottom bar of a phone another section starts from its top.
    if (getComputedStyle(bar).position === 'fixed') window.scrollTo(0, 0);
  });
  bar.addEventListener('keydown', event => {
    const step = { ArrowRight: 1, ArrowLeft: -1 }[event.key];
    if (!step) return;
    const index = buttons.findIndex(button => button.classList.contains('active'));
    select(buttons[(index + step + buttons.length) % buttons.length].dataset.tab, { focus: true });
    event.preventDefault();
  });
  window.addEventListener('hashchange', () => select(location.hash.slice(1), { remember: false }));
  // A link with #tab wins; otherwise the tab the user left the page on.
  return select(location.hash.slice(1) || getView(`${page}.tab`, initial), { remember: false });
}
