// Las herramientas se usan dentro del panel (menú lateral + inicio de sesión únicos).
// Si alguien abre la página directa, se manda al panel. Con ?solo=1 se puede abrir sola.
(function () {
  try {
    if (window.self !== window.top || /[?&]solo=1/.test(location.search)) return;
    const s = document.currentScript;
    const id = s.dataset.app, base = s.dataset.base || '';
    const sub = location.hash.slice(1);
    location.replace(base + 'index.html#' + id + (sub ? '|' + sub : ''));
  } catch (e) { /* sin acceso al marco: se queda como está */ }
})();
