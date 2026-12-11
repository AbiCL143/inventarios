// Común para los módulos: íconos, tema claro/oscuro y sincronía con el panel.
(function () {
  const root = document.documentElement;
  const aplicar = (t) => { if (t) root.dataset.theme = t; };
  window.addEventListener('temachange', () => aplicar(root.dataset.theme));
  window.addEventListener('storage', (e) => { if (e.key === 'tema') aplicar(e.newValue); });
  const pintar = () => document.querySelectorAll('[data-ic]:not([data-ic-ok])').forEach(e => {
    e.insertAdjacentHTML('afterbegin', window.IC ? IC(e.dataset.ic) : ''); e.setAttribute('data-ic-ok', '');
  });
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', pintar); else pintar();
})();
