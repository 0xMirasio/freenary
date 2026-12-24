/* Sun for the pre-market, moon for the post-market. */
const SUN = '<path d="M7 17a5 5 0 0 1 10 0zM12 6v3M4.500 10.500l2 2M19.500 10.500l-2 2M2 17h2.500M19.500 17H22" />';
const MOON = '<path d="M19 14.500A8 8 0 0 1 9.500 5a7.500 7.500 0 1 0 9.500 9.500z" />';
export const sessionIcon = phase => `<svg class="session-icon session-${phase === 'pre' ? 'pre' : 'post'}" viewBox="0 0 24 24" aria-label="${phase === 'pre' ? 'Prémarché' : 'Postmarché'}" role="img">${phase === 'pre' ? SUN : MOON}</svg>`;
