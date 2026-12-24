/* Line icons of the section tabs: beside the name on a computer, alone in the bottom bar of a phone. */
const ICONS = {
  value: '<path d="M4 11l8-7 8 7M6 10v10h4v-6h4v6h4V10"/>',
  allocation: '<path d="M11 4a8 8 0 1 0 9 9h-9z"/><path d="M14 3a7 7 0 0 1 7 7h-7z"/>',
  positions: '<path d="M4 8h16v11H4zM9 8V5h6v3M4 13h16M11 13v2h2v-2"/>',
  operation: '<circle cx="12" cy="12" r="9"/><path d="M12 8v8M8 12h8"/>',
  dividends: '<circle cx="12" cy="7" r="4"/><path d="M12 5.5v3M3 16h3l4 1h4a1.5 1.5 0 0 1 0 3h-4M14 17l5-2a1.5 1.5 0 0 1 1 3l-7 3-7-2H3"/>',
  review: '<path d="M6 3h13v18H6a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2zM4 18h15M9 8h6M9 12h6"/>',
  feed: '<path d="M6 3h13v18H6a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2zM4 18h15M9 8h6M9 12h6"/>',
  setup: '<circle cx="12" cy="12" r="3"/><path d="M12 2v3M12 19v3M2 12h3M19 12h3M4.9 4.9L7 7M17 17l2.100 2.100M19.100 4.900L17 7M7 17l-2.100 2.100"/>',
  manage: '<circle cx="12" cy="12" r="3"/><path d="M12 2v3M12 19v3M2 12h3M19 12h3M4.9 4.9L7 7M17 17l2.100 2.100M19.100 4.900L17 7M7 17l-2.100 2.100"/>'
};

export function addTabIcon(button) {
  const icon = ICONS[button.dataset.tab];
  if (!icon || button.querySelector('svg')) return;
  const label = document.createElement('span');
  label.append(...button.childNodes);
  button.title = label.textContent.trim();
  button.setAttribute('aria-label', button.title);
  button.insertAdjacentHTML('afterbegin', `<svg class="tab-icon" viewBox="0 0 24 24" aria-hidden="true">${icon}</svg>`);
  button.append(label);
}
