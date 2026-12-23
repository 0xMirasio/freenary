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
  // Interface size, chosen in the account menu; kept per device since it depends on the screen.
  var scales = { small: 0.85, medium: 1, large: 1.15 };
  window.hudSize = function () {
    var size;
    try { size = localStorage.getItem('freenary.hud'); } catch (error) { /* storage unavailable */ }
    return scales[size] ? size : 'medium';
  };
  window.applyHud = function (size) {
    try { if (size) localStorage.setItem('freenary.hud', size); } catch (error) { /* storage unavailable */ }
    // Phones have their own layout (mobile.css) at their natural scale.
    var phone = window.matchMedia && window.matchMedia('(pointer: coarse) and (max-width: 600px), (pointer: coarse) and (max-height: 500px)').matches;
    var scale = phone ? 1 : scales[size || window.hudSize()];
    root.style.setProperty('--hud', scale);
    root.style.zoom = scale;
  };
  window.applyHud();
  window.cssVar = function (name) { return getComputedStyle(root).getPropertyValue(name).trim(); };
}());
