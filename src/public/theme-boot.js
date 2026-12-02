/* Blocking boot script: applies the saved theme and language before first paint. */
(function () {
  var theme = 'sauge', lang = 'fr';
  try {
    theme = localStorage.getItem('freenary.theme') || theme;
    lang = localStorage.getItem('freenary.lang') || (/^en/i.test(navigator.language) ? 'en' : lang);
  } catch (error) { /* storage unavailable */ }
  var root = document.documentElement;
  root.setAttribute('data-theme', theme);
  root.setAttribute('lang', lang === 'en' ? 'en' : 'fr');
  window.LOCALE = lang === 'en' ? 'en-GB' : 'fr-FR';
  window.cssVar = function (name) { return getComputedStyle(root).getPropertyValue(name).trim(); };
}());
