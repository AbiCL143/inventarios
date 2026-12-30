// =====================================================================
// app.js — Cíclicos de Inventario (plan mensual, nuevo cíclico, captura
// desde celular, impresión/Excel). Todo corre en el navegador.
// =====================================================================
import { Store, DIARIOS, vencido } from './store.js';
import {
  DEFAULT_AJUSTES, makeLocationRules, filtrarInventario, lotesParaSeleccion, construirCatalogo,
  clasificarABC, planificar, festivosMx, evaluar, kpis, setBaseDif, diasHabiles, isoDate, escapeHtml as h, num, fmt, pct, uid,
  today, monthKey, fechaCorta, fechaLarga, nombreMes, normText, grupoRack,
} from './core.js';

// Marca segura: si icons.js es viejo, no truena.
const marca = (h) => (window.MARCA ? window.MARCA(h) : '<b style="font-size:15px">Inventarios</b>');
const $ = (s, el = document) => el.querySelector(s);
const $$ = (s, el = document) => [...el.querySelectorAll(s)];
const isMobile = () => matchMedia('(max-width:760px)').matches;

const S = {
  aj: structuredClone(DEFAULT_AJUSTES), rules: null,
  inv: null, ex: null, mach: null, catalogo: [],
  mes: monthKey(), dia: null,
  nuevo: { tipo: 'producto', skus: [], porSku: true, merma: false, ciego: null, contador: '', fecha: today(), titulo: '', pos: { rack: '', posDesde: '', posHasta: '', nivelDesde: '', nivelHasta: '', texto: '' } },
  cap: { filtro: '', soloPend: false },
  mute: false,
};

// ------------------------------------------------------------------ utilidades UI
function toast(msg, ms = 2600) {
  $$('.toast').forEach(x => x.remove());   // uno a la vez, para no encimarlos
  const t = document.createElement('div'); t.className = 'toast'; t.textContent = msg;
  document.body.appendChild(t); setTimeout(() => t.remove(), ms);
}
function dialog(title, bodyHtml, buttons) {
  const d = $('#dlg');
  d.innerHTML = `<div class="dh">${h(title)}</div><div class="db">${bodyHtml}</div><div class="df">${buttons.map((b, i) => `<button class="btn ${b.cls || ''}" data-i="${i}">${h(b.label)}</button>`).join('')}</div>`;
  return new Promise(res => {
    $$('.df button', d).forEach(btn => btn.onclick = async () => {
      const b = buttons[+btn.dataset.i];
      if (b.onClick) { const r = await b.onClick(d); if (r === false) return; }
      d.close(); res(b.value);
    });
    d.onclose = () => res(undefined);
    d.showModal();
  });
}
const confirmar = (title, html, okLabel = 'Sí, continuar', cls = 'pri') => dialog(title, html, [{ label: 'Cancelar', value: false }, { label: okLabel, value: true, cls }]);
async function mutePut(col, docs) { S.mute = true; try { await Store.putMany(col, Array.isArray(docs) ? docs : [docs]); } finally { S.mute = false; } }
const numOrNull = (v) => { if (v === '' || v === null || v === undefined) return null; const n = parseFloat(String(v).replace(',', '.')); return Number.isFinite(n) ? n : null; };
// El conteo ya tiene cíclico solo si ese cíclico existe (pudo borrarse o no haber llegado a este equipo).
const conCic = (c) => !!(c && c.ciclicoId && Store.get('ciclicos', c.ciclicoId));
const statusCls = (e) => e === 'Sin existencias' ? 'st-No' : 'st-' + (e || 'Pendiente').split(' ')[0];

// ------------------------------------------------------------------ arranque
async function boot() {
  await Store.init();
  loadAjustes();
  const [inv, ex, mach, mov, kar] = await Promise.all([Store.getFile('inventario'), Store.getFile('existencias'), Store.getFile('machote'), Store.getFile('movimientos'), Store.getFile('kardex')]);
  S.inv = inv; S.ex = ex; S.mach = mach; S.mov = mov; S.kar = kar;
  const quitados = apartarVencidos();
  aplicarCampoExistencia();
  recomputeCatalogo();
  if (quitados) setTimeout(() => toast('Terminó el día: se quitaron los Excel anteriores. Carga los de hoy en Archivos y ajustes.', 6000), 800);
  [3000, 15000, 60000].forEach(ms => setTimeout(limpiarVencidos, ms));
  setInterval(cambioDeDia, 60000);
  document.addEventListener('visibilitychange', () => { if (!document.hidden) cambioDeDia(); });
  setTimeout(() => anotarSinEx().catch(console.error), 4000);
  [6000, 30000, 120000].forEach(ms => setTimeout(() => regresarMovidos().catch(console.error), ms));
  setTimeout(() => repararCapturasOk().catch(console.error), 2500);
  if (mermaFuera()) setTimeout(() => refrescarMermaCiclicos().then(n => { if (n) renderSeguro(); }).catch(console.error), 1500);
  Store.onStatus(renderSync);
  $('#syncPill').onclick = syncDialog;
  $('#themeBtn').onclick = cambiarTema; pintarTema(); pintarUsuario();
  window.addEventListener('temachange', pintarTema);
  window.addEventListener('message', (e) => { if (e.origin === location.origin && e.data?.tipo === 'abrirSync') syncDialog(); });
  window.addEventListener('storage', (e) => { if (e.key === 'tema' && e.newValue) { document.documentElement.dataset.theme = e.newValue; pintarTema(); } });
  let pending = null;
  Store.on(async ({ col, ids, remote }) => {
    if (col === 'ajustes') { loadAjustes(); aplicarCampoExistencia(); recomputeCatalogo(); }
    if (col === 'archivos' && remote && ids.includes('dia-' + today())) {
      const t = leerCambios(), n = JSON.stringify(t);
      if (cambiosHoy().length && n !== S._camVisto && faltaHoy()) toast(`Alerta: se volvieron a subir archivos y cambiaron ${cambiosHoy().length} producto(s) de hoy. Revisa los avisos del Plan.`, 9000);
      S._camVisto = n;
    }
    if (col === 'archivos' && remote && ids.some(i => i.startsWith('dia-'))) { clearTimeout(pending); pending = setTimeout(renderSeguro, 120); }
    if (col === 'archivos') return;   // partes de archivos: se avisan como 'files' cuando están completos
    if (col === 'files' && remote) {
      // llegó un archivo cargado en otro equipo o por otra cuenta
      const k = { inventario: 'inv', existencias: 'ex', machote: 'mach', movimientos: 'mov', formato: 'fmt', kardex: 'kar' };
      for (const key of ids) if (k[key]) { const o = await Store.getFile(key); S[k[key]] = vencido(key, o) ? null : o; }
      aplicarCampoExistencia(); recomputeCatalogo();
      if (ids.includes('movimientos')) autoMov();
      clearTimeout(pending); pending = setTimeout(renderSeguro, 120);
      toast('Se actualizaron los archivos cargados desde otro equipo.');
      return;
    }
    if (S.mute) return;
    if (col === 'capturas' && route().name === 'cap-det') { patchCapturas(ids); return; }
    clearTimeout(pending); pending = setTimeout(renderSeguro, 120);
  });
  // Lo que llega mientras escribes (comentario, cantidad, búsqueda) se pinta al salir del campo.
  document.addEventListener('focusout', () => setTimeout(soltarRender, 0));
  window.addEventListener('hashchange', render);
  const autoMov = async () => { if (S.mov?.rows && S.mov.dia === today() && !S._aplicandoMov) { S._aplicandoMov = true; try { await aplicarMovimientos(today()); } finally { S._aplicandoMov = false; } } };
  autoMov();
  Store.on(({ col }) => { if (col === 'conteos') { clearTimeout(S._tMov); S._tMov = setTimeout(autoMov, 400); } });
  if (!location.hash) location.hash = isMobile() ? '#captura' : '#plan';
  else render();
}

// No se vuelve a pintar la pantalla mientras la persona escribe o tiene abierta la edición de una
// tarima en la captura: se espera a que salga del campo.
function ocupado() {
  const a = document.activeElement;
  if (a && a.matches && a.matches('textarea, select, input:not([type=file]):not([type=checkbox]):not([type=radio]):not([type=button])') && !a.closest('dialog')) return true;
  return route().name === 'cap-det' && !!document.querySelector('#capRows .cap-com:not([hidden])');
}
function renderSeguro() { if (ocupado()) { S._renderPend = true; return; } S._renderPend = false; render(); }
function soltarRender() { if (S._renderPend && !ocupado()) { S._renderPend = false; render(); } }

function loadAjustes() {
  const a = Store.get('ajustes', 'main');
  const d = structuredClone(DEFAULT_AJUSTES);
  if (a) {
    Object.assign(d, a);
    d.merma = { ...DEFAULT_AJUSTES.merma, ...(a.merma || {}) };
    d.abc = { A: { ...DEFAULT_AJUSTES.abc.A, ...(a.abc?.A || {}) }, B: { ...DEFAULT_AJUSTES.abc.B, ...(a.abc?.B || {}) }, C: { ...DEFAULT_AJUSTES.abc.C, ...(a.abc?.C || {}) } };
  }
  S.aj = d; S.rules = makeLocationRules(d); setBaseDif(d.difBase);
  if (S.nuevo.ciego === null) S.nuevo.ciego = false;
  if (S.nuevo._mermaCampo !== d.campoExistencia) { S.nuevo.merma = (d.campoExistencia || 'almacen') !== 'ok'; S.nuevo._mermaCampo = d.campoExistencia; }
  const slot = $('#logoSlot');
  slot.innerHTML = d.logo ? `<img class="logo" src="${d.logo}" alt="Logo">` : `<a class="brandmark" href="#plan" title="Inventarios">${marca(38)}</a>`;
}

// Lotes compuestos: el WMS arma su lote con los últimos 5 dígitos del lote de existencias y le agrega
// el sufijo (p. ej. existencias 7125207 → WMS 02072625207L9). Otros ya traen el sufijo en los dos.
// Si un lote de existencias no está igual en el WMS para ese SKU, se busca el lote del WMS con la
// misma clave (sin sufijo letra+número, últimos 5 dígitos) y se usa ese nombre para comparar.
const claveLote = (l) => {
  const t = String(l || '').trim().toUpperCase().replace(/[A-Z]\d{1,2}$/, '');
  const d = t.replace(/\D/g, '');
  return d.length >= 5 ? d.slice(-5) : t;
};
function unirLotes() {
  const src = S.ex?.lotes;
  if (!src) { S.exL = null; S.exLUnidos = 0; return; }
  const w = new Map();
  if (S.inv?.rows) for (const r of S.inv.rows) {
    if (!r.sku || !r.lote) continue;
    let o = w.get(r.sku); if (!o) w.set(r.sku, o = new Set());
    o.add(String(r.lote).trim().toUpperCase());
  }
  const out = {}; let n = 0;
  for (const l in src) for (const m of src[l]) {
    let k = l;
    const ws = m.sku ? w.get(m.sku) : null;
    if (ws && !ws.has(String(l).trim().toUpperCase())) {
      const c = claveLote(l), cands = [...ws].filter(x => claveLote(x) === c);
      if (cands.length === 1) { k = cands[0]; n++; }
    }
    (out[k] = out[k] || []).push(m);
  }
  S.exL = out; S.exLUnidos = n;
}

// Construye los índices de lotes con la existencia elegida (almacén u OK).
function aplicarCampoExistencia() {
  unirLotes();
  if (!S.ex || !S.exL) return;
  const campo = S.aj.campoExistencia || 'almacen';
  const idx = {}, idxM = {};
  for (const l in S.exL) for (const m of S.exL[l]) {
    (idx[l] = idx[l] || []).push({ sku: m.sku, producto: m.producto, existencia: campo === 'ok' ? m.ok : m.almacen });
    (idxM[l] = idxM[l] || []).push({ sku: m.sku, producto: m.producto, existencia: m.rech || 0 });
  }
  S.ex.loteIndex = idx; S.ex.loteIndexMerma = idxM;
}

// Existencia automática por SKU: WMS (inventario sin merma ni restos) y almacén/OK (archivo de existencias).
function autoMap() {
  if (S._ae && S._aeInv === S.inv && S._aeEx === S.ex && S._aeExL === S.exL && S._aeCampo === S.aj.campoExistencia) return S._ae;
  const m = new Map();
  const g = (k) => { let o = m.get(k); if (!o) m.set(k, o = { wms: 0, alm: 0 }); return o; };
  if (S.inv?.rows && S.rules) for (const r of S.inv.rows) {
    if (!r.sku || S.rules.isRestos(r.ubicacion) || (!cuentaMerma() && S.rules.isMerma(r.ubicacion))) continue;
    g(r.sku).wms += num(r.cantidad);
  }
  const campo = S.aj.campoExistencia || 'almacen';
  if (S.exL) for (const l in S.exL) for (const x of S.exL[l]) if (x.sku) g(x.sku).alm += num(campo === 'ok' ? x.ok : x.almacen);
  S._ae = m; S._aeInv = S.inv; S._aeEx = S.ex; S._aeExL = S.exL; S._aeCampo = S.aj.campoExistencia;
  return m;
}
// ---- Los Excel de WMS, existencias y Kardex solo sirven el día en que se cargan ----
// Antes de quitarlos queda guardada la foto del día (WMS, almacén y sin existencias por producto), para
// que el plan y las descargas de ese día sigan saliendo completos.
const CLAVE_S = { inventario: 'inv', existencias: 'ex', kardex: 'kar' };
const diaDeArchivo = (o) => isoDate(new Date(o.fecha || 0));
function armarFoto() {
  const o = {};
  const m = autoMap();
  for (const sku of new Set([...m.keys(), ...Store.all('conteos').map(c => c.sku)])) { const x = m.get(sku) || { wms: 0, alm: 0 }; o[sku] = [S.inv ? x.wms : null, S.ex ? x.alm : null, sinExistencia(sku)]; }
  return JSON.stringify({ w: !!S.inv, a: !!S.ex, o });
}
const guardarFoto = (cambios) => (S.inv || S.ex) ? Store.put('archivos', { id: 'dia-' + today(), foto: armarFoto(), cambios: cambios ?? Store.get('archivos', 'dia-' + today())?.cambios ?? '' }) : null;
// ---- Alerta: se volvió a subir un archivo y cambiaron productos del plan de hoy sin terminar ----
const deHoy = () => Store.all('conteos').filter(c => c.fecha === today());
const faltaHoy = () => deHoy().some(c => vacio(c.fisico) && !c.noRealizable && !sinExDe(c));
// Cómo están los productos de hoy antes de cargar: [WMS, almacén, clase por rotación].
function valoresHoy() {
  const f = fotoDe(today()), cl = new Map(S.kar?.rot ? S.catalogo.map(c => [c.sku, c.clase]) : []), o = {};
  deHoy().forEach(c => { const a = S.inv || S.ex || !f ? autoDe(c.sku) : { wms: f.w ? f.o[c.sku]?.[0] ?? 0 : null, alm: f.a ? f.o[c.sku]?.[1] ?? 0 : null }; o[c.sku] = [a.wms, a.alm, cl.get(c.sku) ?? null]; });
  return o;
}
const leerCambios = () => { try { return JSON.parse(Store.get('archivos', 'dia-' + today())?.cambios || '{}'); } catch { return {}; } };
// Junta los cambios del día: se compara contra el primer valor; si vuelve a quedar igual, sale de la lista.
function juntarCambios(antes) {
  const ahora = valoresHoy(), todo = leerCambios(), nuevos = [];
  for (const sku in ahora) {
    const a = antes[sku], b = ahora[sku]; if (!a) continue;
    const dif = [0, 1, 2].filter(i => a[i] !== null && b[i] !== null && a[i] !== b[i]);
    if (!dif.length) continue;
    nuevos.push(sku);
    const p = todo[sku] || [null, null, null];
    dif.forEach(i => { const ini = p[i] ? p[i][0] : a[i]; p[i] = ini === b[i] ? null : [ini, b[i]]; });
    if (p.some(Boolean)) todo[sku] = p; else delete todo[sku];
  }
  return { todo, nuevos };
}
const cambiosHoy = () => { const t = leerCambios(); return deHoy().filter(c => t[c.sku]).map(c => ({ c, p: t[c.sku] })).sort((a, b) => vacio(a.c.fisico) - vacio(b.c.fisico)); };
async function verCambios(archivo = '') {
  const l = cambiosHoy(); if (!l.length) return;
  const cont = l.filter(x => !vacio(x.c.fisico)).length, cic = l.filter(x => vacio(x.c.fisico) && conCic(x.c)).length;
  const v = (p, f = (x) => fmt(x, 2)) => p ? `${f(p[0])} → <b>${f(p[1])}</b>` : '<span class="muted">igual</span>';
  const kar = l.some(x => x.p[2]);
  await dialog('Cambiaron productos del plan de hoy', `<div class="msg warn" style="white-space:normal">${archivo ? `Con <b>${h(archivo)}</b> cambiaron datos` : 'Al volver a subir archivos cambiaron datos'} de <b>${l.length} producto(s)</b> de hoy y el plan del día no está terminado.</div>
    ${cont ? `<p><b>${cont} ya contado(s)</b>: se conserva el conteo con las existencias que tenía. Revisa si hay que volver a contarlos.</p>` : ''}
    ${cic ? `<p><b>${cic} con cíclico ya creado</b>: en Captura siguen las tarimas de antes.</p>` : ''}
    <div class="tbl-wrap"><table class="t" id="tblCambios"><thead><tr><th>Producto</th><th>WMS</th><th>${h(nomCampo())}</th>${kar ? '<th>Clase</th>' : ''}</tr></thead><tbody>
    ${l.map(({ c, p }) => `<tr><td style="white-space:normal">${h(c.producto)}<div class="hint" style="margin:0">${h(c.sku)} · ${!vacio(c.fisico) ? `<b>Contado: ${fmt(c.fisico, 2)}</b>` : conCic(c) ? 'Con cíclico' : 'Pendiente'}</div></td><td>${v(p[0])}</td><td>${v(p[1])}</td>${kar ? `<td>${v(p[2], h)}</td>` : ''}</tr>`).join('')}</tbody></table></div>`,
    [{ label: 'Entendido', cls: 'pri' }]);
}
const _fotos = new Map();
function fotoDe(fecha) {
  const d = Store.get('archivos', 'dia-' + fecha); if (!d?.foto) return null;
  let f = _fotos.get(fecha); if (!f || f.t !== d.foto) { f = { t: d.foto, v: JSON.parse(d.foto) }; _fotos.set(fecha, f); }
  return f.v;
}
// Existencias de un producto en el día del conteo: las de ese día si ya pasó, o las cargadas hoy.
function autoDia(sku, fecha) {
  const f = fecha < today() ? fotoDe(fecha) : null; if (!f) return autoDe(sku);
  const x = f.o[sku] || [0, 0]; return { wms: f.w ? x[0] : null, alm: f.a ? x[1] : null };
}
function sinExDia(sku, fecha) { const f = fecha < today() ? fotoDe(fecha) : null; return f ? (f.o[sku] ? f.o[sku][2] : 'nada') : null; }
// Deja de usar lo que se cargó otro día. Se borra de verdad en limpiarVencidos().
function apartarVencidos() {
  const v = DIARIOS.filter(k => vencido(k, S[CLAVE_S[k]])); if (!v.length) return 0;
  aplicarCampoExistencia();
  const base = S[CLAVE_S[v.find(k => k !== 'kardex')]], dia = base ? diaDeArchivo(base) : '';
  if (dia && !Store.get('archivos', 'dia-' + dia)) {
    const inv = S.inv, ex = S.ex;   // solo cuenta lo que se cargó ese mismo día
    if (inv && diaDeArchivo(inv) !== dia) S.inv = null;
    if (ex && diaDeArchivo(ex) !== dia) S.ex = null;
    aplicarCampoExistencia();
    S._fotoPend = { id: 'dia-' + dia, foto: armarFoto() };
    S.inv = inv; S.ex = ex;
  }
  v.forEach(k => { S[CLAVE_S[k]] = null; });
  aplicarCampoExistencia();
  return v.length;
}
async function limpiarVencidos() {
  if (S._limpiando) return; S._limpiando = true;
  try {
    const f = S._fotoPend;
    if (f) {
      const ya = Store.get('archivos', f.id) || (Store.cloudConfigured && (await Store.consultar('archivos', 'id', [f.id])).length);
      if (!ya) await Store.put('archivos', f);
      S._fotoPend = null; renderSeguro();
    }
    for (const k of DIARIOS) if (vencido(k, await Store.getFile(k))) await Store.quitarVencido(k);
  } catch (e) { console.warn('Se quitarán después', e.message); }   // sin internet o sin sesión: ya no se usan y se borran al conectarse
  finally { S._limpiando = false; }
}
function cambioDeDia() {
  if (apartarVencidos()) {
    recomputeCatalogo(); renderSeguro();
    toast('Terminó el día: se quitaron los Excel de Kardex, existencias y WMS. Carga los nuevos en Archivos y ajustes.', 7000);
  }
  limpiarVencidos();
}

// Qué Excel de existencias se está usando, para notar si no es el de hoy.
function notaEx() {
  if (!S.ex || !S.inv) return `<p class="hint" id="notaEx" style="margin:4px 0 0"><b>Falta cargar ${!S.ex && !S.inv ? 'las existencias y el WMS' : !S.ex ? 'las existencias' : 'el WMS'} de hoy.</b> <a href="#archivos">Cargar</a></p>`;
  const c = new Date(S.ex.fecha), hoyMismo = c.toDateString() === new Date().toDateString();
  const t = `Existencias: ${h(S.ex.nombre)}, cargado ${hoyMismo ? 'hoy' : 'el ' + c.toLocaleDateString('es-MX', { day: 'numeric', month: 'long' })} a las ${c.toLocaleTimeString('es-MX', { hour: '2-digit', minute: '2-digit' })}${S.ex.por ? ` por ${h(S.ex.por)}` : ''}${S.ex.hastaDia ? `, con movimientos hasta el ${fDMA(S.ex.hastaDia)}` : ''}.`;
  return `<p class="hint" id="notaEx" style="margin:4px 0 0">${hoyMismo ? t : `<b style="color:var(--red,#b42318)">No es de hoy.</b> ${t} <a href="#archivos">Cargar el de hoy</a>`}</p>`;
}
function autoDe(sku) {
  const o = autoMap().get(sku);
  return { wms: S.inv ? (o ? o.wms : 0) : null, alm: S.ex ? (o ? o.alm : 0) : null };
}
// Días festivos: los oficiales ya vienen puestos; en Ajustes se quitan los que sí trabajas o se agregan otros.
const festivosDe = (y) => { const no = new Set(S.aj.festivosNo || []); return [...festivosMx(y).map(f => f.fecha).filter(f => !no.has(f)), ...(S.aj.festivos || []).filter(f => f.startsWith(y + '-'))]; };
const habiles = (mes, desde = null) => diasHabiles(mes, { desde, sabados: S.aj.sabados, festivos: festivosDe(+mes.slice(0, 4)) });
const vacio = (x) => x === null || x === undefined || x === '';
// ¿Hay algo que contar de este SKU? Existencia buena = WMS fuera de merma y restos, o archivo de
// existencias descontando lo rechazado. Regresa '' si hay, 'merma' si solo queda merma o 'nada'.
function sinExistencia(sku) {
  if (!S.inv && !S.ex) return '';
  if (!S._se || S._seInv !== S.inv || S._seEx !== S.ex || S._seRules !== S.rules) {
    const m = new Map(), g = (k) => { let o = m.get(k); if (!o) m.set(k, o = { wms: 0, arch: 0, merma: 0 }); return o; };
    for (const r of S.inv?.rows || []) {
      if (!r.sku || S.rules.isRestos(r.ubicacion)) continue;
      g(r.sku)[S.rules.isMerma(r.ubicacion) ? 'merma' : 'wms'] += num(r.cantidad);
    }
    const lotes = S.ex?.lotes || {};
    for (const l in lotes) for (const x of lotes[l]) {
      if (!x.sku) continue;
      const o = g(x.sku); o.arch += Math.max(num(x.ok), num(x.almacen) - num(x.rech)); o.merma += num(x.rech);
    }
    S._se = m; S._seInv = S.inv; S._seEx = S.ex; S._seRules = S.rules;
  }
  const o = S._se.get(sku);
  if (!o) return 'nada';
  return o.wms > 0.0001 || o.arch > 0.0001 ? '' : o.merma > 0 ? 'merma' : 'nada';
}
const txtSinEx = (m) => m === 'merma' ? 'solo tiene merma' : 'sin existencias en archivo ni en WMS';
// De hoy en adelante se revisa con los archivos cargados; en días pasados vale lo que se anotó ese día.
function sinExDe(c) {
  if (!vacio(c.fisico) || c.noRealizable || conCic(c)) return '';
  const f = c.sinExist ? null : sinExDia(c.sku, c.fecha); if (f !== null) return f;
  if (!S.inv) return c.sinExist || '';
  return c.fecha >= today() ? sinExistencia(c.sku) : (c.sinExist || sinExistencia(c.sku));
}
// Deja anotado en el plan lo que hasta hoy no tuvo existencias, para que no cambie con archivos de otro día.
async function anotarSinEx() {
  if (!S.inv) return;
  const hoy = today();
  const l = Store.all('conteos').filter(c => c.fecha <= hoy && sinExDe(c) && c.sinExist !== sinExDe(c)).map(c => ({ ...c, sinExist: sinExDe(c) }));
  if (l.length) await Store.putMany('conteos', l);
}
const yaReemplazado = (c) => Store.all('conteos').find(x => x.fecha === c.fecha && x.reemplazaA === c.sku);
const listaSinEx = (l) => l.map(c => `${h(c.sku)} ${h(c.producto)} (${txtSinEx(c.m)})`).join('<br>');
function conAuto(c) {
  // Lo ya contado conserva sus datos; lo automático solo llena lo pendiente.
  const a = vacio(c.fisico) ? autoDia(c.sku, c.fecha) : { wms: null, alm: null };
  return { ...c, wms: vacio(c.wms) ? a.wms : c.wms, alm: vacio(c.alm) ? a.alm : c.alm, _autoW: vacio(c.wms) && a.wms !== null, _autoA: vacio(c.alm) && a.alm !== null, sinExist: sinExDe(c) };
}
// Si el conteo se hace después de su fecha programada, se anota en observaciones.
function notaRealizado(c, fechaReal) {
  const f = fechaReal || today();
  if (!c.fecha || f <= c.fecha) return c.obs || '';
  const nota = `Realizado el día ${f.slice(8, 10)}/${f.slice(5, 7)}/${f.slice(0, 4)}`;
  const obs = (c.obs || '').replace(/\s*\|?\s*Realizado el día \d{2}\/\d{2}\/\d{4}/g, '').trim();
  return obs ? `${obs} | ${nota}` : nota;
}
const nomCampo = () => (S.aj.campoExistencia === 'ok' ? 'Exist. OK' : 'Exist. almacén');
// Con "Existencia en almacén" la merma sí se cuenta; con "Existencia OK" no.
const cuentaMerma = () => (S.aj.campoExistencia || 'almacen') !== 'ok';
// Con existencia en almacén se puede pedir que las tarimas de merma no salgan para contar:
// no se capturan, pero suman al total con la cantidad del sistema.
const mermaFuera = () => cuentaMerma() && !!S.aj.excluirMermaCaptura;
const slimRow = (r, i) => ({ i, id_qr: r.id_qr || '', sku: r.sku || '', descripcion: r.descripcion || '', cantidad: r.cantidad === '' ? null : num(r.cantidad), lote: r.lote || '', ubicacion: r.ubicacion || '' });
const mermaDe = (cic, sku) => (cic.mermaRows || []).filter(r => !sku || r.sku === sku);
// Merma de los SKU: WMS (posiciones de merma) vs existencias (columna Rechazado).
function resumenMerma(skus) {
  const set = new Set(skus || []);
  if (!set.size || (!S.inv && !S.ex)) return null;
  let wms = null, ex = null;
  if (S.inv?.rows && S.rules) { wms = 0; for (const r of S.inv.rows) if (set.has(r.sku) && S.rules.isMerma(r.ubicacion)) wms += num(r.cantidad); }
  if (S.exL) { ex = 0; for (const l in S.exL) for (const m of S.exL[l]) if (set.has(m.sku)) ex += num(m.rech); }
  return { wms, ex };
}

function recomputeCatalogo() {
  // Lo que solo tiene merma no entra al plan: no hay nada que contar.
  const items = construirCatalogo({ loteIndex: S.ex?.loteIndex, inventario: S.inv?.rows }).filter(c => !sinExistencia(c.sku));
  // Con el Kardex cargado la clase sale de la rotación (tarimas que salieron); sin él, de la existencia.
  const rot = S.kar?.rot;
  if (rot) items.forEach(c => { c.rot = rot[claveSku(c.sku)]?.tar || 0; });
  S.catalogo = clasificarABC(items, S.aj.abc, rot ? (c) => c.rot : undefined);
}

function route() {
  const [r, id] = location.hash.replace('#', '').split('/');
  if (r === 'captura' && id) return { name: 'cap-det', id };
  return { name: r || 'plan' };
}

function render() {
  const r = route();
  $$('#tabs a').forEach(a => a.classList.toggle('on', a.dataset.r === (r.name === 'cap-det' ? 'captura' : r.name)));
  const v = $('#view');
  const fn = { plan: viewPlan, nuevo: viewNuevo, captura: viewCapturaLista, descargas: viewDescargas, 'cap-det': viewCapturaDetalle, archivos: viewArchivos }[r.name] || viewPlan;
  const y = window.scrollY;
  if (r.name !== 'archivos') S._fileMsg = '';
  fn(v, r);
  if (r.name === S._lastRoute) window.scrollTo(0, y);
  S._lastRoute = r.name;
}

// ------------------------------------------------------------------ sincronización
// ---- nombre arriba y tema claro/oscuro ----
function pintarUsuario() {
  const st = Store.status();
  const nombre = st.user?.name || S.aj.nombre || '';
  const el = $('#userName');
  if (el) { el.innerHTML = nombre ? IC('user') + '<span>' + h(nombre) + '</span>' : ''; el.hidden = !nombre; }
  try { localStorage.setItem('usuarioNombre', nombre); } catch (e) {}
}
function pintarTema() {
  const t = document.documentElement.dataset.theme === 'oscuro' ? 'oscuro' : 'claro';
  const b = $('#themeBtn'); if (b) { b.innerHTML = IC(t === 'oscuro' ? 'sun' : 'moon'); b.title = t === 'oscuro' ? 'Cambiar a tema claro' : 'Cambiar a tema oscuro'; }
}
function cambiarTema() {
  const t = document.documentElement.dataset.theme === 'oscuro' ? 'claro' : 'oscuro';
  document.documentElement.dataset.theme = t;
  try { localStorage.setItem('tema', t); } catch (e) {}
  pintarTema();
}

function renderSync(st) {
  pintarUsuario();
  const pill = $('#syncPill'), txt = $('#syncTxt');
  pill.className = 'pill';
  if (st.mode === 'local') { txt.textContent = 'Solo local'; pill.classList.add('warn'); }
  else if (st.mode === 'conectando') { txt.textContent = 'Conectando…'; }
  else if (st.mode === 'sin-sesion') { txt.textContent = 'Inicia sesión para sincronizar'; pill.classList.add('warn'); }
  else if (st.mode === 'error') { txt.textContent = 'Error de sincronización'; pill.classList.add('err'); }
  else {
    if (!st.online) { txt.textContent = `Sin internet · ${st.pending} por subir`; pill.classList.add('warn'); }
    else if (st.pending) { txt.textContent = `Subiendo ${st.pending}…`; pill.classList.add('warn'); }
    else { txt.textContent = 'Sincronizado'; pill.classList.add('ok'); }
  }
  // avisa al panel para mostrar el estado en su barra superior
  try { if (window.parent !== window) window.parent.postMessage({ tipo: 'sync', texto: txt.textContent, estado: ['ok', 'warn', 'err'].find(c => pill.classList.contains(c)) || '' }, location.origin); } catch (e) {}
}
function syncDialog() {
  const st = Store.status();
  let body = '';
  if (!Store.cloudConfigured) {
    body = `<p>Ahora todo se guarda <b>solo en este navegador</b>. Para que el celular y la PC compartan los cíclicos, configura Firebase (gratis) siguiendo <b>LEEME-firebase.md</b> y pega tu configuración en <code>js/firebase-config.js</code>.</p>`;
    return dialog('Guardado', body, [{ label: 'Entendido', cls: 'pri' }]);
  }
  if (st.user) {
    body = `<p>Sesión: <b>${h(st.user.name || '')}</b> (${h(st.user.email || '')})</p><p>${st.pending ? st.pending + ' cambio(s) pendientes de subir.' : 'Todo está sincronizado.'}</p>${st.error ? `<div class="msg err">${h(st.error)}</div>` : ''}`;
    return dialog('Sincronización', body, [{ label: 'Cerrar sesión', cls: 'danger', onClick: () => Store.signOut() }, { label: 'Cerrar', cls: 'pri' }]);
  }
  body = `<p>Inicia sesión con tu cuenta de Google para guardar en la nube y ver lo mismo en tu celular y tu PC. Solo las cuentas autorizadas pueden ver estos datos.</p>${st.error ? `<div class="msg err">${h(st.error)}</div>` : ''}`;
  return dialog('Sincronización', body, [{ label: 'Ahora no' }, { label: 'Iniciar sesión con Google', cls: 'pri', onClick: async () => { try { await Store.signIn(); } catch (e) { toast('No se pudo iniciar sesión: ' + e.message, 5000); return false; } } }]);
}

// =====================================================================
// PLAN DEL MES
// =====================================================================
const planDe = (mes) => Store.get('planes', mes);
const conteosDe = (mes) => Store.all('conteos').filter(c => c.mes === mes)
  .sort((a, b) => a.fecha.localeCompare(b.fecha) || a.clase.localeCompare(b.clase) || String(a.sku).localeCompare(String(b.sku)));

function nuevosVsPlan(plan, conteos) {
  if (!plan || !S.catalogo.length) return { nuevos: [], sinExist: [] };
  const enPlan = new Set([...(plan.catalogo || []).map(c => claveSku(c.sku)), ...conteos.map(c => claveSku(c.sku))]);
  const ignorados = new Set((plan.ignorados || []).map(claveSku));
  const actuales = new Set(S.catalogo.map(c => claveSku(c.sku)));
  return {
    nuevos: S.catalogo.filter(c => !enPlan.has(claveSku(c.sku)) && !ignorados.has(claveSku(c.sku))),
    sinExist: [...enPlan].filter(s => !actuales.has(s)),
  };
}

function viewPlan(v) {
  const mes = S.mes;
  const plan = planDe(mes);
  const conteos = conteosDe(mes);
  let html = `<div class="page-head">
      <div class="grow"><h2>Plan del mes</h2><p>Conteos cíclicos programados por clase ABC, con avance diario y exactitud.</p></div>
      ${plan ? `<div class="ph-actions only-pc">
        <button class="btn" id="btnImpPlan2">${IC('upload')} Subir plan</button>
        <button class="btn" id="btnExport">${IC('download')} Exportar</button>
        <button class="btn" id="btnRegen" title="Marcar o reemplazar lo que no tiene existencias">${IC('refresh')} Re-generar</button></div>` : ''}
    </div>
    ${plan ? '' : `<div class="row" style="margin-bottom:12px"><label class="field">Mes del plan<input type="month" id="mesSel" value="${mes}"></label></div>`}`;

  if (!plan) {
    v.innerHTML = html + planVacio(mes);
    bindPlanVacio(v, mes);
    $('#mesSel').onchange = (e) => { S.mes = e.target.value; S.dia = null; render(); };
    return;
  }

  const { nuevos } = nuevosVsPlan(plan, conteos);
  const seMes = conteos.map(c => ({ ...c, m: sinExDe(c) })).filter(c => c.m);
  html += '<!--avisos-->';

  // ---- KPIs ----
  const k = kpis(conteos.map(conAuto), S.aj.abc);
  const barra = (n, meta) => `<div class="kbar"><i style="width:${Math.max(0, Math.min(100, (n || 0) * 100))}%"></i>${meta ? `<b style="left:${meta * 100}%"></b>` : ''}</div>`;
  html += `<div class="kcards">
    <div class="kcard"><span class="kic">${IC('box')}</span><div class="kb"><div class="k">Programados</div><div class="v">${k.prog}</div><div class="s">${(plan.catalogo || []).length} SKU en el plan</div></div></div>
    <div class="kcard ok"><span class="kic">${IC('done')}</span><div class="kb"><div class="k">Cumplimiento</div><div class="v">${pct(k.cumpl)}</div><div class="s">${k.ejec} contados${k.sinEx ? ` · ${k.sinEx} sin existencias` : ''} · meta ≥ 98%</div>${barra(k.cumpl, .98)}</div></div>
    <div class="kcard nt"><span class="kic">${IC('target')}</span><div class="kb"><div class="k">Exactitud (ERI pieza)</div><div class="v">${pct(k.eriPza)}</div><div class="s">ERI registro ${pct(k.eriReg)} · meta ≥ 99.5%</div>${barra(k.eriPza, .995)}</div></div>
    <div class="kcard bad"><span class="kic">${IC('alertc')}</span><div class="kb"><div class="k">Pendientes</div><div class="v">${k.vencidos + k.fuera}</div><div class="s">${k.vencidos} vencidos · ${k.fuera} fuera de tolerancia</div></div></div>
  </div>`;

  // ---- calendario del mes ----
  const byDay = new Map();
  conteos.forEach(c => { if (!byDay.has(c.fecha)) byDay.set(c.fecha, []); byDay.get(c.fecha).push(c); });
  const fechas = [...byDay.keys()].sort();
  if (!S.dia || !byDay.has(S.dia)) S.dia = fechas.find(f => f >= today()) || fechas[fechas.length - 1];
  const hecho = (c) => !vacio(c.fisico) || c.noRealizable || !!sinExDe(c);
  const estadoDia = (f) => { const l = byDay.get(f) || [], d = l.filter(hecho).length;
    if (l.length && d === l.length) return 'done'; if (f === today()) return 'hoy'; if (f < today()) return 'late'; return 'pend'; };
  const DOWL = ['Dom', 'Lun', 'Mar', 'Mié', 'Jue', 'Vie', 'Sáb'];
  const iDia = fechas.indexOf(S.dia);
  html += `<div class="card cal">
    <div class="cal-head">
      <label class="mes-pick">${IC('calendar')}<b>${nombreMes(mes).replace(/^./, x => x.toUpperCase())}</b>${IC('down')}<input type="month" id="mesSel" value="${mes}" aria-label="Mes del plan"></label>
      <div class="grow"></div>
      <div class="cal-legend only-pc"><span><i class="d-done"></i>Completado</span><span><i class="d-hoy"></i>Hoy</span><span><i class="d-late"></i>Vencido</span><span><i class="d-pend"></i>Pendiente</span></div>
      <button class="btn ghost icon" id="diaPrev" title="Día anterior" ${iDia <= 0 ? 'disabled' : ''}>${IC('left')}</button>
      <button class="btn" id="diaHoy" ${byDay.has(today()) ? '' : 'disabled'}>Hoy</button>
      <button class="btn ghost icon" id="diaNext" title="Día siguiente" ${iDia >= fechas.length - 1 ? 'disabled' : ''}>${IC('right')}</button>
    </div>
    <div class="days" id="days">${fechas.map(f => {
      const l = byDay.get(f), d = l.filter(hecho).length, dt = new Date(f + 'T12:00:00');
      return `<button class="day ${f === S.dia ? 'on' : ''} ${f === today() ? 'hoy' : ''}" data-f="${f}" title="${d} de ${l.length} contados"><span class="dw">${DOWL[dt.getDay()]}</span><span class="dn">${String(dt.getDate()).padStart(2, '0')}</span><span class="dd d-${estadoDia(f)}"></span><span class="dc">${d}/${l.length}</span></button>`;
    }).join('')}</div>
  </div>`;

  // ---- buscador por producto / SKU (todos los días) ----
  html += `<div class="card plan-bus"><div class="srch">${IC('search')}<input type="search" id="planBus" placeholder="Buscar producto o SKU en todo el plan" value="${h(S.planBus || '')}"></div><div id="busRes"></div></div>`;

  // ---- conteo del día ----
  const lista = byDay.get(S.dia) || [];
  const causas = S.aj.causas, resp = S.aj.responsables;
  const hechosDia = lista.filter(hecho).length;
  const est = estadoDia(S.dia);
  const chip = est === 'done' ? `<span class="dchip ok">${IC('done')} Completado</span>`
    : hechosDia ? `<span class="dchip run">${IC('loader')} En proceso · ${hechosDia}/${lista.length}</span>`
    : est === 'late' ? `<span class="dchip bad">${IC('alertc')} Vencido</span>` : `<span class="dchip">${IC('clock')} Pendiente</span>`;
  const clases = [...new Set(lista.map(c => c.clase))].sort();
  const estatusDia = [...new Set(lista.map(c => evaluar(conAuto(c), S.aj.abc).estatus))].sort();
  const dl = S.dia ? new Date(S.dia + 'T12:00:00').toLocaleDateString('es-MX', { weekday: 'long', day: 'numeric', month: 'long' }) : '';
  html += `<div class="card dia">
    <div class="dia-head">
      <div class="grow"><h2>Conteo del día ${chip}${(() => { const n = lista.filter(sinExDe).length; return n ? ` <button class="dchip se" id="chipSE">${n} sin existencias</button>` : ''; })()}</h2><p>${h(dl.replace(/^./, x => x.toUpperCase()))} · ${lista.length} producto(s) programado(s)</p>${notaEx()}</div>
      <div class="dia-actions">
        <button class="btn pri" id="btnCicDia">${IC('plus')} Crear cíclicos</button>
        <button class="btn" id="btnCiegoDia">${IC('printer')} Conteo ciego</button>
        <button class="btn" id="btnAddDia">${IC('list')} Agregar productos</button>
      </div>
    </div>
    <div class="dia-tools">
      <div class="srch grow">${IC('search')}<input type="search" id="diaQ" placeholder="Buscar SKU o producto…" value="${h(S.diaQ || '')}"></div>
      <select id="diaClase" aria-label="Clase"><option value="">Todas las clases</option>${clases.map(x => `<option ${S.diaClase === x ? 'selected' : ''} value="${h(x)}">Clase ${h(x)}</option>`).join('')}</select>
      <select id="diaSt" aria-label="Estatus"><option value="">Todos los estatus</option>${estatusDia.map(x => `<option ${S.diaSt === x ? 'selected' : ''}>${h(x)}</option>`).join('')}</select>
    </div>
    <div class="tbl-wrap"><table class="t plan"><thead><tr><th>Código</th><th>Producto</th><th>Clase</th><th>Exist. WMS</th><th>${nomCampo()}</th><th>Físico</th><th title="${S.aj.difBase === 'wms' ? 'Físico − Exist. WMS' : 'Físico − ' + h(nomCampo())}">Dif.</th><th>% Exact.</th><th>Estatus</th><th class="only-pc">Causa raíz</th><th class="only-pc">Responsable</th><th class="only-pc">Observaciones</th><th class="only-pc">Coincidencia por lote</th><th>Cíclico</th></tr></thead><tbody>
    ${lista.map(c => planRowHtml(c, causas, resp)).join('')}
    </tbody></table><div class="empty-f" id="diaVacio" hidden>${IC('search')} Ningún producto coincide con los filtros.</div></div>
    <div class="dia-foot">
      <span class="hint">${IC('info')} Exist. WMS y ${nomCampo()} se llenan solos con los archivos cargados; el físico, al terminar la captura (o con el lápiz).</span>
      <div class="grow"></div>
      <div class="pager" id="pager"></div>
      <select id="diaN" aria-label="Filas por página">${[10, 25, 50, 0].map(n => `<option value="${n}" ${(S.diaN ?? 25) === n ? 'selected' : ''}>Mostrar: ${n || 'Todos'}</option>`).join('')}</select>
    </div>
  </div>`;

  // ---- avisos: todos juntos y cerrados; se abren al tocarlos ----
  const nCam = S.dia === today() ? cambiosHoy().length : 0;
  const nMov = lista.filter(c => c.noRealizable).length, nExtra = plan.importado ? extrasDelDia(lista).length : 0;
  const nReg = plan.importado ? lista.filter(c => c.origen === 'regenerado' && vacio(c.fisico)).length : 0;
  html = html.replace('<!--avisos-->', () => panelAvisos([
    !S.catalogo.length && { t: 'Carga el archivo de existencias para detectar productos nuevos.', b: `<a class="btn xs" href="#archivos">Archivos</a>` },
    nuevos.length && { t: `<b>${nuevos.length} producto(s) con existencia</b> no están en el plan.<div class="hint">${nuevos.slice(0, 6).map(c => h(c.producto)).join(' · ')}${nuevos.length > 6 ? '…' : ''}</div>`, b: `<button class="btn xs" id="btnAddNuevos">Agregar al plan</button><button class="btn xs ghost" id="btnIgnNuevos">Ignorar</button>` },
    nCam > 0 && { t: `<b>${nCam} producto(s) de hoy</b> cambiaron al volver a subir archivos.`, b: `<button class="btn xs" id="btnCambios">Ver cambios</button>` },
    avisoRepetidos(),
    nExtra && { t: `<b>${nExtra} producto(s) de este día</b> no venían en tu Excel (etiqueta “nuevo”).`, b: `<button class="btn xs" id="btnQuitExtra">Quitar los de este día</button>` },
    nReg && { t: `${nReg} conteo(s) de este día los repartió la app, no tu Excel. Para volver a tu Excel, súbelo otra vez.` },
    nMov && { t: `${nMov} producto(s) de este día están en movimiento y no se pueden contar.`, b: `<button class="btn xs" id="btnQuitMov">Quitar marcas</button>` },
  ]) + (seMes.length ? `<p class="nota-plan">${IC('info')} Nota del plan: <b>${seMes.length}</b> conteo(s) sin existencias en ${nombreMes(mes)}. <button class="lnk" id="notaSE">Ver por día</button></p>` : ''));
  v.innerHTML = html;
  bindAvisos();
  $('#notaSE') && ($('#notaSE').onclick = () => verSinEx(mes));
  $('#chipSE') && ($('#chipSE').onclick = () => verSinEx(mes, S.dia));
  $('#mesSel').onchange = (e) => { S.mes = e.target.value; S.dia = null; render(); };
  const irDia = (f) => { if (!f) return; S.dia = f; S.diaPag = 0; render(); };
  $$('#days .day').forEach(d => d.onclick = () => irDia(d.dataset.f));
  $('#diaPrev').onclick = () => irDia(fechas[iDia - 1]);
  $('#diaNext').onclick = () => irDia(fechas[iDia + 1]);
  $('#diaHoy').onclick = () => irDia(today());
  requestAnimationFrame(() => $('#days .day.on')?.scrollIntoView({ block: 'nearest', inline: 'center' }));
  let tq = null;
  $('#diaQ').oninput = (e) => { clearTimeout(tq); tq = setTimeout(() => { S.diaQ = e.target.value; S.diaPag = 0; filtrarDia(); }, 150); };
  $('#diaClase').onchange = (e) => { S.diaClase = e.target.value; S.diaPag = 0; filtrarDia(); };
  $('#diaSt').onchange = (e) => { S.diaSt = e.target.value; S.diaPag = 0; filtrarDia(); };
  $('#diaN').onchange = (e) => { S.diaN = Number(e.target.value); S.diaPag = 0; filtrarDia(); };
  filtrarDia();
  let tb = null;
  $('#planBus').oninput = (e) => { clearTimeout(tb); tb = setTimeout(() => { S.planBus = e.target.value; pintarBusqueda(); }, 200); };
  pintarBusqueda();
  $('#btnAddNuevos') && ($('#btnAddNuevos').onclick = () => agregarNuevos(mes, nuevos));
  $('#btnIgnNuevos') && ($('#btnIgnNuevos').onclick = async () => { await Store.put('planes', { ...plan, ignorados: [...(plan.ignorados || []), ...nuevos.map(c => c.sku)] }); toast('Se ignorarán en este mes.'); });
  $('#btnExport') && ($('#btnExport').onclick = () => exportarPlanXlsx(mes));
  $('#btnImpPlan2') && ($('#btnImpPlan2').onclick = () => importarPlan(mes));
  $('#btnRegen') && ($('#btnRegen').onclick = () => regenerarPendientes(mes));
  $('#btnCicDia').onclick = () => crearCiclicosDelDia(lista);
  $('#btnCiegoDia').onclick = () => imprimirConteoCiegoDia(lista);
  $('#btnAddDia').onclick = () => agregarAlDia(mes, S.dia);
  bindRepetidos();
  $('#btnQuitExtra') && ($('#btnQuitExtra').onclick = () => quitarExtras(lista));
  $('#btnQuitMov') && ($('#btnQuitMov').onclick = () => quitarMovimientos(lista));
  bindPlanTable(v);
}

// Filtros y páginas de la tabla del día (sin volver a dibujar: solo oculta filas).
function filtrarDia() {
  const rows = $$('table.plan tbody tr[data-id]'); if (!rows.length && !$('#pager')) return;
  const q = normText(S.diaQ || ''), cl = S.diaClase || '', st = S.diaSt || '';
  const ok = rows.filter(tr => (!q || tr.dataset.q.includes(q)) && (!cl || tr.dataset.clase === cl) && (!st || tr.dataset.st === st));
  const n = S.diaN ?? 25, pags = n ? Math.max(1, Math.ceil(ok.length / n)) : 1;
  S.diaPag = Math.min(S.diaPag || 0, pags - 1);
  const vis = new Set(n ? ok.slice(S.diaPag * n, S.diaPag * n + n) : ok);
  rows.forEach(tr => { tr.hidden = !vis.has(tr); });
  const vacioEl = $('#diaVacio'); if (vacioEl) vacioEl.hidden = ok.length > 0 || !rows.length;
  const pg = $('#pager'); if (!pg) return;
  if (pags <= 1) { pg.innerHTML = ok.length ? `<span class="hint">${ok.length} de ${rows.length}</span>` : ''; return; }
  const nums = []; for (let i = 0; i < pags; i++) if (i < 2 || i >= pags - 2 || Math.abs(i - S.diaPag) <= 1) nums.push(i);
  let prev = -1, out = `<button class="pg" data-p="${S.diaPag - 1}" ${S.diaPag === 0 ? 'disabled' : ''} aria-label="Anterior">${IC('left')}</button>`;
  nums.forEach(i => { if (i - prev > 1) out += '<span class="pg-gap">…</span>'; out += `<button class="pg ${i === S.diaPag ? 'on' : ''}" data-p="${i}">${i + 1}</button>`; prev = i; });
  out += `<button class="pg" data-p="${S.diaPag + 1}" ${S.diaPag >= pags - 1 ? 'disabled' : ''} aria-label="Siguiente">${IC('right')}</button>`;
  pg.innerHTML = out;
  $$('.pg[data-p]', pg).forEach(b => b.onclick = () => { S.diaPag = Number(b.dataset.p); filtrarDia(); });
}

// Muestra, para cada SKU que coincide, todos sus conteos (todos los meses).
function pintarBusqueda() {
  const box = $('#busRes'); if (!box) return;
  const q = normText(S.planBus || '');
  if (q.length < 2) { box.innerHTML = ''; return; }
  const all = Store.all('conteos').filter(c => normText(c.sku).includes(q) || normText(c.producto).includes(q));
  if (!all.length) { box.innerHTML = '<p class="hint" style="margin:8px 0 0">Sin resultados.</p>'; return; }
  const porSku = new Map();
  all.forEach(c => { if (!porSku.has(c.sku)) porSku.set(c.sku, []); porSku.get(c.sku).push(c); });
  const skus = [...porSku.keys()].sort();
  box.innerHTML = (skus.length > 15 ? `<p class="hint" style="margin:8px 0 0">${skus.length} productos coinciden; se muestran 15. Escribe más para afinar.</p>` : '') + skus.slice(0, 15).map(sku => {
    const l = porSku.get(sku).sort((a, b) => a.fecha.localeCompare(b.fecha));
    const hechos = l.filter(c => !vacio(c.fisico)).length;
    return `<div class="bus-sku"><div class="row" style="align-items:baseline;gap:8px"><b>${h(sku)}</b><span class="grow">${h(l[0].producto || '')}</span><span class="badge b-${l[0].clase}">${l[0].clase}</span><span class="hint" style="margin:0">${l.length} conteo(s) · ${hechos} hecho(s)</span></div>
      <div class="tbl-wrap"><table class="t"><thead><tr><th>Fecha</th><th>Exist. WMS</th><th>Físico</th><th>Dif.</th><th>% Exact.</th><th>Estatus</th><th>Cíclico</th></tr></thead><tbody>
      ${l.map(c0 => { const c = conAuto(c0), e = evaluar(c, S.aj.abc), cic = c.ciclicoId ? Store.get('ciclicos', c.ciclicoId) : null;
        return `<tr><td><a href="#plan" data-go="${h(c.mes)}|${h(c.fecha)}">${fechaLarga(c.fecha)}</a></td><td class="num">${vacio(c.wms) ? '—' : fmt(c.wms, 2)}</td><td class="num">${vacio(c.fisico) ? '<span class="muted">pendiente</span>' : fmt(c.fisico, 2)}</td><td class="num">${e.dif === null ? '' : fmt(e.dif, 2)}</td><td class="num">${e.exact === null ? '' : pct(e.exact)}</td><td><span class="badge ${statusCls(e.estatus)}">${e.estatus}</span></td><td>${cic ? `<a href="#captura/${cic.id}">${cic.estado === 'terminado' ? 'ver' : 'abrir'}</a>` : '—'}</td></tr>`; }).join('')}
      </tbody></table></div></div>`;
  }).join('');
  $$('[data-go]', box).forEach(a => a.onclick = (ev) => { ev.preventDefault(); const [m, f] = a.dataset.go.split('|'); S.mes = m; S.dia = f; render(); setTimeout(() => $('#days .day.on')?.scrollIntoView({ block: 'nearest', inline: 'center' }), 50); });
}

function planRowHtml(c0, causas, resp) {
  const c = conAuto(c0);
  const e = evaluar(c, S.aj.abc);
  const cic = c.ciclicoId ? Store.get('ciclicos', c.ciclicoId) : null;
  const opt = (arr0, sel) => { const arr = sel && !arr0.includes(sel) ? [...arr0, sel] : arr0; return `<option value=""></option>` + arr.map(x => `<option ${x === sel ? 'selected' : ''}>${h(x)}</option>`).join(''); };
  const auto = (v, a, t) => vacio(v) ? '<span class="muted">—</span>' : `${h(fmt(v, 2))}${a ? `<span class="auto" title="${t}">auto</span>` : ''}`;
  const tieneFis = !vacio(c.fisico);
  return `<tr data-id="${h(c.id)}" data-clase="${h(c.clase)}" data-st="${h(e.estatus)}" data-q="${h(normText(c.sku + ' ' + (c.producto || '')))}">
    <td>${h(c.sku)}${c.origen === 'nuevo' ? ' <span class="badge b-nuevo">nuevo</span>' : ''}</td><td>${h(c.producto)}</td>
    <td><span class="badge b-${c.clase}">${c.clase}</span></td>
    <td class="num">${auto(c.wms, c._autoW, cuentaMerma() ? 'Del inventario WMS cargado (incluye merma, sin restos)' : 'Del inventario WMS cargado (sin merma ni restos)')}</td>
    <td class="num">${auto(c.alm, c._autoA, 'Del archivo de existencias cargado')}</td>
    <td class="num fis-cell" data-c="fis">${tieneFis ? `<b>${h(fmt(c.fisico, 2))}</b>` : '<span class="muted" title="Se llena al terminar la captura">pendiente</span>'} <button class="btn ghost xs" data-a="editFis" title="Escribir a mano" aria-label="Editar físico">${IC('pencil')}</button></td>
    <td class="num" data-c="dif">${e.dif === null ? '' : fmt(e.dif, 2)}</td>
    <td class="num" data-c="exact">${e.exact === null ? '' : pct(e.exact)}</td>
    <td data-c="st"><span class="badge ${statusCls(e.estatus)}" ${c.noRealizable ? `title="${h(c.noRealizable)}"` : c.sinExist ? `title="${h(txtSinEx(c.sinExist))}"` : ''}>${e.estatus}</span>${c.reemplazaA ? ` <span class="badge b-nuevo" title="En lugar de ${h(c.reemplazaA)}">reemplazo</span>` : ''}${c.adelantado ? ` <span class="badge b-nuevo" title="Era del ${h(c.adelantado)}">adelantado</span>` : ''}${c.origen === 'agregado' ? ' <span class="badge b-nuevo">agregado</span>' : ''}</td>
    <td class="only-pc"><select data-f="causa">${opt(causas, c.causa)}</select></td>
    <td class="only-pc"><select data-f="responsable">${opt(resp, c.responsable)}</select></td>
    <td class="only-pc"><input type="text" data-f="obs" value="${h(c.obs || '')}" style="width:180px"></td>
    <td class="only-pc lote-cell">${celdaLotes(c)}</td>
    <td>${cic ? `<a href="#captura/${cic.id}">${cic.estado === 'terminado' ? 'ver' : 'abrir'}</a>` : c.sinExist ? '<span class="muted">sin cíclico</span>' : '—'}</td></tr>`;
}

function bindPlanTable(v) {
  const bindInp = (inp) => inp.onchange = async () => {
    const tr = inp.closest('tr'); const c = Store.get('conteos', tr.dataset.id); if (!c) return;
    const f = inp.dataset.f;
    const val = (f === 'wms' || f === 'fisico') ? numOrNull(inp.value) : inp.value;
    let nc = { ...c, [f]: val };
    if (f === 'fisico') {
      if (val !== null) {
        delete nc.noRealizable;
        const a = autoDia(c.sku, c.fecha);
        if (vacio(nc.wms) && a.wms !== null) nc.wms = a.wms;   // foto del WMS al momento del conteo
        if (vacio(nc.alm) && a.alm !== null) nc.alm = a.alm;
        if (!nc.fechaReal) nc.fechaReal = today();
        nc.obs = notaRealizado(nc, nc.fechaReal);
      }
    }
    await mutePut('conteos', nc);
    if (f === 'fisico') { tr.outerHTML = planRowHtml(nc, S.aj.causas, S.aj.responsables); const ntr = $(`tr[data-id="${CSS.escape(nc.id)}"]`, v); if (ntr) bindRow(ntr); return; }
    const e = evaluar(conAuto(nc), S.aj.abc);
    $('[data-c=dif]', tr).textContent = e.dif === null ? '' : fmt(e.dif, 2);
    $('[data-c=exact]', tr).textContent = e.exact === null ? '' : pct(e.exact);
    $('[data-c=st]', tr).innerHTML = `<span class="badge ${statusCls(e.estatus)}">${e.estatus}</span>`;
  };
  const bindRow = (tr) => {
    $$('[data-f]', tr).forEach(bindInp);
    const rl = $('[data-a=revLotes]', tr);
    if (rl) rl.onclick = () => { const c = Store.get('conteos', tr.dataset.id); if (c) verLotes(c); };
    const b = $('[data-a=editFis]', tr);
    if (b) b.onclick = () => {
      const c = Store.get('conteos', tr.dataset.id); if (!c) return;
      const td = $('[data-c=fis]', tr);
      td.innerHTML = `<input class="n" type="number" inputmode="decimal" data-f="fisico" value="${c.fisico ?? ''}">`;
      const inp = $('input', td); bindInp(inp); inp.focus(); inp.select();
      inp.onkeydown = (ev) => { if (ev.key === 'Enter') inp.blur(); if (ev.key === 'Escape') render(); };
    };
  };
  $$('tr[data-id]', v).forEach(bindRow);
}

// ---- Cargas y descargas del día: los SKU en movimiento no se pueden contar ----
function subirMovimientos(fecha, lista) {
  const inp = document.createElement('input');
  inp.type = 'file'; inp.accept = '.xlsx,.xlsm,.xls';
  inp.onchange = async () => {
    const f = inp.files[0]; if (!f) return;
    let res;
    try { const X = await import('./excel.js'); res = await X.readMovimientosWorkbook(await X.readFileAsArrayBuffer(f)); }
    catch (e) { console.error(e); return toast('No pude leer el archivo: ' + e.message, 6000); }
    const mov = mapaMov(res.rows);
    const pend = lista.filter(c => vacio(c.fisico) && !conCic(c));
    const marcar = pend.filter(c => mov.has(c));
    const conCic = [];
    const ok = await confirmar('Cargas y descargas', `<p>Archivo <b>${h(f.name)}</b>: ${mov.size} SKU en movimiento.</p>
      <p><b>${marcar.length}</b> producto(s) del ${fechaLarga(fecha)} se marcarán como <b>No realizable (en movimiento)</b>.</p>
      ${marcar.length ? `<div class="hint" style="margin:0">${marcar.map(c => `${h(c.sku)} ${h(c.producto)}`).join('<br>')}</div>` : ''}
      ${conCic.length ? `<p class="hint">${conCic.length} más están en movimiento pero ya tienen cíclico creado; esos no se marcan.</p>` : ''}`, 'Marcar');
    if (!ok || !marcar.length) return;
    await marcarMov(marcar, mov, f.name);
    toast(`${marcar.length} producto(s) marcados como en movimiento.`, 3500);
  };
  inp.click();
}
// Todo lo que viene en el archivo está en movimiento (cargas y descargas), sin importar color ni cantidad.
const claveSku = (v) => String(v || '').replace(/[\s\u00a0]+/g, '').toUpperCase();
const claveProd = (v) => normText(String(v || '').replace(/[\s\u00a0]+/g, ' '));
function mapaMov(rows) {
  const porSku = new Map(), porProd = new Map();
  rows.forEach(r => {
    const k = claveSku(r.sku); if (!k) return;
    const o = porSku.get(k) || { cant: 0, dest: new Set(), prods: new Set() };
    o.cant += r.cantidad || 0; if (r.destino) o.dest.add(r.destino); if (r.producto) o.prods.add(claveProd(r.producto));
    porSku.set(k, o);
    if (r.producto) porProd.set(claveProd(r.producto), o);
  });
  // Busca un conteo por SKU; si el SKU no coincide, por nombre de producto.
  return { size: porSku.size, get: (c) => porSku.get(claveSku(c.sku)) || porProd.get(claveProd(c.producto)) || null, has(c) { return !!this.get(c); } };
}
// Marca los conteos de una fecha (pendientes de físico) que estén en el archivo.
async function aplicarMovimientos(fecha, nombre) {
  if (!S.mov?.rows) return { marcados: 0, total: 0 };
  const mov = mapaMov(S.mov.rows);
  const lista = Store.all('conteos').filter(c => c.fecha === fecha);
  const marcar = lista.filter(c => vacio(c.fisico) && !c.noRealizable && !c.movQuitado && mov.has(c));
  await marcarMov(marcar, mov, nombre || S.mov.nombre);
  return { marcados: marcar.length, total: Store.all('conteos').filter(c => c.fecha === fecha && c.noRealizable).length, dia: lista.length };
}
async function marcarMov(marcar, mov, nombre) {
  if (!marcar.length) return;
  await Store.putMany('conteos', marcar.map(c => {
    const m = mov.get(c);
    const txt = `En movimiento: ${fmt(m.cant, 2)}${m.dest.size ? ' · ' + [...m.dest].slice(0, 3).join(', ') : ''}`;
    return { ...c, noRealizable: txt, movArchivo: nombre, obs: c.obs ? c.obs : 'No se puede realizar: en movimiento (cargas y descargas)' };
  }));
}
async function quitarMovimientos(lista) {
  const l = lista.filter(c => c.noRealizable);
  if (!l.length) return;
  if (!await confirmar('Quitar marcas', `<p>Se quita la marca de movimiento a ${l.length} producto(s) para que se puedan contar.</p>`, 'Quitar')) return;
  await Store.putMany('conteos', l.map(c => { const { noRealizable, movArchivo, ...r } = c; r.movQuitado = true; if (r.obs === 'No se puede realizar: en movimiento (cargas y descargas)') r.obs = ''; return r; }));
}

// ---- Agregar productos al día (adelantar uno de otro día o uno extra) ----
// Lo que se agrega al día queda en el plan y, si ya se está capturando ese día, también en Captura.
async function agregarAlDia(mes, fecha) {
  if (!fecha) return;
  const plan = planDe(mes) || { catalogo: [], dias: habiles(mes), _no: true };
  const opts = new Map();
  (plan.catalogo || []).forEach(c => opts.set(c.sku, c));
  S.catalogo.forEach(c => { if (!opts.has(c.sku)) opts.set(c.sku, c); });
  const sel = []; let agregados = [];
  const body = `<p class="hint" style="margin:0">Busca el producto. Si tiene un conteo pendiente otro día del mes, se adelanta a este día; si no, se agrega como conteo extra.</p>
    <div class="row" style="gap:6px;flex-wrap:nowrap"><input type="search" id="adBus" list="dlAd" class="grow" placeholder="SKU o producto" style="min-width:0"><button class="btn" id="adAdd" type="button">Agregar</button></div>
    <datalist id="dlAd">${[...opts.values()].map(c => `<option value="${h(c.sku)}">${h(c.producto)}</option>`).join('')}</datalist>
    <div id="adList" class="ad-list"><span class="hint">Aún no agregas productos.</span></div>`;
  const pinta = (d) => {
    $('#adList', d).innerHTML = sel.length ? sel.map((x, i) => `<div class="ad-it"><div class="grow"><b>${h(x.sku)}</b> · ${h(x.producto)}<div class="hint" style="margin:0">${x.mover ? `Se adelanta el conteo del ${fechaLarga(x.mover.fecha)}` : 'Conteo extra (no estaba pendiente en otro día)'}</div></div><button class="btn ghost xs" data-q="${i}" aria-label="Quitar">${IC('x')}</button></div>`).join('') : '<span class="hint">Aún no agregas productos.</span>';
    $$('[data-q]', d).forEach(b => b.onclick = () => { sel.splice(+b.dataset.q, 1); pinta(d); });
  };
  const p = dialog(`Agregar al ${fechaLarga(fecha)}`, body, [{ label: 'Cancelar' }, {
    label: 'Guardar', cls: 'pri', onClick: async () => {
      if (!sel.length) { toast('Agrega al menos un producto.'); return false; }
      const todos = plan.dias || [];
      const posDe = (f) => { const i = todos.indexOf(f) + 1; return { dia: i || null, sem: i ? Math.ceil(i / 5) : null }; };
      const k = maxK(mes), out = [];
      for (const x of sel) {
        if (x.mover) out.push({ ...x.mover, fecha, ...posDe(fecha), adelantado: x.mover.fecha });
        else {
          k[x.sku] = (k[x.sku] || 0) + 1;
          out.push({ id: `${mes}_${x.sku}_${k[x.sku]}`, mes, fecha, ...posDe(fecha), sku: x.sku, producto: x.producto, clase: x.clase || 'C', base: x.base ?? null, wms: null, fisico: null, causa: '', responsable: '', obs: '', origen: 'agregado', ciclicoId: null });
        }
      }
      const yaEsta = new Set(conteosDe(mes).filter(c => c.fecha === fecha).map(c => c.sku));
      for (let i = out.length - 1; i >= 0; i--) if (yaEsta.has(out[i].sku)) out.splice(i, 1);
      await Store.putMany('conteos', out);
      if (!plan._no && sel.some(x => !(plan.catalogo || []).some(c => c.sku === x.sku))) {
        await Store.put('planes', { ...plan, catalogo: [...plan.catalogo, ...sel.filter(x => !plan.catalogo.some(c => c.sku === x.sku)).map(x => slimCat(opts.get(x.sku)))] });
      }
      agregados = out.map(c => c.id);
      const n = conteosDe(mes).filter(c => c.fecha === fecha).length;
      toast(`${out.length} producto(s) agregados al día.${n > maxDia() ? ` Con estos son ${n}; el máximo de ${maxDia()} solo aplica al plan automático.` : ''}`, 4500);
    },
  }]);
  const d = $('#dlg');
  const add = () => {
    const q = $('#adBus', d).value.trim(); if (!q) return;
    let c = opts.get(q);
    if (!c) { const nq = normText(q); const m = [...opts.values()].filter(o => normText(o.sku).includes(nq) || normText(o.producto).includes(nq)); if (m.length === 1) c = m[0]; else return toast(m.length ? `${m.length} coincidencias: elige una de la lista.` : 'No encontré ese producto.'); }
    if (sel.some(x => x.sku === c.sku)) return toast('Ya está en la lista.');
    if (conteosDe(mes).some(x => x.sku === c.sku && x.fecha === fecha)) return toast('Ese producto ya está en este día.');
    const mover = conteosDe(mes).filter(x => x.sku === c.sku && x.fecha !== fecha && vacio(x.fisico) && !conCic(x) && !x.noRealizable && x.fecha > fecha).sort((a, b) => a.fecha.localeCompare(b.fecha))[0]
      || conteosDe(mes).filter(x => x.sku === c.sku && x.fecha !== fecha && vacio(x.fisico) && !conCic(x) && !x.noRealizable).sort((a, b) => b.fecha.localeCompare(a.fecha))[0] || null;
    sel.push({ sku: c.sku, producto: c.producto, clase: c.clase, base: c.base, mover });
    $('#adBus', d).value = ''; pinta(d); $('#adBus', d).focus();
  };
  $('#adAdd', d).onclick = add;
  $('#adBus', d).onkeydown = (e) => { if (e.key === 'Enter') { e.preventDefault(); add(); } };
  $('#adBus', d).onchange = () => { if (opts.has($('#adBus', d).value.trim())) add(); };
  await p;
  if (!agregados.length || !S.inv) return;
  if (fecha === today() || Store.all('ciclicos').some(c => c.fecha === fecha && c.origenPlan)) await crearCiclicosDelDia(agregados.map(id => Store.get('conteos', id)).filter(Boolean));
}

const fDMA = (f) => `${f.slice(8, 10)}/${f.slice(5, 7)}/${f.slice(0, 4)}`;
const VERSION_APP = 47;   // súbela junto con VERSION de sw.js
const maxDia = () => Math.max(1, Math.round(num(S.aj.maxDia)) || 12);
// Lo que ya está puesto en el mes: cuántos por día y en qué días está cada producto.
function yaPuesto(conteos) {
  const carga = new Map(), ocupados = new Map(), ya = {};
  conteos.forEach(c => { if (!sinExDe(c)) carga.set(c.fecha, (carga.get(c.fecha) || 0) + 1); ya[c.sku] = (ya[c.sku] || 0) + 1; if (!ocupados.has(c.sku)) ocupados.set(c.sku, new Set()); ocupados.get(c.sku).add(c.fecha); });
  return { carga, ocupados, ya };
}
// Reparte los productos en los días sin pasar del máximo diario: primero todos una vez y
// después las repeticiones, empezando por los de más rotación.
// Cuántos por día le tocan al mes: el trabajo total entre los días hábiles (o lo que trae normalmente
// el Excel). El máximo de Ajustes solo es el tope; no se llenan los días hasta ahí.
function ritmo(cat, mes) {
  const n = new Map();
  if (planDe(mes)?.importado) conteosDe(mes).forEach(c => { if (c.origen === 'importado') n.set(c.fecha, (n.get(c.fecha) || 0) + 1); });
  const v = [...n.values()].sort((a, b) => a - b);
  const x = v.length ? v[Math.floor(v.length / 2)] : Math.ceil(cat.reduce((s, c) => s + c.conteosMes, 0) / Math.max(1, habiles(mes).length));
  return Math.min(maxDia(), Math.max(1, x));
}
function repartir(cat, dias, conteos) {
  const { carga, ocupados, ya } = yaPuesto(conteos);
  // Si el mes ya va avanzado, las repeticiones se piden en proporción a los días que quedan: el
  // máximo diario es un tope, no una meta.
  const parte = dias.length ? Math.min(1, dias.length / Math.max(1, habiles(dias[0].slice(0, 7)).length)) : 0;
  const veces = (c) => { const y = ya[c.sku] || 0; return Math.max(y ? 0 : 1, Math.min(c.conteosMes - y, Math.round(c.conteosMes * parte))); };
  return planificar(cat.map(c => ({ sku: c.sku, ya: ya[c.sku] || 0, veces: veces(c) })), dias, { max: dias.length ? ritmo(cat, dias[0].slice(0, 7)) : maxDia(), carga, ocupados });
}
// ¿El Kardex cargado cubre el mes anterior al del plan?
function avisoKardex(mes) {
  if (!S.kar?.rot) return `<div class="msg warn" style="white-space:normal">Falta el <b>Kardex del mes pasado</b> para tomar en cuenta la rotación. Cárgalo en <a href="#archivos">Archivos y ajustes</a>. Sin él, la clase sale solo de la existencia.</div>`;
  const { desde, hasta } = S.kar; if (!desde) return '';
  const [y, m] = mes.split('-').map(Number), ant = monthKey(new Date(y, m - 2, 1));
  const n = Math.round((new Date(hasta) - new Date(desde)) / 864e5) + 1;
  const mal = hasta.slice(0, 7) < ant || desde.slice(0, 7) > ant ? `no es de ${nombreMes(ant)}` : n < 20 ? `solo trae ${n} día(s) de movimientos` : '';
  return `<div class="msg ${mal ? 'warn' : 'info'}" style="white-space:normal">Rotación tomada de <b>${h(S.kar.nombre)}</b>, del ${fDMA(desde)} al ${fDMA(hasta)}.${mal ? ` <b>Ojo: ${mal}.</b> Para una rotación completa, carga el Kardex de todo ${nombreMes(ant)}.` : ''}</div>`;
}
function planVacio(mes) {
  const cat = S.catalogo;
  const esActual = mes === monthKey();
  const [y, m] = mes.split('-').map(Number);
  const primero = `${mes}-01`;
  const min = esActual && today() > primero ? today() : primero;
  const desde = S.genDesde && S.genDesde.slice(0, 7) === mes ? S.genDesde : min;
  if (!cat.length) {
    return `<div class="card"><h2>Aún no hay plan para ${nombreMes(mes)}</h2>
      <p class="hint">Para generarlo necesito el catálogo de productos con existencia. Carga el archivo de <b>existencias base</b> (o el inventario WMS) en <a href="#archivos">Archivos y ajustes</a>.</p>
      <p class="hint">¿Ya tienes el plan hecho en Excel? Súbelo y se usa tal cual como plan del mes.</p>
      <button class="btn" id="btnImpPlan">${IC('upload')} Subir plan ya hecho (Excel)</button></div>`;
  }
  const dias = habiles(mes, desde);
  const cnt = { A: 0, B: 0, C: 0 }; cat.forEach(c => cnt[c.clase]++);
  const puestos = conteosDe(mes);
  const rep = repartir(cat, dias, puestos), total = rep.asign.length + puestos.length;
  const porDia = new Map(yaPuesto(puestos).carga); rep.asign.forEach(a => porDia.set(a.fecha, (porDia.get(a.fecha) || 0) + 1));
  const xDia = Math.max(0, ...dias.map(d => porDia.get(d) || 0));
  const conRot = !!S.kar?.rot, mueven = cat.filter(c => c.rot > 0);
  return `<div class="card"><h2>Generar plan de ${nombreMes(mes)}</h2>
    ${avisoKardex(mes)}
    <p class="hint">Clasificación ABC por ${conRot ? 'rotación (tarimas que salieron en el Kardex)' : 'existencia'}, solo de productos con existencia: A cuenta ${S.aj.abc.A.conteos} veces al mes, B ${S.aj.abc.B.conteos} y C ${S.aj.abc.C.conteos}. Los conteos se reparten parejo entre los días del mes, <b>sin llenarlos</b>; ${maxDia()} por día es solo el tope. Primero entra cada producto una vez y luego las repeticiones, empezando por los de más rotación.</p>
    <div class="tiles">
      <div class="tile"><div class="k">SKU</div><div class="v">${cat.length}</div><div class="s">A ${cnt.A} · B ${cnt.B} · C ${cnt.C}</div></div>
      <div class="tile"><div class="k">Conteos</div><div class="v">${total}</div><div class="s">en el mes</div></div>
      <div class="tile"><div class="k">Días hábiles</div><div class="v" id="nDias">${dias.length}</div><div class="s">${S.aj.sabados ? 'L a S' : 'L a V'}</div></div>
      <div class="tile"><div class="k">Por día</div><div class="v" id="xDia">${dias.length ? xDia : '—'}</div><div class="s">como máximo</div></div>
    </div>
    ${conRot ? `<p class="hint"><b>Más rotación:</b> ${mueven.slice(0, 5).map(c => `${h(c.producto)} (${fmt(c.rot, 1)} tarimas)`).join(' · ') || '—'}<br><b>Menos rotación:</b> ${cat.length - mueven.length} producto(s) con existencia y sin salidas; se cuentan una vez.</p>` : ''}
    ${rep.sinLugar.length ? `<div class="msg warn" style="white-space:normal"><b>${rep.sinLugar.length} producto(s) quedan fuera</b>, los de menos rotación: a ${ritmo(cat, mes)} por día no alcanzan ${dias.length} día(s). Puedes agregarlos después al día que quieras.</div>` : ''}
    <div class="row"><label class="field">Empieza el<input type="date" id="desde" value="${desde}" min="${primero}"></label>
    <button class="btn pri big" id="btnGen">Generar plan</button>
    <span class="hint" style="margin:0 4px">o</span>
    <button class="btn big" id="btnImpPlan">${IC('upload')} Subir plan ya hecho (Excel)</button></div></div>`;
}
function bindPlanVacio(v, mes) {
  const imp = $('#btnImpPlan'); if (imp) imp.onclick = () => importarPlan(mes);
  const b = $('#btnGen'); if (!b) return;
  $('#desde').onchange = (e) => { S.genDesde = e.target.value; render(); };
  b.onclick = () => generarPlan(mes, $('#desde').value);
}

// Sube un plan mensual ya hecho (Excel "Programa de Conteos") y lo usa como plan del mes.
function importarPlan(mesSel) {
  const inp = document.createElement('input');
  inp.type = 'file'; inp.accept = '.xlsx,.xlsm,.xls';
  inp.onchange = async () => {
    const f = inp.files[0]; if (!f) return;
    let res;
    try {
      const { readPlanWorkbook, readFileAsArrayBuffer } = await import('./excel.js');
      res = await readPlanWorkbook(await readFileAsArrayBuffer(f));
    } catch (e) { console.error(e); return toast('No pude leer el plan: ' + e.message, 6000); }
    // El código se escribe igual que en el WMS o en existencias (espacios o minúsculas no hacen otro producto).
    const canon = new Map();
    [...S.catalogo, ...(S.inv?.rows || [])].forEach(x => { if (x.sku && !canon.has(claveSku(x.sku))) canon.set(claveSku(x.sku), x.sku); });
    res.rows.forEach(r => { r.sku = canon.get(claveSku(r.sku)) || r.sku; });
    const porMes = {};
    res.rows.forEach(r => { if (r.fecha) porMes[r.fecha.slice(0, 7)] = (porMes[r.fecha.slice(0, 7)] || 0) + 1; });
    const mes = Object.keys(porMes).sort((a, b) => porMes[b] - porMes[a])[0] || mesSel || S.mes;
    // Fechas escritas como texto mes/día (12/01/2026): si al voltearlas caen en el mes del plan, se voltean.
    let volteadas = 0, porDiaN = 0;
    res.rows.forEach(r => {
      if (!r.fecha || r.fecha.slice(0, 7) === mes) return;
      const m = /^(\d{1,2})[\/\-.](\d{1,2})[\/\-.](\d{2,4})/.exec(r.fechaTxt || '');
      if (!m) return;
      const alt = `${m[3].length === 2 ? '20' + m[3] : m[3]}-${m[1].padStart(2, '0')}-${m[2].padStart(2, '0')}`;
      if (alt.slice(0, 7) === mes) { r.fecha = alt; volteadas++; }
    });
    // Renglones sin fecha (celda vacía o fórmula sin valor) o con fecha de un mes anterior (fechas
    // escritas a mano que se quedaron de otro mes): se acomodan por su número de Día.
    const habs = habiles(mes);
    const fechaDeDia = new Map(), votos = {};
    res.rows.forEach(r => { if (r.fecha && r.fecha.slice(0, 7) === mes && r.dia > 0) { const k = r.dia + '|' + r.fecha; votos[k] = (votos[k] || 0) + 1; } });
    Object.entries(votos).sort((a, b) => a[1] - b[1]).forEach(([k]) => { const [d, f] = k.split('|'); fechaDeDia.set(+d, f); });
    // Si el archivo trae completo otro mes, esos renglones no se encajan en este: solo entra lo del plan.
    const delMes = new Map();
    res.rows.forEach((r, i) => { if (r.fecha && r.fecha.slice(0, 7) === mes && r.dia > 0) { if (!delMes.has(r.dia)) delMes.set(r.dia, []); delMes.get(r.dia).push(i); } });
    const anteriores = res.rows.map((r, i) => ({ r, i })).filter(({ r }) => r.dia > 0 && r.fecha && r.fecha.slice(0, 7) < mes);
    const ajenas = anteriores.filter(({ r, i }) => delMes.has(r.dia) && !delMes.get(r.dia).some(j => Math.abs(j - i) <= 30));
    const otroMes = new Set((ajenas.length > anteriores.length / 2 ? anteriores : ajenas).map(x => x.r));
    res.rows.forEach(r => {
      if (r.fecha && r.fecha.slice(0, 7) >= mes) return;
      if (!(r.dia > 0) || otroMes.has(r)) return;
      const f = fechaDeDia.get(r.dia) || habs[r.dia - 1];
      if (f) { r.fecha = f; porDiaN++; }
    });
    if (otroMes.size) res.rows = res.rows.filter(r => !otroMes.has(r));
    const filasArchivo = res.rows.filter(r => r.fecha && r.fecha.slice(0, 7) === mes);
    // Plan que no empieza el primer día hábil del mes (por ejemplo "Fecha de inicio del ciclo" = lunes 7)
    // o que se pasa al mes siguiente: se puede acomodar por número de Día desde el primer día hábil.
    const conDia = res.rows.filter(r => r.dia > 0);
    const fechasArch = [...new Set(filasArchivo.map(r => r.fecha))].sort();
    const alSiguiente = res.rows.filter(r => r.fecha && r.fecha.slice(0, 7) > mes).length;
    const puedeDia = habs.length > 0 && conDia.length > 0 && conDia.length >= res.rows.length * 0.9;
    const difiere = puedeDia && (fechasArch[0] !== habs[0] || alSiguiente > 0);
    const filasPorDia = !puedeDia ? filasArchivo : res.rows.filter(r => r.dia > 0 ? r.dia <= habs.length : (r.fecha && r.fecha.slice(0, 7) === mes))
      .map(r => r.dia > 0 ? { ...r, fecha: habs[r.dia - 1] } : r);
    const sinDia = puedeDia ? conDia.filter(r => r.dia > habs.length).length : 0;   // no hay tantos días hábiles: no se amontonan en el último
    const diaFinal = conDia.reduce((m, r) => Math.max(m, r.dia), 0);
    const fCorta = (d) => d ? new Date(d + 'T00:00:00').toLocaleDateString('es-MX', { weekday: 'long', day: 'numeric', month: 'long' }) : '';
    let porDia = false;
    let filas = filasArchivo;
    const fuera = res.rows.length - filasArchivo.length;
    const skus = new Set(filasArchivo.map(r => r.sku));
    const hechos = filasArchivo.filter(r => r.fisico !== null).length;
    const previo = planDe(mes), previos = conteosDe(mes);
    // Cuántos productos trae el archivo cada día, para comprobarlo antes de cargar.
    const porFecha = new Map(); filasArchivo.forEach(r => { if (!porFecha.has(r.fecha)) porFecha.set(r.fecha, new Set()); porFecha.get(r.fecha).add(r.sku); });
    const cuantos = [...porFecha].sort((a, b) => a[0].localeCompare(b[0])).map(([d, x]) => [d, x.size]);
    const iguales = new Set(cuantos.map(x => x[1])).size === 1;
    const txtDias = !cuantos.length ? '' : iguales ? `<b>${cuantos[0][1]} por día</b> en ${cuantos.length} día(s).` : `Por día: ${cuantos.map(([d, n]) => `${+d.slice(8)}: <b>${n}</b>`).join(' · ')}.`;
    const fest = new Set(festivosDe(+mes.slice(0, 4)));
    const enFest = cuantos.filter(([d]) => fest.has(d));
    const ok = await dialog('Subir plan mensual', `<p>Archivo <b>${h(f.name)}</b>, hoja "${h(res.hoja)}".</p>
      <p><b>${filasArchivo.length}</b> conteos de <b>${skus.size}</b> SKU para <b>${nombreMes(mes)}</b>${hechos ? `, ${hechos} ya con conteo físico` : ''}.</p>
      <p>${txtDias} Se carga así, sin completar los días.</p>
      ${enFest.length ? `<p class="hint">${enFest.map(([d, n]) => `${n} conteo(s) caen el ${fCorta(d)}, que es festivo`).join('; ')}. Se quedan en su fecha.</p>` : ''}
      ${puedeDia ? `<div class="msg ${difiere ? 'warn' : 'info'}"><b>¿Desde qué día empieza el plan?</b>
        <label class="chk" style="margin-top:8px;align-items:flex-start"><input type="radio" name="impModo" value="param" checked> <span><b>Respetar parámetros</b>: usa las fechas del archivo. El Día 1 es el ${h(fCorta(fechasArch[0]))} (según la "Fecha de inicio del ciclo" de la hoja Parámetros)${alSiguiente ? `; ${alSiguiente} conteo(s) caen en el mes siguiente y no entran` : ''}. Entran ${filasArchivo.length} conteos.</span></label>
        <label class="chk" style="margin-top:6px;align-items:flex-start"><input type="radio" name="impModo" value="dia1"> <span><b>Iniciar desde el día 1</b>: el Día 1 del archivo va al ${h(fCorta(habs[0]))}, el Día 2 al siguiente día hábil, y así hasta el Día ${diaFinal} (${h(fCorta(habs[Math.min(diaFinal, habs.length) - 1]))}). Entran ${filasPorDia.length} conteos.${sinDia ? ` ${sinDia} no entran porque el mes solo tiene ${habs.length} días hábiles.` : ''}</span></label></div>` : ''}
      ${previo ? `<div class="msg info">Ya hay un plan de ${nombreMes(mes)} con ${previos.length} conteos. Se actualiza con el archivo: <b>cada día queda con los conteos del archivo</b> y solo se conservan los que agregaste a mano o como reemplazo. Lo de días pasados que ya tiene físico no se toca, y se conservan cíclicos, capturas y marcas de movimiento de los conteos que siguen en el plan.</div>` : ''}
      ${porDiaN ? `<div class="msg warn">${porDiaN} renglón(es) no tenían fecha de ${nombreMes(mes)} (celda vacía, fórmula sin valor o fecha de otro mes) y se acomodaron por su número de <b>Día</b>.</div>` : ''}
      ${otroMes.size ? `<p class="hint">${otroMes.size} renglón(es) son de otro mes y no entran.</p>` : ''}
      ${volteadas ? `<p class="hint">${volteadas} fecha(s) escritas como mes/día se leyeron como día/mes.</p>` : ''}
      ${fuera && !puedeDia ? `<p class="hint">Se ignoran ${fuera} renglones de otros meses.</p>` : ''}
      ${res.sinFecha?.length ? `<div class="msg warn">${res.sinFecha.length} renglón(es) con código pero sin fecha ni Día no se pudieron leer (por ejemplo fila ${res.sinFecha[0].fila}${res.sinFecha[0].valor ? `: "${h(res.sinFecha[0].valor)}"` : ''}).</div>` : ''}`,
      [{ label: 'Cancelar', value: false }, { label: 'Usar este plan', cls: 'pri', value: true, onClick: () => { const c = $('input[name=impModo]:checked'); porDia = !!(c && c.value === 'dia1'); } }]);
    if (!ok) return;
    if (porDia) filas = filasPorDia;
    // Un producto se cuenta una sola vez por día: los renglones repetidos del archivo se juntan.
    const unicas = new Map();
    filas.forEach(r => { const k = `${r.fecha}|${r.sku}`, a = unicas.get(k); if (!a || (a.fisico === null && r.fisico !== null)) unicas.set(k, r); });
    const repetidas = filas.length - unicas.size;
    filas = [...unicas.values()];
    const cat = new Map(S.catalogo.map(c => [c.sku, c]));
    const todos = [...new Set([...habiles(mes), ...filas.map(r => r.fecha)])].sort();
    const k = {};
    const conteos = filas.map(r => {
      k[r.sku] = (k[r.sku] || 0) + 1;
      const c0 = cat.get(r.sku);
      const idx = todos.indexOf(r.fecha) + 1;
      return {
        id: `${mes}_${r.sku}_${k[r.sku]}`, mes, fecha: r.fecha, dia: r.dia ?? idx, sem: r.sem ?? Math.ceil(idx / 5),
        sku: r.sku, producto: r.producto || c0?.producto || '', clase: r.clase || c0?.clase || 'C', base: r.base ?? c0?.base ?? null,
        wms: r.wms, fisico: r.fisico, fechaReal: r.fisico !== null ? r.fecha : null,
        causa: r.causa, responsable: r.responsable, obs: r.obs, origen: 'importado', ciclicoId: null,
      };
    });
    const catalogo = [...skus].map(sku => {
      const rs = conteos.filter(c => c.sku === sku), c0 = cat.get(sku);
      return { sku, producto: rs[0].producto, base: rs[0].base ?? c0?.base ?? 0, clase: rs[0].clase, rank: c0?.rank ?? null, part: c0?.part ?? null, acum: c0?.acum ?? null, conteosMes: rs.length };
    });
    // Mezcla con lo que ya hay en la app:
    // · días pasados con físico en la app: no se tocan (aunque el archivo traiga otra cosa)
    // · hoy y lo pendiente: se toma el archivo, sin borrar un físico capturado en la app
    // · se conservan cíclico ligado, marcas de movimiento y observaciones de la app
    const hoy = today();
    const tieneFis = (c) => !vacio(c.fisico);
    const llave = (c, n) => `${c.fecha}|${c.sku}|${n}`;
    const idxPrev = new Map(), nPrev = {};
    previos.forEach(c => { const k = `${c.fecha}|${c.sku}`; nPrev[k] = (nPrev[k] || 0) + 1; idxPrev.set(llave(c, nPrev[k]), c); });
    const nNew = {}, usados = new Set(), finales = [];
    let conservados = 0;
    for (const n0 of conteos) {
      const k = `${n0.fecha}|${n0.sku}`; nNew[k] = (nNew[k] || 0) + 1;
      const p0 = idxPrev.get(llave(n0, nNew[k]));
      if (!p0) { finales.push(n0); continue; }
      usados.add(p0.id);
      if (p0.fecha < hoy && tieneFis(p0)) { finales.push(p0); conservados++; continue; }
      const m = { ...n0, id: p0.id, ciclicoId: p0.ciclicoId || null };
      if (p0.noRealizable && !tieneFis(n0)) { m.noRealizable = p0.noRealizable; m.movArchivo = p0.movArchivo; }
      if (p0.movQuitado) m.movQuitado = true;
      if (!tieneFis(n0) && tieneFis(p0)) { m.fisico = p0.fisico; m.wms = p0.wms; m.alm = p0.alm; m.fechaReal = p0.fechaReal; }
      if (!m.obs && p0.obs) m.obs = p0.obs;
      if (!m.causa && p0.causa) m.causa = p0.causa;
      if (!m.responsable && p0.responsable) m.responsable = p0.responsable;
      if (p0.adelantado) m.adelantado = p0.adelantado;
      finales.push(m);
    }
    // Lo que estaba en la app y no viene en el archivo se quita; solo se quedan los que agregaste a mano.
    const quedan = previos.filter(c => !usados.has(c.id) && (['agregado', 'reemplazo'].includes(c.origen) || tieneFis(c)));
    const borrar = previos.filter(c => !usados.has(c.id) && !quedan.includes(c));
    // ids únicos para los nuevos
    const ocup = new Set([...finales.filter(c => usados.has(c.id)).map(c => c.id), ...quedan.map(c => c.id)]);
    finales.forEach(c => {
      if (!usados.has(c.id) && ocup.has(c.id)) { let n = 1; while (ocup.has(`${mes}_${c.sku}_${n}`)) n++; c.id = `${mes}_${c.sku}_${n}`; }
      ocup.add(c.id);
    });
    if (borrar.length) {
      await Store.delMany('conteos', borrar.map(c => c.id));
      // Sus cíclicos sin capturar también se quitan, para que no queden sueltos en Captura.
      const conCap = cidsConCaptura();
      const sueltos = borrar.map(c => c.ciclicoId && Store.get('ciclicos', c.ciclicoId)).filter(x => x && x.origenPlan && x.estado === 'abierto' && !conCap.has(x.id));
      const v = sueltos.length ? await soloSinCapturar(sueltos.map(x => x.id), []) : null;   // sin internet se dejan; luego salen en “Revisar”
      if (v && v.cics.size) await Store.delMany('ciclicos', [...v.cics]);
    }
    const skusFin = new Set([...finales, ...quedan].map(c => c.sku));
    const catFin = [...catalogo, ...(previo?.catalogo || []).filter(c => skusFin.has(c.sku) && !catalogo.some(x => x.sku === c.sku))];
    await Store.put('planes', { id: mes, mes, desde: todos[0], dias: todos, creado: previo?.creado || Date.now(), actualizado: Date.now(), catalogo: catFin, ignorados: previo?.ignorados || [], importado: f.name });
    await Store.putMany('conteos', finales);
    S.mes = mes; S.dia = null;
    toast(`Plan de ${nombreMes(mes)} cargado: ${finales.length} conteos.${conservados ? ` ${conservados} de días pasados ya contados se dejaron como estaban.` : ''}${repetidas ? ` ${repetidas} renglón(es) repetidos en el mismo día se dejaron una sola vez.` : ''}`, 5000);
    render();
  };
  inp.click();
}

const generarPlan = (mes, desde) => unaVez(async () => {
  if (planDe(mes)) return;
  const dias = habiles(mes, desde);
  const todos = habiles(mes);
  if (!dias.length) return toast('No quedan días hábiles en ese mes.');
  const cat = S.catalogo, previos = conteosDe(mes);   // lo que ya agregaste a mano se respeta
  const { asign, sinLugar } = repartir(cat, dias, previos);
  const conteos = conteosDesdeAsignacion(mes, asign, todos, maxK(mes), 'plan');
  const fuera = new Set(sinLugar);
  const plan = { id: mes, mes, desde, dias: todos, creado: Date.now(), catalogo: cat.filter(c => !fuera.has(c.sku)).map(slimCat), ignorados: [], kardex: S.kar?.nombre || null };
  await Store.putMany('conteos', conteos);
  await Store.put('planes', plan);
  toast(`Plan generado: ${conteos.length} conteos repartidos en ${dias.length} día(s).${sinLugar.length ? ` ${sinLugar.length} producto(s) quedaron fuera.` : ''}`, 5000);
});
const slimCat = (c) => ({ rot: c.rot ?? null, sku: c.sku, producto: c.producto, base: c.base, clase: c.clase, rank: c.rank, part: c.part, acum: c.acum, conteosMes: c.conteosMes });

function conteosDesdeAsignacion(mes, asign, todosDias, kInicial, origen) {
  const byS = Object.fromEntries(S.catalogo.map(c => [c.sku, c]));
  const k = { ...kInicial };
  return asign.map(a => {
    const c = byS[a.sku];
    k[a.sku] = (k[a.sku] || 0) + 1;
    const idx = todosDias.indexOf(a.fecha) + 1;
    return { id: `${mes}_${a.sku}_${k[a.sku]}`, mes, fecha: a.fecha, dia: idx, sem: Math.ceil(idx / 5), sku: a.sku, producto: c.producto, clase: c.clase, base: c.base, wms: null, fisico: null, causa: '', responsable: '', obs: '', origen, ciclicoId: null };
  });
}
function maxK(mes) {
  const k = {};
  Store.all('conteos', true).forEach(c => {
    if (c.mes !== mes && !String(c.id).startsWith(mes + '_')) return;
    const m = /_(\d+)$/.exec(c.id); const sku = c.sku || c.id.slice(mes.length + 1).replace(/_\d+$/, '');
    if (m) k[sku] = Math.max(k[sku] || 0, +m[1]);
  });
  return k;
}
function diasRestantes(plan) {
  const t = today();
  const fest = new Set(festivosDe(+plan.mes.slice(0, 4)));
  return plan.dias.filter(d => d >= t && d >= (plan.desde || d) && !fest.has(d));
}

async function agregarNuevos(mes, pedidos) {
  const plan = planDe(mes);
  // Se vuelve a revisar al momento: con doble clic (o si ya los agregó otro equipo) no se agregan dos veces.
  const pide = new Set(pedidos.map(c => c.sku));
  const nuevos = nuevosVsPlan(plan, conteosDe(mes)).nuevos.filter(c => pide.has(c.sku));
  if (!nuevos.length) return;
  const dias = diasRestantes(plan);
  if (!dias.length) return toast('Ya no quedan días hábiles en el plan de este mes.');
  let elige = [];
  const p = dialog('Agregar productos al plan', `<p style="margin:0">Marca los que quieras. Cada uno entra <b>una vez</b>, en el día con menos cíclicos.</p>
    <label class="chk"><input type="checkbox" id="anTodos"> <b>Marcar todos (${nuevos.length})</b></label>
    <div id="anLista" style="max-height:48vh;overflow:auto">${nuevos.map(c => `<label class="chk"><input type="checkbox" data-an="${h(c.sku)}"> <span>${h(c.producto)} <span class="hint">${h(c.sku)}</span></span></label>`).join('')}</div>`,
    [{ label: 'Cancelar' }, { label: 'Agregar', cls: 'pri', value: true, onClick: (d) => { elige = $$('[data-an]', d).filter(x => x.checked).map(x => x.dataset.an); if (!elige.length) { toast('Marca al menos un producto.'); return false; } } }]);
  $('#anTodos').onchange = (e) => $$('#anLista [data-an]').forEach(x => { x.checked = e.target.checked; });
  if (!(await p)) return;
  const ahora = conteosDe(mes), puesto = yaPuesto(ahora), van = nuevos.filter(c => elige.includes(c.sku) && !puesto.ya[c.sku]);
  if (!van.length) return toast('Esos productos ya están en el plan.');
  const { asign, sinLugar } = planificar(van.map(c => ({ sku: c.sku, ya: 0, veces: 1 })), dias, { max: maxDia(), carga: puesto.carga, ocupados: puesto.ocupados });
  const fuera = new Set(sinLugar), entran = van.filter(c => !fuera.has(c.sku));
  if (!entran.length) return toast(`Los días que faltan ya tienen ${maxDia()} cíclicos o más, que es el máximo. No se agregó ninguno.`, 6000);
  const conteos = conteosDesdeAsignacion(mes, asign, plan.dias, maxK(mes), 'agregado');
  await Store.putMany('conteos', conteos);
  await Store.put('planes', { ...planDe(mes), catalogo: [...planDe(mes).catalogo, ...entran.map(slimCat)] });
  toast(`${entran.length} producto(s) agregados al plan, una vez cada uno.${sinLugar.length ? ` ${sinLugar.length} no cupieron: el máximo es ${maxDia()} por día.` : ''}`, 6000);
}

// Pendientes de hoy en adelante sin existencias que todavía no tienen reemplazo.
const porReemplazar = (mes, fecha = null) => { const fest = new Set(festivosDe(+mes.slice(0, 4))); return conteosDe(mes).filter(c => c.fecha >= today() && (!fecha || c.fecha === fecha) && !fest.has(c.fecha) && sinExDe(c) && !yaReemplazado(c)); };
// Con qué se puede reemplazar ese día: productos con existencia que no estén ese día ni en movimiento.
// Primero los que tienen menos conteos en el mes y, entre ellos, los de más rotación.
function sugerencias(mes, fecha) {
  const cs = conteosDe(mes), ese = new Set(cs.filter(c => c.fecha === fecha).map(c => claveSku(c.sku))), por = new Map();
  cs.forEach(c => { if (!por.has(c.sku)) por.set(c.sku, []); por.get(c.sku).push(c.fecha); });
  const mov = fecha === today() && S.mov?.rows && S.mov.dia === fecha ? mapaMov(S.mov.rows) : null;
  return S.catalogo.filter(c => !ese.has(claveSku(c.sku)) && !(mov && mov.has(c)))
    .map(c => ({ c, f: por.get(c.sku) || [] })).sort((a, b) => a.f.length - b.f.length || a.c.rank - b.c.rank);
}
async function regenerarPendientes(mes, fecha = null, reemplazar = false) {
  if (!S.inv && !S.ex) return toast('Carga primero el inventario WMS y las existencias en Archivos.');
  const l = porReemplazar(mes, fecha), usados = new Map(), sug = new Map(), libres = new Map();
  for (const c of l) {
    if (!sug.has(c.fecha)) { sug.set(c.fecha, sugerencias(mes, c.fecha)); usados.set(c.fecha, 0); libres.set(c.fecha, Math.max(0, maxDia() - conteosDe(mes).filter(x => x.fecha === c.fecha && !sinExDe(x)).length)); }
  }
  // Se propone un producto distinto para cada uno, también entre días.
  const elegidos = new Set();
  const fila = (c) => {
    const s = sug.get(c.fecha), n = usados.get(c.fecha), hay = n < libres.get(c.fecha);
    const pre = hay ? s.find(x => !elegidos.has(x.c.sku)) : null;
    if (pre) { elegidos.add(pre.c.sku); usados.set(c.fecha, n + 1); }
    const op = s.slice(0, 40); if (pre && !op.includes(pre)) op.unshift(pre);
    return `<div class="rmp"><div><b>${h(c.producto)}</b><div class="hint" style="margin:0">${fechaCorta(c.fecha)} · ${h(c.sku)} · ${txtSinEx(sinExDe(c))}</div></div>
      ${libres.get(c.fecha) ? `<select data-rmp="${h(c.id)}"><option value="">No reemplazar</option>${op.map(x => `<option value="${h(x.c.sku)}" ${x === pre ? 'selected' : ''}>${h(x.c.producto)} · ${x.f.length ? `${x.f.length} conteo(s) este mes` : 'sin conteo este mes'}</option>`).join('')}</select>` : `<span class="hint" style="margin:0">Ese día ya tiene ${maxDia()}, el tope.</span>`}</div>`;
  };
  const body = `${l.length ? `<p style="margin:0"><b>${l.length} producto(s)</b> ${fecha ? `del ${fechaLarga(fecha)}` : 'de hoy en adelante'} no tienen existencias. Lo demás del plan no se mueve.</p>
    <label class="chk"><input type="radio" name="rgModo" value="marcar" ${reemplazar ? '' : 'checked'}> <span><b>Solo marcar “Sin existencias”</b>: el día se queda con menos cíclicos.</span></label>
    <label class="chk"><input type="radio" name="rgModo" value="cambiar" ${reemplazar ? 'checked' : ''}> <span><b>Reemplazar por otro</b>: tú eliges con las sugerencias.</span></label>
    <div id="rgLista" ${reemplazar ? '' : 'hidden'}>${l.map(fila).join('')}</div>` : '<p style="margin:0">Todo lo pendiente tiene existencias o ya tiene reemplazo. No hay nada que marcar.</p>'}
    ${fecha ? '' : `<details class="mas"><summary>Más opciones</summary><p class="hint">Cambia los días y productos de todo lo pendiente, con la rotación y existencias actuales. Úsalo, por ejemplo, si cargaste otro Kardex.</p><button class="btn xs" id="rgTodo" type="button">Volver a repartir lo pendiente</button></details>`}`;
  let modo = 'marcar', pares = [], todo = false;
  const p = dialog('Re-generar', body, [{ label: l.length ? 'Cancelar' : 'Cerrar' }, ...(l.length ? [{ label: 'Aplicar', cls: 'pri', value: true, onClick: (d) => {
    modo = $('input[name=rgModo]:checked', d).value;
    pares = modo === 'cambiar' ? $$('[data-rmp]', d).filter(x => x.value).map(x => ({ c: l.find(c => c.id === x.dataset.rmp), sku: x.value })) : [];
    const k = new Set(); for (const x of pares) { const q = x.c.fecha + '|' + x.sku; if (k.has(q)) { toast('Elegiste el mismo producto dos veces para el mismo día.'); return false; } k.add(q); }
    for (const [f, n] of libres) if (pares.filter(x => x.c.fecha === f).length > n) { toast(`El ${fechaLarga(f)} solo tiene lugar para ${n} más: el tope es ${maxDia()}.`, 4500); return false; }
  } }] : [])]);
  const d = $('#dlg');
  $$('input[name=rgModo]', d).forEach(x => x.onchange = () => { $('#rgLista', d).hidden = $('input[name=rgModo]:checked', d).value !== 'cambiar'; });
  $('#rgTodo', d) && ($('#rgTodo', d).onclick = () => { todo = true; d.close(); });
  const ok = await p;
  if (todo) return repartirDeNuevo(mes);
  if (!ok) return;
  const marcar = l.filter(c => c.sinExist !== sinExDe(c)).map(c => ({ ...c, sinExist: sinExDe(c) }));
  if (marcar.length) await Store.putMany('conteos', marcar);
  const ids = [];
  for (const x of pares) {
    if (conteosDe(mes).some(c => c.fecha === x.c.fecha && c.sku === x.sku)) continue;
    const n = { ...conteoAgregado(mes, x.c.fecha, x.sku, ''), origen: 'reemplazo', reemplazaA: x.c.sku };
    await Store.put('conteos', n); ids.push(n);
  }
  toast(pares.length ? `${ids.length} producto(s) reemplazados; ${l.length - ids.length} quedan solo como “Sin existencias”.` : `${l.length} producto(s) marcados “Sin existencias”. El plan no cambió.`, 4500);
  // Si ese día ya se está capturando, el reemplazo también sale en Captura.
  const conCics = new Set(Store.all('ciclicos').filter(c => c.origenPlan).map(c => c.fecha));
  for (const f of new Set(ids.map(c => c.fecha))) if (S.inv && conCics.has(f)) await crearCiclicosDelDia(ids.filter(c => c.fecha === f));
}

async function repartirDeNuevo(mes) {
  const plan = planDe(mes);
  if (!S.catalogo.length) return toast('Carga primero las existencias en Archivos.');
  const dias = diasRestantes(plan);
  const t = today();
  const conteos = conteosDe(mes);
  const hecho = (c) => c.fisico !== null && c.fisico !== undefined && c.fisico !== '';
  const borrar = conteos.filter(c => !hecho(c) && c.fecha >= t && !conCic(c) && !['agregado', 'reemplazo'].includes(c.origen));
  const ok = await confirmar('Volver a repartir lo pendiente',
    `<p>Se reacomodan solo los conteos <b>pendientes de hoy en adelante</b> (${borrar.length}), con el catálogo y la clasificación actuales${S.kar?.rot ? ' (rotación del Kardex)' : ''}, a unos ${ritmo(S.catalogo, mes)} por día.</p>
     <p>No se toca nada de lo ya contado, ni los días pasados, ni los conteos que ya tienen un cíclico abierto.</p>${plan.importado ? '<div class="msg warn" style="white-space:normal">Este plan viene de tu Excel. Esto cambia lo pendiente por el reparto de la app: entran todos los productos con existencia, no solo los de tu archivo.</div>' : ''}`, 'Volver a repartir');
  if (!ok) return;
  const quedan = conteos.filter(c => !borrar.includes(c));
  const { asign, sinLugar } = repartir(S.catalogo, dias, quedan);
  await Store.delMany('conteos', borrar.map(c => c.id));
  const nuevos = conteosDesdeAsignacion(mes, asign, plan.dias, maxK(mes), 'regenerado');
  await Store.putMany('conteos', nuevos);
  const enCat = new Set([...plan.catalogo.map(c => c.sku), ...sinLugar]);
  await Store.put('planes', { ...plan, catalogo: [...plan.catalogo, ...S.catalogo.filter(c => !enCat.has(c.sku)).map(slimCat)] });
  toast(`Listo: ${borrar.length} pendientes reacomodados como ${nuevos.length} conteos.${sinLugar.length ? ` ${sinLugar.length} producto(s) quedaron fuera.` : ''}`, 5000);
}

// =====================================================================
// DESCARGAS: Excel por día, semana, producto o días elegidos; el del mes va siempre aparte
// =====================================================================
const masDias = (f, n) => { const [y, m, d] = f.split('-').map(Number); return isoDate(new Date(y, m - 1, d + n)); };
const lunesDe = (f) => { const [y, m, d] = f.split('-').map(Number); return masDias(f, -((new Date(y, m - 1, d).getDay() + 6) % 7)); };
function selDescarga() {
  const D = S.desc, todos = Store.all('conteos').sort((a, b) => a.fecha.localeCompare(b.fecha) || String(a.clase).localeCompare(String(b.clase)) || String(a.sku).localeCompare(String(b.sku)));
  if (D.modo === 'dia') return { l: todos.filter(c => c.fecha === D.dia), t: fechaLarga(D.dia), f: D.dia };
  if (D.modo === 'semana') { const a = lunesDe(D.semana), b = masDias(a, 6); return { l: todos.filter(c => c.fecha >= a && c.fecha <= b), t: `Semana del ${fDMA(a)} al ${fDMA(b)}`, f: `Semana_${a}_al_${b}` }; }
  if (D.modo === 'producto') {
    const per = D.per ? nombreMes(D.per) : 'todos los meses';
    return { l: todos.filter(c => D.skus.includes(c.sku) && (!D.per || c.fecha.slice(0, 7) === D.per)), t: `${D.skus.length === 1 ? D.skus[0] : D.skus.length + ' productos'}, ${per}`, f: `${D.skus.length === 1 ? 'Producto_' + D.skus[0].replace(/[^\w-]+/g, '_') : D.skus.length + '_productos'}_${D.per || 'todos'}` };
  }
  const ds = [...D.dias].sort();
  return { l: todos.filter(c => D.dias.has(c.fecha)), t: `${ds.length} día(s): ${ds.map(fDMA).join(', ')}`, f: ds.length === 1 ? ds[0] : `${ds.length}_dias_${ds[0]}_al_${ds.at(-1)}` };
}
function viewDescargas(v) {
  const hoy = today();
  // La fecha vuelve a hoy cuando cambia el día.
  if (!S.desc || S.desc.hoy !== hoy) S.desc = { hoy, modo: 'dia', dia: hoy, semana: hoy, skus: [], per: monthKey(), dias: new Set(), mesP: monthKey(), mes: monthKey() };
  const D = S.desc, todos = Store.all('conteos');
  const meses = [...new Set([monthKey(), ...todos.map(c => c.fecha.slice(0, 7))])].sort().reverse();
  const prods = new Map(); todos.forEach(c => { if (!prods.has(c.sku)) prods.set(c.sku, c.producto || ''); });
  let campo = '';
  if (D.modo === 'dia') campo = `<label class="field">Día<input type="date" id="dDia" value="${D.dia}"></label>`;
  if (D.modo === 'semana') { const a = lunesDe(D.semana); campo = `<label class="field">Un día de esa semana<input type="date" id="dSem" value="${D.semana}"></label><p class="hint">Del ${fechaLarga(a)} al ${fechaLarga(masDias(a, 6))}.</p>`; }
  if (D.modo === 'producto') campo = `<div class="row"><label class="field grow">Producto o código<input type="text" id="dProd" list="dlDesc" placeholder="Escribe y elige de la lista" autocomplete="off"></label>
      <label class="field">Periodo<select id="dPer"><option value="">Todos los meses</option>${meses.map(m => `<option value="${m}" ${D.per === m ? 'selected' : ''}>${h(nombreMes(m))}</option>`).join('')}</select></label></div>
    <datalist id="dlDesc">${[...prods].map(([s, p]) => `<option value="${h(s)}">${h(p)}</option>`).join('')}</datalist>
    <div class="chips">${D.skus.map(s => `<span class="chip">${h(prods.get(s) || s)} <button data-qsku="${h(s)}" aria-label="Quitar">×</button></span>`).join('')}</div>`;
  if (D.modo === 'dias') {
    const n = new Map(); todos.forEach(c => { if (c.fecha.slice(0, 7) === D.mesP) n.set(c.fecha, (n.get(c.fecha) || 0) + 1); });
    const ds = [...new Set([...n.keys()])].sort();
    campo = `<label class="field">Mes<select id="dMesP">${meses.map(m => `<option value="${m}" ${D.mesP === m ? 'selected' : ''}>${h(nombreMes(m))}</option>`).join('')}</select></label>
      <p class="hint">Toca los días que quieras. Puedes combinar días de varios meses.</p>
      <div class="desc-dias">${ds.map(f => `<button class="btn xs ${D.dias.has(f) ? 'pri' : ''}" data-df="${f}" aria-pressed="${D.dias.has(f)}">${h(fechaCorta(f))} <small>(${n.get(f)})</small></button>`).join('') || '<span class="hint">No hay conteos en ese mes.</span>'}</div>
      ${D.dias.size ? `<p class="hint">Elegidos: ${[...D.dias].sort().map(fDMA).join(', ')} <button class="lnk" id="dLimpia">Quitar todos</button></p>` : ''}`;
  }
  const r = selDescarga(), hechos = r.l.filter(c => !vacio(c.fisico)).length;
  const falta = D.modo === 'producto' && !D.skus.length ? 'Elige al menos un producto.' : D.modo === 'dias' && !D.dias.size ? 'Elige al menos un día.' : !r.l.length ? 'No hay conteos para esta selección.' : '';
  const nMes = conteosDe(D.mes).length;
  v.innerHTML = `
  <div class="card"><h2>Descargas</h2>
    <div class="seg desc-seg" style="margin:4px 0 12px">${[['dia', 'Por día'], ['semana', 'Por semana'], ['producto', 'Por producto'], ['dias', 'Personalizado']].map(([k, t]) => `<button data-dm="${k}" class="${D.modo === k ? 'on' : ''}">${t}</button>`).join('')}</div>
    ${campo}
    <div class="row" style="align-items:center;margin-top:12px"><span class="grow" id="dRes">${falta || `<b>${r.l.length}</b> conteo(s), ${hechos} con físico.`}</span>
      <button class="btn pri big" id="dBaja" ${falta ? 'disabled' : ''}>${IC('download')} Descargar Excel</button></div></div>
  <div class="card"><h2>Excel del mes</h2>
    <div class="row" style="align-items:flex-end"><label class="field">Mes<select id="dMes">${meses.map(m => `<option value="${m}" ${D.mes === m ? 'selected' : ''}>${h(nombreMes(m))}</option>`).join('')}</select></label>
      <span class="grow hint">${nMes ? `${nMes} conteo(s).` : 'Ese mes no tiene plan.'}</span>
      <button class="btn big" id="dBajaMes" ${nMes ? '' : 'disabled'}>${IC('download')} Descargar mes</button></div></div>`;
  const on = (id, ev, fn) => { const e = $(id, v); if (e) e[ev] = fn; };
  $$('[data-dm]', v).forEach(b => b.onclick = () => { D.modo = b.dataset.dm; render(); });
  on('#dDia', 'onchange', e => { if (e.target.value) D.dia = e.target.value; render(); });
  on('#dSem', 'onchange', e => { if (e.target.value) D.semana = e.target.value; render(); });
  on('#dPer', 'onchange', e => { D.per = e.target.value; render(); });
  on('#dMesP', 'onchange', e => { D.mesP = e.target.value; render(); });
  on('#dMes', 'onchange', e => { D.mes = e.target.value; render(); });
  on('#dLimpia', 'onclick', () => { D.dias.clear(); render(); });
  $$('[data-df]', v).forEach(b => b.onclick = () => { const f = b.dataset.df; if (!D.dias.delete(f)) D.dias.add(f); render(); });
  $$('[data-qsku]', v).forEach(b => b.onclick = () => { D.skus = D.skus.filter(s => s !== b.dataset.qsku); render(); });
  const meter = (avisa) => {
    const q = $('#dProd').value.trim(); if (!q) return;
    let s = prods.has(q) ? q : null;
    if (!s && avisa) { const n = normText(q), m = [...prods].filter(([a, p]) => normText(a).includes(n) || normText(p).includes(n)); if (m.length === 1) s = m[0][0]; else return toast(m.length ? `${m.length} productos coinciden: elige uno de la lista.` : 'No encontré ese producto en los conteos.'); }
    if (!s) return;
    if (!D.skus.includes(s)) D.skus.push(s);
    $('#dProd').value = ''; $('#dProd').blur(); render();
  };
  on('#dProd', 'oninput', () => meter(false));
  on('#dProd', 'onkeydown', e => { if (e.key === 'Enter') { e.preventDefault(); meter(true); } });
  on('#dBaja', 'onclick', () => bajarSeleccion().catch(e => { console.error(e); toast('No se pudo descargar: ' + e.message, 5000); }));
  on('#dBajaMes', 'onclick', () => exportarPlanXlsx(D.mes).catch(e => { console.error(e); toast('No se pudo descargar: ' + e.message, 5000); }));
}
async function bajarSeleccion() {
  const { l, t, f } = selDescarga(); if (!l.length) return;
  const { exportarPlan } = await import('./excel.js');
  const conteos = l.map(conAuto), skus = new Set(l.map(c => c.sku)), cat = new Map();
  [...new Set(l.map(c => c.mes))].sort().forEach(m => (planDe(m)?.catalogo || []).forEach(c => { if (skus.has(c.sku)) cat.set(c.sku, c); }));
  const buf = await exportarPlan({ mes: t, conteos, nomCampo: nomCampo(), catalogo: [...cat.values()], evaluar, kpi: kpis(conteos, S.aj.abc), abc: S.aj.abc });
  saveAs(new Blob([buf]), `Inventarios_${f}.xlsx`);
}

async function exportarPlanXlsx(mes) {
  const { exportarPlan } = await import('./excel.js');
  const plan = planDe(mes) || { catalogo: [] }; const conteos = conteosDe(mes);
  const buf = await exportarPlan({ mes, conteos: conteos.map(conAuto), nomCampo: nomCampo(), catalogo: plan.catalogo, evaluar, kpi: kpis(conteos.map(conAuto), S.aj.abc), abc: S.aj.abc });
  saveAs(new Blob([buf]), `Plan_Inventarios_${mes}.xlsx`);
}

// =====================================================================
// NUEVO CÍCLICO (por producto o por posición)
// =====================================================================
function viewNuevo(v) {
  const N = S.nuevo;
  if (!S.inv) {
    v.innerHTML = `<div class="card empty"><div class="big">${IC('folder')}</div><p>Para crear cíclicos necesito el <b>inventario WMS</b>.</p><p class="hint">Cárgalo en <a href="#archivos">Archivos y ajustes</a> desde cualquier equipo: llega solo a los demás equipos y cuentas al sincronizar.</p></div>`;
    return;
  }
  const skuOpts = skuOptions();
  const contadores = S.aj.contadores || [];
  v.innerHTML = `
  <div class="card">
    <div class="row" style="align-items:center;margin-bottom:10px"><h2 class="grow">Nuevo cíclico</h2>
      <div class="seg"><button data-t="producto" class="${N.tipo === 'producto' ? 'on' : ''}">Por producto</button><button data-t="posicion" class="${N.tipo === 'posicion' ? 'on' : ''}">Por rack</button></div></div>
    <div id="crit"></div>
    <div class="row" style="margin-top:12px">
      <label class="field">Fecha de conteo<input type="date" id="nFecha" value="${N.fecha}"></label>
      <label class="field">Contador<input type="text" id="nCont" list="dlCont" value="${h(N.contador)}" placeholder="Nombre"></label>
      <datalist id="dlCont">${contadores.map(c => `<option value="${h(c)}">`).join('')}</datalist>
      <label class="field grow">Título (opcional)<input type="text" id="nTit" value="${h(N.titulo)}" placeholder="Se pone solo si lo dejas vacío"></label>
    </div>
    <div class="row" style="margin-top:12px;gap:18px">
      <label class="chk"><input type="checkbox" id="nMerma" ${N.merma ? 'checked' : ''}> ${N.tipo === 'posicion' ? 'Incluir merma (rack 11)' : 'Incluir posiciones de merma'}</label>
    </div>
  </div>
  <div class="card"><div class="row" style="align-items:center"><h2 class="grow">Vista previa</h2><button class="btn pri big" id="btnCrear">Crear cíclico</button></div><div id="prev"></div></div>`;

  const crit = $('#crit');
  if (N.tipo === 'producto') {
    const plan = planDe(monthKey());
    const hoyPlan = plan ? conteosDe(monthKey()).filter(c => c.fecha === today()) : [];
    crit.innerHTML = `
      <div class="row"><label class="field grow">Buscar producto (SKU o descripción)<input type="search" id="nBus" list="dlSku" placeholder="Ej. 1-02-015 o Manteca"></label>
      <button class="btn" id="btnAddSku">Agregar</button>
      ${hoyPlan.length ? `<button class="btn" id="btnHoyPlan">${IC('calendar')} Agregar los ${hoyPlan.length} de hoy del plan</button>` : ''}</div>
      <datalist id="dlSku">${skuOpts.map(o => `<option value="${h(o.sku)}">${h(o.desc)}</option>`).join('')}</datalist>
      <div class="chips" id="chips">${N.skus.map(s => `<span class="chip">${h(s)} · ${h((skuOpts.find(o => o.sku === s) || {}).desc || '')}<button data-s="${h(s)}">×</button></span>`).join('') || '<span class="hint">Aún no agregas productos.</span>'}</div>
      <label class="chk"><input type="checkbox" id="nPorSku" ${N.porSku ? 'checked' : ''}> Un cíclico por producto (como el machote)</label>`;
    const add = () => {
      const q = $('#nBus').value.trim(); if (!q) return;
      let sku = skuOpts.find(o => o.sku === q)?.sku;
      if (!sku) { const nq = normText(q); const m = skuOpts.filter(o => normText(o.sku).includes(nq) || normText(o.desc).includes(nq)); if (m.length === 1) sku = m[0].sku; else if (m.length > 1) { toast(`${m.length} coincidencias: elige una de la lista.`); return; } }
      if (!sku) return toast('No encontré ese producto en el inventario.');
      if (!N.skus.includes(sku)) N.skus.push(sku);
      render();
      setTimeout(() => $('#nBus')?.focus(), 0);
    };
    $('#btnAddSku').onclick = add;
    $('#nBus').onkeydown = (e) => { if (e.key === 'Enter') add(); };
    $('#nBus').onchange = () => { if (skuOpts.some(o => o.sku === $('#nBus').value)) add(); };
    $('#btnHoyPlan') && ($('#btnHoyPlan').onclick = () => { hoyPlan.forEach(c => { if (!N.skus.includes(c.sku)) N.skus.push(c.sku); }); render(); });
    $$('#chips button').forEach(b => b.onclick = () => { N.skus = N.skus.filter(s => s !== b.dataset.s); render(); });
    $('#nPorSku').onchange = (e) => { N.porSku = e.target.checked; preview(); };
  } else {
    const P = N.pos;
    if (!Array.isArray(P.racks)) { P.racks = P.rack ? [+P.rack] : []; P.recibo = false; P.porRack = true; }
    const p2 = (n) => String(n).padStart(2, '0');
    const todos = P.racks.length === 11;
    crit.innerHTML = `
      <p class="hint">Cíclico por ubicación, fuera del plan. Elige racks sueltos, todos, o Recibo.</p>
      <div class="rk-grid">
        ${Array.from({ length: 11 }, (_, i) => i + 1).map(n => `<button type="button" class="rk ${P.racks.includes(n) ? 'on' : ''}" data-rk="${n}">${p2(n)}${n === 11 ? '<small>merma</small>' : ''}</button>`).join('')}
        <button type="button" class="rk all ${todos ? 'on' : ''}" data-rk="todos">Todos</button>
        <button type="button" class="rk rec ${P.recibo ? 'on' : ''}" data-rk="recibo">Recibo</button>
      </div>
      <div class="row" style="gap:18px;margin-top:10px">
        <label class="chk"><input type="checkbox" id="rkPor" ${P.porRack !== false ? 'checked' : ''}> Un cíclico por rack (Recibo aparte)</label>
      </div>
      <details class="mas" ${P.posDesde || P.posHasta || P.nivelDesde || P.nivelHasta || P.texto ? 'open' : ''}><summary>Más filtros (posición, nivel, texto)</summary>
      <div class="row" style="margin-top:8px">
        <label class="field">Posición desde<input class="sm" type="number" inputmode="numeric" data-p="posDesde" value="${P.posDesde}"></label>
        <label class="field">hasta<input class="sm" type="number" inputmode="numeric" data-p="posHasta" value="${P.posHasta}"></label>
        <label class="field">Nivel desde<input class="sm" type="number" inputmode="numeric" data-p="nivelDesde" value="${P.nivelDesde}"></label>
        <label class="field">hasta<input class="sm" type="number" inputmode="numeric" data-p="nivelHasta" value="${P.nivelHasta}"></label>
        <label class="field grow">Ubicación contiene<input type="search" data-p="texto" value="${h(P.texto)}" placeholder="Ej. P01SE0512"></label>
      </div></details>`;
    $$('[data-rk]', crit).forEach(b => b.onclick = () => {
      const k = b.dataset.rk;
      if (k === 'todos') P.racks = P.racks.length === 11 ? [] : Array.from({ length: 11 }, (_, i) => i + 1);
      else if (k === 'recibo') P.recibo = !P.recibo;
      else { const n = +k; P.racks = P.racks.includes(n) ? P.racks.filter(x => x !== n) : [...P.racks, n].sort((a, b) => a - b); }
      viewNuevo(v);
    });
    $('#rkPor', crit).onchange = (e) => { P.porRack = e.target.checked; preview(); };
    $$('[data-p]', crit).forEach(i => i.oninput = () => { P[i.dataset.p] = i.value.trim(); preview(); });
  }
  $$('.seg button', v).forEach(b => b.onclick = () => { N.tipo = b.dataset.t; render(); });
  $('#nFecha').onchange = (e) => N.fecha = e.target.value;
  $('#nCont').oninput = (e) => N.contador = e.target.value;
  $('#nTit').oninput = (e) => N.titulo = e.target.value;
  $('#nMerma').onchange = (e) => { N.merma = e.target.checked; preview(); };
  $('#btnCrear').onclick = crearDesdeFormulario;
  preview();
}

function skuOptions() {
  if (S._skuOpts && S._skuOptsSrc === S.inv) return S._skuOpts;
  const m = new Map();
  for (const r of S.inv.rows) if (r.sku && !m.has(r.sku)) m.set(r.sku, r.descripcion);
  S._skuOpts = [...m].map(([sku, desc]) => ({ sku, desc })).sort((a, b) => a.sku.localeCompare(b.sku));
  S._skuOptsSrc = S.inv;
  return S._skuOpts;
}

function criterioActual() {
  const N = S.nuevo;
  if (N.tipo === 'producto') return { tipo: 'producto', skus: [...N.skus] };
  const P = N.pos;
  if (Array.isArray(P.racks)) return { tipo: 'posicion', racks: [...P.racks], recibo: !!P.recibo, posDesde: P.posDesde ? +P.posDesde : null, posHasta: P.posHasta ? +P.posHasta : null, nivelDesde: P.nivelDesde ? +P.nivelDesde : null, nivelHasta: P.nivelHasta ? +P.nivelHasta : null, texto: P.texto || '' };
  return { tipo: 'posicion', rack: P.rack ? +P.rack : null, posDesde: P.posDesde ? +P.posDesde : null, posHasta: P.posHasta ? +P.posHasta : null, nivelDesde: P.nivelDesde ? +P.nivelDesde : null, nivelHasta: P.nivelHasta ? +P.nivelHasta : null, texto: P.texto || '' };
}

function preview() {
  const box = $('#prev'); if (!box) return;
  const crit = criterioActual();
  if ((crit.tipo === 'producto' && !crit.skus.length) || (crit.tipo === 'posicion' && !crit.rack && !(crit.racks || []).length && !crit.recibo && !crit.texto)) {
    box.innerHTML = `<p class="hint">${crit.tipo === 'producto' ? 'Agrega uno o más productos.' : 'Elige uno o más racks, Todos o Recibo.'}</p>`; return;
  }
  const rows = filtrarInventario(S.inv.rows, crit, S.rules, S.nuevo.merma);
  const all = filtrarInventario(S.inv.rows, crit, S.rules, true);
  const excl = all.length - rows.length;
  const skus = new Set(rows.map(r => r.sku)), lotes = new Set(rows.map(r => r.lote).filter(Boolean)), ubic = new Set(rows.map(r => r.ubicacion));
  const sinEx = crit.tipo === 'producto' ? crit.skus.filter(sinExistencia) : [];
  sinEx.forEach(k => skus.delete(k));
  const grupos = crit.racks ? [...new Set(rows.map(r => grupoRack(r.ubicacion, S.rules)))] : [];
  const nCic = crit.tipo === 'producto' && S.nuevo.porSku ? skus.size : (crit.racks && S.nuevo.pos.porRack !== false ? grupos.length : 1);
  box.innerHTML = `<p class="hint"><b>${rows.length}</b> tarima(s) · ${skus.size} SKU · ${lotes.size} lote(s) · ${ubic.size} ubicación(es) → se crearán <b>${nCic}</b> cíclico(s).${excl ? ` Se excluyeron ${excl} renglón(es) en merma.` : ''}</p>
  ${sinEx.length ? `<div class="msg warn" style="white-space:normal">Sin existencias, no se les hace cíclico: ${sinEx.map(k => `${h(k)} (${txtSinEx(sinExistencia(k))})`).join(', ')}</div>` : ''}
  ${rows.length ? `<div class="tbl-wrap" style="max-height:45vh"><table class="t"><thead><tr><th>Ubicación</th><th>SKU</th><th>Descripción</th><th>Lote</th><th>Cantidad</th><th>Id QR</th></tr></thead><tbody>
  ${rows.slice(0, 300).map(r => `<tr><td>${h(r.ubicacion)}</td><td>${h(r.sku)}</td><td>${h(r.descripcion)}</td><td>${h(r.lote)}</td><td class="num">${h(r.cantidad)}</td><td>${h(r.id_qr)}</td></tr>`).join('')}
  </tbody></table></div>${rows.length > 300 ? `<p class="hint">Mostrando 300 de ${rows.length}.</p>` : ''}` : ''}`;
}

function construirCiclico({ tipo, criterio, rows, skus, titulo, fecha, contador, ciego, includeMerma }) {
  const loteSrc = filtrarInventario(S.inv.rows, tipo === 'producto' ? { tipo: 'producto', skus } : criterio, S.rules, true).filter(r => skus.includes(r.sku));
  const lotes = lotesParaSeleccion(loteSrc, S.ex?.loteIndex || {}, skus);
  const mermaLotes = lotesParaSeleccion(loteSrc, S.ex?.loteIndexMerma || {}, skus);
  return {
    id: uid(), tipo, titulo, fecha, mes: fecha.slice(0, 7), contador, ciego, includeMerma, criterio, skus,
    rows: rows.map((r, i) => ({ i, id_qr: r.id_qr || '', sku: r.sku || '', descripcion: r.descripcion || '', cantidad: r.cantidad === '' ? null : num(r.cantidad), lote: r.lote || '', ubicacion: r.ubicacion || '' })),
    lotes, mermaLotes, merma: resumenMerma(skus), exLotes: exLotesDe(skus), planRefs: [], estado: 'abierto', creado: Date.now(),
  };
}

function tituloPos(c, conMerma) {
  const p2 = (n) => String(n).padStart(2, '0');
  if (c.racks) {
    const r = c.racks;
    let t = r.length === 11 ? 'Racks 01–11' : r.length === 1 ? `Rack ${p2(r[0])}` : r.length ? `Racks ${r.map(p2).join(', ')}` : '';
    if (c.recibo) t = t ? `${t} + Recibo` : 'Recibo';
    if (c.posDesde || c.posHasta) t += ` · Pos ${p2(c.posDesde || 1)}–${p2(c.posHasta || 99)}`;
    if (c.nivelDesde || c.nivelHasta) t += ` · Niv ${p2(c.nivelDesde || 1)}–${p2(c.nivelHasta || 99)}`;
    if (r.includes(11)) t += conMerma ? ' (con merma)' : ' (sin merma)';
    return t + (c.texto ? ` · "${c.texto}"` : '');
  }
  if (c.rack) {
    const p2 = (n) => String(n).padStart(2, '0');
    let t = `Rack ${p2(c.rack)}`;
    if (c.posDesde || c.posHasta) t += ` · Pos ${p2(c.posDesde || 1)}–${p2(c.posHasta || 99)}`;
    if (c.nivelDesde || c.nivelHasta) t += ` · Niv ${p2(c.nivelDesde || 1)}–${p2(c.nivelHasta || 99)}`;
    return t + (c.texto ? ` · "${c.texto}"` : '');
  }
  return `Ubicación "${c.texto}"`;
}

const crearDesdeFormulario = () => unaVez(crearDesdeFormulario1);
async function crearDesdeFormulario1() {
  const N = S.nuevo, crit = criterioActual();
  if (crit.tipo === 'producto') {
    const fuera = crit.skus.filter(sinExistencia);
    crit.skus = crit.skus.filter(k => !fuera.includes(k));
    if (fuera.length) toast(`Sin existencias, sin cíclico: ${fuera.join(', ')}.`, 6000);
    if (!crit.skus.length) return;
    // Un producto se cuenta una vez por día: si ya tiene cíclico o conteo ese día, no se hace otro.
    const f = N.fecha || today();
    const ya = new Set(Store.all('conteos').filter(c => c.fecha === f && (conCic(c) || !vacio(c.fisico))).map(c => claveSku(c.sku)));
    const rep = crit.skus.filter(k => ya.has(claveSku(k)));
    crit.skus = crit.skus.filter(k => !rep.includes(k));
    if (rep.length) toast(`Ya están ese día, no se repiten: ${rep.join(', ')}.`, 6000);
    if (!crit.skus.length) return;
  }
  const rows = filtrarInventario(S.inv.rows, crit, S.rules, N.merma);
  if (!rows.length) return toast('No hay renglones para ese criterio.');
  const base = { tipo: crit.tipo, criterio: crit, fecha: N.fecha || today(), contador: N.contador.trim(), ciego: N.ciego, includeMerma: N.merma };
  const cics = [];
  if (crit.tipo === 'producto' && N.porSku) {
    for (const sku of crit.skus) {
      const rs = rows.filter(r => r.sku === sku); if (!rs.length) continue;
      cics.push(construirCiclico({ ...base, criterio: { tipo: 'producto', skus: [sku] }, rows: rs, skus: [sku], titulo: N.titulo.trim() || rs[0].descripcion || sku }));
    }
  } else if (crit.tipo === 'posicion' && crit.racks && N.pos.porRack !== false) {
    // Un cíclico por rack; Recibo aparte.
    const g = new Map();
    rows.forEach(r => { const k = grupoRack(r.ubicacion, S.rules); if (!g.has(k)) g.set(k, []); g.get(k).push(r); });
    const orden = [...g.keys()].sort((a, b) => (typeof a === 'number' ? a : a === 'R' ? 100 : 200) - (typeof b === 'number' ? b : b === 'R' ? 100 : 200));
    for (const k of orden) {
      const rs = g.get(k), skus = [...new Set(rs.map(r => r.sku))];
      const cr = { ...crit, racks: typeof k === 'number' ? [k] : [], recibo: k === 'R' };
      const titulo = (N.titulo.trim() ? N.titulo.trim() + ' · ' : '') + (k === 'O' ? 'Otras ubicaciones' : tituloPos(cr, N.merma));
      cics.push(construirCiclico({ ...base, criterio: cr, rows: rs, skus, titulo }));
    }
  } else {
    const skus = [...new Set(rows.map(r => r.sku))];
    const titulo = N.titulo.trim() || (crit.tipo === 'posicion' ? tituloPos(crit, N.merma) : (skus.length === 1 ? rows[0].descripcion : `${skus.length} productos`));
    cics.push(construirCiclico({ ...base, rows, skus, titulo }));
  }
  // Los cíclicos por rack van fuera del plan: no se ligan a sus conteos.
  await guardarCiclicosConPlan(cics, (cic) => cic.tipo === 'posicion' ? [] : null);
  if (N.contador.trim() && !(S.aj.contadores || []).includes(N.contador.trim())) {
    await Store.put('ajustes', { ...S.aj, id: 'main', contadores: [...(S.aj.contadores || []), N.contador.trim()] });
  }
  S.nuevo.skus = []; S.nuevo.titulo = '';
  toast(`${cics.length} cíclico(s) creados. Ya puedes capturarlos en el celular.`);
  location.hash = cics.length === 1 ? `#captura/${cics[0].id}` : '#captura';
}

function conteoAgregado(mes, fecha, sku, desc) {
  const dias = planDe(mes)?.dias || habiles(mes);
  const i = dias.indexOf(fecha) + 1, c = S.catalogo.find(x => x.sku === sku) || (planDe(mes)?.catalogo || []).find(x => x.sku === sku) || {};
  return { id: `${mes}_${sku}_${(maxK(mes)[sku] || 0) + 1}`, mes, fecha, dia: i || null, sem: i ? Math.ceil(i / 5) : null, sku, producto: c.producto || desc || '', clase: c.clase || 'C', base: c.base ?? null, wms: null, fisico: null, causa: '', responsable: '', obs: '', origen: 'agregado', ciclicoId: null };
}
// Liga cada cíclico por producto con los conteos del plan de ese día (mismo SKU, sin capturar).
async function guardarCiclicosConPlan(cics, refsForzadas = null) {
  const updConteos = [];
  for (const cic of cics) {
    let refs = refsForzadas ? refsForzadas(cic) : null;
    if (!refs) {
      refs = Store.all('conteos').filter(c => c.mes === cic.mes && c.fecha === cic.fecha && cic.skus.includes(c.sku) && (c.fisico === null || c.fisico === undefined || c.fisico === '') && !conCic(c));
    }
    // Lo que se agrega por producto y no estaba en el plan de ese día, se suma al plan.
    if (!refsForzadas || !refsForzadas(cic)) for (const sku of cic.skus) {
      if (refs.some(c => c.sku === sku) || Store.all('conteos').some(c => c.fecha === cic.fecha && c.sku === sku)) continue;
      refs.push(conteoAgregado(cic.mes, cic.fecha, sku, (cic.rows.find(r => r.sku === sku) || {}).descripcion));
    }
    cic.planRefs = refs.map(c => c.id);
    refs.forEach(c => updConteos.push({ ...c, ciclicoId: cic.id }));
  }
  await Store.putMany('ciclicos', cics);
  if (updConteos.length) await Store.putMany('conteos', updConteos);
}

// Al cambiar los parámetros de merma o la existencia en Ajustes, los cíclicos por producto que siguen
// abiertos (los del plan del día) se ajustan a la regla nueva: se quitan (o se agregan) las tarimas de merma que no se han capturado.
async function refrescarMermaCiclicos() {
  if (!S.inv?.rows || !S.rules) return 0;
  const incl = cuentaMerma() && !mermaFuera(), fuera = mermaFuera(), upd = [];
  for (const cic of Store.all('ciclicos')) {
    if (cic.estado !== 'abierto' || !cic.origenPlan || cic.tipo !== 'producto' || !cic.skus?.length) continue;
    const cap = new Set(capturasDe(cic.id).filter(c => !c.extra).map(c => c.i));
    let rows = cic.rows || [];
    const antes = rows.length;
    if (!incl) rows = rows.filter(r => cap.has(r.i) || !S.rules.isMerma(r.ubicacion));
    else {
      const ya = new Set(rows.map(r => `${r.id_qr}|${r.ubicacion}|${r.lote}`));
      let n = rows.reduce((m, r) => Math.max(m, r.i), -1);
      const nuevos = filtrarInventario(S.inv.rows, { tipo: 'producto', skus: cic.skus }, S.rules, true)
        .filter(r => S.rules.isMerma(r.ubicacion) && !ya.has(`${r.id_qr || ''}|${r.ubicacion || ''}|${r.lote || ''}`))
        .map(r => ({ i: ++n, id_qr: r.id_qr || '', sku: r.sku || '', descripcion: r.descripcion || '', cantidad: r.cantidad === '' ? null : num(r.cantidad), lote: r.lote || '', ubicacion: r.ubicacion || '' }));
      rows = [...rows, ...nuevos];
    }
    const enRows = new Set(rows.map(r => `${r.id_qr}|${r.ubicacion}|${r.lote}`));
    const mermaRows = fuera ? filtrarInventario(S.inv.rows, { tipo: 'producto', skus: cic.skus }, S.rules, true)
      .filter(r => S.rules.isMerma(r.ubicacion) && !enRows.has(`${r.id_qr || ''}|${r.ubicacion || ''}|${r.lote || ''}`)).map(slimRow) : [];
    if (rows.length !== antes || cic.includeMerma !== incl || mermaRows.length !== (cic.mermaRows || []).length) upd.push({ ...cic, rows, includeMerma: incl, mermaRows });
  }
  if (upd.length) await Store.putMany('ciclicos', upd);
  // Cíclicos del plan ya terminados a los que se les quitó la merma sin sumarla: se agrega la merma
  // del WMS (como físico y como WMS) y se vuelve a mandar el resultado al plan.
  const term = [];
  if (fuera) for (const cic of Store.all('ciclicos')) {
    if (cic.estado !== 'terminado' || !cic.origenPlan || cic.tipo !== 'producto' || cic.mermaRows || !cic.skus?.length) continue;
    if ((cic.rows || []).some(r => S.rules.isMerma(r.ubicacion))) continue;   // ya se contó la merma
    const enRows = new Set((cic.rows || []).map(r => `${r.id_qr}|${r.ubicacion}|${r.lote}`));
    const mermaRows = filtrarInventario(S.inv.rows, { tipo: 'producto', skus: cic.skus }, S.rules, true)
      .filter(r => S.rules.isMerma(r.ubicacion) && !enRows.has(`${r.id_qr || ''}|${r.ubicacion || ''}|${r.lote || ''}`)).map(slimRow);
    if (mermaRows.length) term.push({ ...cic, mermaRows });
  }
  if (term.length) { await Store.putMany('ciclicos', term); for (const c of term) await volcarAlPlan(c); }
  return upd.length + term.length;
}

// Reparación: cuando se quitaba la merma de un cíclico, la lista se recorría y la palomita (coincide)
// tomaba la cantidad de otra tarima. Una tarima marcada como "coincide" debe tener su propia cantidad.
async function repararCapturasOk() {
  const cics = new Map(Store.all('ciclicos').map(c => [c.id, c]));
  const fix = [], tocados = new Set();
  for (const c of Store.all('capturas')) {
    if (c.extra || c.i == null || c.estado !== 'ok') continue;
    const cic = cics.get(c.cid); if (!cic) continue;
    const row = cic.rows.find(r => r.i === c.i); if (!row || row.cantidad == null) continue;
    if (num(c.fisico) !== num(row.cantidad)) { fix.push({ ...c, fisico: num(row.cantidad), ok: true }); tocados.add(cic.id); }
  }
  if (!fix.length) return 0;
  await Store.putMany('capturas', fix);
  for (const id of tocados) { const cic = Store.get('ciclicos', id); if (cic && cic.estado === 'terminado') await volcarAlPlan(cic); }
  renderSeguro();
  toast(`Se corrigieron ${fix.length} tarima(s) marcadas como "coincide" que tenían la cantidad de otra tarima.`, 6000);
  return fix.length;
}

// La versión 44 pasaba lo de un día festivo a otros días hasta llenarlos. Lo que siga sin capturar
// regresa a la fecha que trae el Excel; lo ya capturado se queda donde se contó.
async function regresarMovidos() {
  const l = Store.all('conteos').filter(c => c.movidoDe && vacio(c.fisico));
  if (!l.length || S._regresando) return 0;
  S._regresando = true;
  try {
    const conCap = cidsConCaptura();
    const v = await soloSinCapturar(l.map(c => c.ciclicoId).filter(Boolean), l.map(c => c.id));
    if (!v) return null;   // sin internet: se intenta otra vez más tarde
    const van = l.map(c => Store.get('conteos', c.id)).filter(c => c && c.movidoDe && vacio(c.fisico) && v.conteos.has(c.id)
      && (!c.ciclicoId || (v.cics.has(c.ciclicoId) && !conCap.has(c.ciclicoId) && Store.get('ciclicos', c.ciclicoId)?.estado !== 'terminado')));
    if (!van.length) return 0;
    const cics = [...new Set(van.map(c => c.ciclicoId).filter(id => id && Store.get('ciclicos', id)))];
    const yaAhi = (c) => conteosDe(c.mes).some(x => x.id !== c.id && x.fecha === c.movidoDe && x.sku === c.sku);
    const sobran = van.filter(yaAhi);
    for (const mes of new Set(van.map(c => c.mes))) {
      const plan = planDe(mes), dias = [...new Set([...(plan?.dias || []), ...van.filter(c => c.mes === mes).map(c => c.movidoDe)])].sort();
      if (plan && dias.length !== plan.dias.length) await Store.put('planes', { ...plan, dias });
      await Store.putMany('conteos', van.filter(c => c.mes === mes && !sobran.includes(c)).map(c => {
        const i = dias.indexOf(c.movidoDe) + 1;
        return { ...c, fecha: c.movidoDe, movidoDe: null, ciclicoId: null, sinExist: null, dia: i, sem: Math.ceil(i / 5) };
      }));
    }
    if (sobran.length) await Store.delMany('conteos', sobran.map(c => c.id));
    if (cics.length) await Store.delMany('ciclicos', cics);
    renderSeguro();
    toast(`${van.length} conteo(s) que se habían pasado a otro día regresaron a la fecha de tu Excel.`, 6000);
    return van.length;
  } finally { S._regresando = false; }
}

// Evita que un doble clic haga dos veces lo mismo.
async function unaVez(fn) {
  if (S._creando) return;
  S._creando = true;
  try { return await fn(); } finally { S._creando = false; }
}
const cidsConCaptura = () => new Set(Store.all('capturas').map(c => c.cid));
// Antes de quitar algo se le pregunta a la nube, porque este equipo puede no tener todavía lo que se
// capturó en otro. Regresa solo lo que de verdad sigue sin capturar, o null si no se pudo revisar.
async function soloSinCapturar(cids, conteoIds) {
  const cics = new Set(cids), conteos = new Set(conteoIds);
  if (!Store.cloudConfigured) return { cics, conteos };
  try {
    const [caps, cs, ns] = await Promise.all([Store.consultar('capturas', 'cid', cids), Store.consultar('ciclicos', 'id', cids), Store.consultar('conteos', 'id', conteoIds)]);
    caps.forEach(x => cics.delete(x.cid));
    cs.forEach(x => { if (x.estado === 'terminado') cics.delete(x.id); });
    ns.forEach(x => { if (!vacio(x.fisico)) conteos.delete(x.id); });
    return { cics, conteos };
  } catch (e) { console.warn('soloSinCapturar', e); return null; }
}
const SIN_REVISAR = 'No se quitó nada: necesito internet y tu sesión iniciada para confirmar que nadie los haya capturado en otro equipo.';
const claveDia = (fecha, sku) => `${fecha}|${claveSku(sku)}`;
// Cíclicos que salieron del plan, de un solo producto.
const cicsDelPlan = () => Store.all('ciclicos').filter(c => c.origenPlan && c.tipo === 'producto' && c.skus?.length === 1);

const crearCiclicosDelDia = (lista) => unaVez(() => crearCiclicosDelDia1(lista));
async function crearCiclicosDelDia1(lista0) {
  if (!S.inv) return toast('Carga el inventario WMS en Archivos para crear los cíclicos.');
  const lista = lista0.map(c => Store.get('conteos', c.id)).filter(Boolean);
  const sinFis = lista.filter(c => vacio(c.fisico));
  const pend0 = sinFis.filter(c => !conCic(c) && !c.noRealizable);
  // Sin existencias (o solo merma): no se hace cíclico, se avisa y queda anotado en el plan.
  const sinEx = pend0.map(c => ({ ...c, m: sinExistencia(c.sku) })).filter(c => c.m);
  // Un cíclico por producto y día, aunque el conteo esté repetido en el plan.
  const listos = new Set(lista.filter(c => !vacio(c.fisico) || conCic(c)).map(c => claveDia(c.fecha, c.sku)));
  const pend = pend0.filter(c => { const k = claveDia(c.fecha, c.sku); if (sinExistencia(c.sku) || listos.has(k)) return false; listos.add(k); return true; });
  const anotar = pend0.filter(c => (c.sinExist || '') !== sinExistencia(c.sku)).map(c => ({ ...c, sinExist: sinExistencia(c.sku) }));
  if (anotar.length) await Store.putMany('conteos', anotar);
  const avisar = (txt) => toast(`${txt}${sinEx.length ? ` ${sinEx.length} sin existencias, sin cíclico.` : ''}`, 5000);
  if (!pend.length) {
    const conC = sinFis.filter(conCic).length, mov = sinFis.filter(c => !conCic(c) && c.noRealizable).length;
    if (!lista.length) return toast('Este día no tiene conteos en el plan.');
    if (sinEx.length) return avisar('No se crearon cíclicos nuevos.');
    return toast([lista.length - sinFis.length ? `${lista.length - sinFis.length} ya contado(s)` : '', conC ? `${conC} ya con cíclico (búscalos en Captura → Todos)` : '', mov ? `${mov} marcado(s) en movimiento: usa “Quitar marcas” si sí se pueden contar` : ''].filter(Boolean).join(' · ') || 'No hay conteos pendientes en este día.', 6000);
  }
  const conCap = cidsConCaptura(), previos = new Map();
  cicsDelPlan().forEach(x => { const k = claveDia(x.fecha, x.skus[0]), a = previos.get(k); if (!a || valorCic(x, conCap) > valorCic(a, conCap)) previos.set(k, x); });
  const cics = [], refs = new Map(), sinInv = [], terminados = [];
  let reusados = 0;
  for (const c0 of pend) {
    const c = Store.get('conteos', c0.id);
    // Si ya había un cíclico de ese producto para ese día, se usa ese en lugar de hacer otro.
    const previo = previos.get(claveDia(c.fecha, c.sku));
    if (previo) {
      const p = { ...previo }; cics.push(p); refs.set(p.id, [c]); reusados++;
      if (p.estado === 'terminado') terminados.push(p);
      continue;
    }
    const todas = filtrarInventario(S.inv.rows, { tipo: 'producto', skus: [c.sku] }, S.rules, cuentaMerma());
    const fuera = mermaFuera();
    const rows = fuera ? todas.filter(r => !S.rules.isMerma(r.ubicacion)) : todas;
    if (!todas.some(r => !S.rules.isMerma(r.ubicacion))) sinInv.push(c.sku);
    const cic = construirCiclico({ tipo: 'producto', criterio: { tipo: 'producto', skus: [c.sku] }, rows, skus: [c.sku], titulo: c.producto || c.sku, fecha: c.fecha, contador: '', ciego: false, includeMerma: cuentaMerma() && !fuera });
    if (fuera) cic.mermaRows = todas.filter(r => S.rules.isMerma(r.ubicacion)).map(slimRow);
    cic.origenPlan = true;
    cics.push(cic); refs.set(cic.id, [c]);
  }
  await guardarCiclicosConPlan(cics, (cic) => refs.get(cic.id));
  for (const p of terminados) await volcarAlPlan(p);
  avisar(`${cics.length - reusados} cíclico(s) creados para ${fechaLarga(pend[0].fecha)}.${reusados ? ` ${reusados} ya existían y se usaron esos.` : ''}${sinInv.length ? ` ${sinInv.length} sin tarimas en el WMS (se capturan como “encontrado”).` : ''}`);
}

// ---- Repetidos y sobrantes: solo se quita lo que nadie ha capturado ----
// Cuál se queda cuando hay varios: terminado, luego con capturas, luego el ligado al plan.
function valorCic(x, conCap) {
  return (x.estado === 'terminado' ? 4 : 0) + (conCap.has(x.id) ? 2 : 0) + ((x.planRefs || []).some(id => Store.get('conteos', id)?.ciclicoId === x.id) ? 1 : 0);
}
function buscarRepetidos() {
  const conCap = cidsConCaptura(), hoy = today(), g = new Map();
  const de = (k) => { let o = g.get(k); if (!o) g.set(k, o = { cics: [], conteos: [] }); return o; };
  cicsDelPlan().forEach(x => de(claveDia(x.fecha, x.skus[0])).cics.push(x));
  Store.all('conteos').forEach(c => { if (c.fecha && c.sku) de(claveDia(c.fecha, c.sku)).conteos.push(c); });
  const out = { cics: [], conteos: [], ligar: [] };
  const libre = (x) => x.estado !== 'terminado' && !conCap.has(x.id);
  for (const { cics, conteos } of g.values()) {
    if (!cics.length && conteos.length < 2) continue;
    cics.sort((a, b) => valorCic(b, conCap) - valorCic(a, conCap) || a.creado - b.creado);
    let queda = cics[0] || null;
    cics.slice(1).filter(libre).forEach(x => out.cics.push({ x, por: 'repetido' }));
    if (queda && libre(queda)) {
      const por = !conteos.length ? 'ya no está en el plan' : queda.fecha >= hoy && S.inv && sinExistencia(queda.skus[0]) ? txtSinEx(sinExistencia(queda.skus[0])) : '';
      if (por) { out.cics.push({ x: queda, por }); queda = null; }
    }
    const valor = (c) => (!vacio(c.fisico) ? 8 : 0) + (queda && c.ciclicoId === queda.id ? 4 : 0) + (c.origen === 'importado' ? 2 : 0) + (c.origen === 'agregado' ? 1 : 0);
    const orden = [...conteos].sort((a, b) => valor(b) - valor(a) || String(a.id).localeCompare(String(b.id)));
    // Un conteo ligado a un cíclico con capturas (o de otro tipo, hecho a mano) no se toca.
    const quitables = orden.slice(1).filter(c => { if (!vacio(c.fisico)) return false; const x = conCic(c) ? Store.get('ciclicos', c.ciclicoId) : null; return !x || x.id === queda?.id || (x.origenPlan && libre(x)); });
    out.conteos.push(...quitables);
    const c = orden[0];
    if (c && queda && vacio(c.fisico) && c.ciclicoId !== queda.id && !(conCic(c) && conCap.has(c.ciclicoId))) out.ligar.push({ c, x: queda });
  }
  return out;
}
function avisoRepetidos() {
  const r = buscarRepetidos();
  if (!r.cics.length && !r.conteos.length) return null;
  return { t: `Hay <b>${[r.cics.length ? `${r.cics.length} cíclico(s)` : '', r.conteos.length ? `${r.conteos.length} conteo(s)` : ''].filter(Boolean).join(' y ')} de más</b>, sin capturar.`, b: `<button class="btn xs" id="btnRepetidos">Revisar</button>` };
}
function panelAvisos(l0) {
  const l = l0.filter(Boolean); if (!l.length) return '';
  return `<details class="avisos" id="avisos" ${S.avisosAbiertos ? 'open' : ''}><summary>${IC('bell')} ${l.length} aviso${l.length > 1 ? 's' : ''}</summary>${l.map(a => `<div class="av"><div class="grow">${a.t}</div>${a.b ? `<div class="av-b">${a.b}</div>` : ''}</div>`).join('')}</details>`;
}
function bindAvisos() { const k = $('#btnCambios'); if (k) k.onclick = () => verCambios(); const d = $('#avisos'); if (d) d.ontoggle = () => { S.avisosAbiertos = d.open; }; }
// Lista de lo que no tiene existencias, por día (nota del plan) o de un solo día.
async function verSinEx(mes, fecha = null) {
  const l = conteosDe(mes).filter(c => !fecha || c.fecha === fecha).map(c => ({ ...c, m: sinExDe(c) })).filter(c => c.m);
  const dias = [...new Set(l.map(c => c.fecha))];
  const puede = porReemplazar(mes, fecha).length > 0;
  const r = await dialog(fecha ? `Sin existencias · ${fechaLarga(fecha)}` : `Sin existencias · ${nombreMes(mes)}`, `<p class="hint" style="margin:0">Quedan marcados solos y cuentan como cumplidos (100%). No se les hace cíclico.</p>
    ${dias.map(f => `${fecha ? '' : `<b>${fechaLarga(f)}</b>`}<div class="hint" style="margin:2px 0 12px">${l.filter(c => c.fecha === f).map(c => { const x = yaReemplazado(c); return `${h(c.sku)} ${h(c.producto)} (${txtSinEx(c.m)})${x ? ` · <b>reemplazado por ${h(x.producto)}</b>` : ''}`; }).join('<br>')}</div>`).join('')}`,
    [...(puede ? [{ label: 'Reemplazar…', value: 'r' }] : []), { label: 'Cerrar', cls: 'pri' }]);
  if (r === 'r') await regenerarPendientes(mes, fecha, true);
}
function bindRepetidos() { const b = $('#btnRepetidos'); if (b) b.onclick = revisarRepetidos; }
async function revisarRepetidos() {
  const r = buscarRepetidos();
  const li = (l) => `<div class="hint" style="margin:4px 0 12px;max-height:30vh;overflow:auto">${l.join('<br>')}</div>`;
  const fila = (f, sku, t, por) => `${h(fechaCorta(f))} · ${h(sku)} ${h(t)}${por ? ` · <b>${h(por)}</b>` : ''}`;
  const ok = await confirmar('Quitar lo que está de más', `<p>Solo se quita lo que nadie ha capturado. De cada repetido se queda uno, y lo contado no se toca.</p>
    ${r.cics.length ? `<b>${r.cics.length} cíclico(s)</b>${li(r.cics.sort((a, b) => a.x.fecha.localeCompare(b.x.fecha)).map(({ x, por }) => fila(x.fecha, x.skus[0], x.titulo, por)))}` : ''}
    ${r.conteos.length ? `<b>${r.conteos.length} conteo(s) repetidos en el plan</b>${li(r.conteos.map(c => fila(c.fecha, c.sku, c.producto, '')))}` : ''}`, 'Quitar', 'danger');
  if (!ok) return;
  await unaVez(async () => {
    const f = buscarRepetidos();   // pudo llegar una captura mientras la ventana estaba abierta
    const vistos = new Set([...r.cics.map(o => o.x.id), ...r.conteos.map(c => c.id)]);
    const cand = f.conteos.filter(c => vistos.has(c.id));
    const cids = [...new Set([...f.cics.filter(o => vistos.has(o.x.id)).map(o => o.x.id), ...cand.map(c => c.ciclicoId).filter(Boolean)])];
    const v = await soloSinCapturar(cids, cand.map(c => c.id));
    if (!v) return toast(SIN_REVISAR, 7000);
    const cics = f.cics.map(o => o.x.id).filter(id => vistos.has(id) && v.cics.has(id)), fuera = new Set(cics);
    const queda = new Set(f.cics.map(o => o.x.id).filter(id => !fuera.has(id)));   // resultó capturado en otro equipo
    const conteos = cand.filter(c => v.conteos.has(c.id) && !queda.has(c.ciclicoId)).map(c => c.id), quitados = new Set(conteos);
    const upd = new Map();
    Store.all('conteos').forEach(c => { if (fuera.has(c.ciclicoId) && !quitados.has(c.id)) upd.set(c.id, { ...c, ciclicoId: null }); });
    const lig = f.ligar.filter(o => !quitados.has(o.c.id) && !fuera.has(o.x.id));
    lig.forEach(({ c, x }) => upd.set(c.id, { ...(upd.get(c.id) || c), ciclicoId: x.id }));
    if (conteos.length) await Store.delMany('conteos', conteos);
    if (upd.size) await Store.putMany('conteos', [...upd.values()]);
    if (lig.length) await Store.putMany('ciclicos', lig.map(({ c, x }) => ({ ...x, planRefs: [c.id] })));
    if (cics.length) await Store.delMany('ciclicos', cics);
    for (const { x } of lig) if (x.estado === 'terminado') await volcarAlPlan(Store.get('ciclicos', x.id));
    toast(`Listo: se quitaron ${cics.length} cíclico(s) y ${conteos.length} conteo(s) de más.`, 4500);
  });
}
// Productos que no venían en el Excel del plan y siguen sin capturar.
function extrasDelDia(lista) {
  const conCap = cidsConCaptura();
  return lista.filter(c => c.origen === 'nuevo' && vacio(c.fisico) && !(conCic(c) && (conCap.has(c.ciclicoId) || Store.get('ciclicos', c.ciclicoId).estado === 'terminado')));
}
async function quitarExtras(lista) {
  const l = extrasDelDia(lista); if (!l.length) return;
  if (!await confirmar('Quitar productos que no venían en tu Excel', `<p>Se quitan de este día ${l.length} producto(s) y sus cíclicos sin capturar. Tu Excel y lo ya contado no se tocan.</p><div class="hint" style="margin:0">${l.map(c => `${h(c.sku)} ${h(c.producto)}`).join('<br>')}</div>`, 'Quitar', 'danger')) return;
  const v = await soloSinCapturar(l.map(c => c.ciclicoId).filter(Boolean), l.map(c => c.id));
  if (!v) return toast(SIN_REVISAR, 7000);
  const q = extrasDelDia(l.map(c => Store.get('conteos', c.id)).filter(Boolean)).filter(c => v.conteos.has(c.id) && (!c.ciclicoId || v.cics.has(c.ciclicoId)));
  const cids = q.filter(c => conCic(c) && Store.get('ciclicos', c.ciclicoId).origenPlan).map(c => c.ciclicoId);
  await Store.delMany('conteos', q.map(c => c.id));
  if (cids.length) await Store.delMany('ciclicos', cids);
  toast(`${q.length} producto(s) quitados de este día.`);
}

// =====================================================================
// CAPTURA — lista y detalle (pensado para celular)
// =====================================================================
const capturasDe = (cid) => Store.all('capturas').filter(c => c.cid === cid);
function progreso(cic) {
  const caps = capturasDe(cic.id);
  const done = new Set(caps.filter(c => !c.extra && c.fisico !== null && c.fisico !== undefined).map(c => c.i));
  return { done: done.size, total: cic.rows.length, extras: caps.filter(c => c.extra).length };
}

// En Captura solo sale lo que está en el plan de su día o lo que se agregó a mano.
function enCaptura() {
  const ligados = new Set(Store.all('conteos').filter(c => c.ciclicoId).map(c => `${c.ciclicoId}|${c.fecha}`));
  const conCap = cidsConCaptura(), out = { ver: [], sueltos: [] };
  Store.all('ciclicos').forEach(c => {
    if (!c.origenPlan || ligados.has(`${c.id}|${c.fecha}`)) out.ver.push(c);
    else if (conCap.has(c.id) || c.estado === 'terminado') out.sueltos.push(c);   // tiene trabajo hecho: se ofrece regresarlo al plan
  });
  return out;
}
// Regresa al plan los cíclicos ya capturados que se quedaron fuera (solo si ese día no tiene otro del mismo producto).
const regresarAlPlan = (l) => unaVez(async () => {
  let n = 0, no = 0;
  for (const x of l) {
    const sku = x.skus[0], del = Store.all('conteos').filter(c => c.fecha === x.fecha && c.sku === sku);
    const c = del.find(k => vacio(k.fisico) && !conCic(k)) || (del.length ? null : conteoAgregado(x.mes, x.fecha, sku, x.titulo));
    if (!c) { no++; continue; }
    await Store.put('conteos', { ...c, ciclicoId: x.id });
    const y = { ...x, planRefs: [c.id] };
    await Store.put('ciclicos', y);
    if (y.estado === 'terminado') await volcarAlPlan(y);
    n++;
  }
  toast(`${n} cíclico(s) agregados al plan.${no ? ` ${no} no, porque ese producto ya tiene su conteo ese día.` : ''}`, 5000);
});

function viewCapturaLista(v) {
  const { ver, sueltos } = enCaptura();
  const all = ver.sort((a, b) => b.fecha.localeCompare(a.fecha) || b.creado - a.creado);
  const hoy = today(), soloHoy = (S.cap.vista || 'hoy') === 'hoy';
  const abiertosTodos = all.filter(c => c.estado !== 'terminado');
  const otrosPend = abiertosTodos.filter(c => c.fecha !== hoy);
  const abiertos = soloHoy ? abiertosTodos.filter(c => c.fecha === hoy) : abiertosTodos;
  const termHoy = (c) => c.fecha === hoy || (c.terminado && new Date(c.terminado).toDateString() === new Date().toDateString());
  const term = all.filter(c => c.estado === 'terminado' && (!soloHoy || c.fecha === hoy)).slice(0, 40);
  const zip = all.filter(c => c.estado === 'terminado' && termHoy(c));
  const sueltosVer = sueltos.filter(c => !soloHoy || c.fecha === hoy);
  const seHoy = Store.all('conteos').filter(c => c.fecha === hoy).map(c => ({ ...c, m: sinExDe(c) })).filter(c => c.m);
  const faltan = S.inv ? Store.all('conteos').filter(c => c.fecha === hoy && vacio(c.fisico) && !conCic(c) && !c.noRealizable && !sinExDe(c)) : [];
  const card = (c) => {
    const p = progreso(c);
    return `<div class="cic" data-id="${c.id}"><div class="row" style="align-items:center"><div class="t1 grow">${h(c.titulo)}</div><span class="badge ${c.tipo === 'posicion' ? 'b-B' : 'b-A'}">${c.tipo === 'posicion' ? 'Rack' : 'Producto'}</span></div>
      <div class="meta">${c.tipo === 'producto' && c.skus?.length === 1 ? h(c.skus[0]) + ' · ' : ''}${fechaLarga(c.fecha)}${c.contador ? ' · ' + h(c.contador) : ''} · ${c.rows.length} tarima(s)${p.extras ? ` · ${p.extras} encontrada(s)` : ''}</div>
      <div class="prog"><i style="width:${p.total ? Math.round(p.done / p.total * 100) : 100}%"></i></div>
      <div class="meta">${p.done}/${p.total} capturadas${c.estado === 'terminado' ? ' · terminado' : ''}</div></div>`;
  };
  v.innerHTML = `
    <div class="row" style="margin-bottom:10px;align-items:center"><h2 class="grow" style="margin:0;font-size:18px">Cíclicos por capturar</h2>
    <div class="seg" id="capVista"><button data-v="hoy" class="${soloHoy ? 'on' : ''}">Hoy</button><button data-v="todos" class="${soloHoy ? '' : 'on'}" ${otrosPend.length ? `title="${otrosPend.length} pendiente(s) de otros días"` : ''}>Todos${otrosPend.length ? ` (${otrosPend.length} más)` : ''}</button></div>
    ${faltan.length ? `<button class="btn pri" id="capFaltan">Crear los ${faltan.length} que faltan</button>` : ''}
    <button class="btn ${faltan.length ? '' : 'pri'}" id="capAdd">${IC('plus')} Agregar producto</button>
    <a class="btn only-pc" href="#nuevo">Nuevo cíclico</a>
    ${zip.length ? `<button class="btn only-pc" id="btnZip">${IC('download')} ZIP de terminados de hoy</button>` : ''}</div>
    ${panelAvisos([
      avisoRepetidos(),
      sueltosVer.length && { t: `<b>${sueltosVer.length} cíclico(s) ya capturados</b> no están en el plan de su día: ${sueltosVer.slice(0, 5).map(c => `${h(c.titulo)} (${fechaCorta(c.fecha)})`).join(', ')}${sueltosVer.length > 5 ? '…' : ''}`, b: `<button class="btn xs" id="capSueltos">Agregar al plan</button>` },
      seHoy.length && { t: `<b>${seHoy.length} producto(s) de hoy sin existencias</b>, sin cíclico.<div class="hint">${listaSinEx(seHoy)}</div>` },
    ])}
    ${abiertos.length ? `<div class="cic-list">${abiertos.map(card).join('')}</div>` : `<div class="card empty"><div class="big">${IC('done')}</div>${soloHoy ? 'No hay cíclicos abiertos para hoy.' : 'No hay cíclicos abiertos.'}<p class="hint">Créalos desde el Plan del día o con “Agregar producto”: lo que agregues aquí también entra al plan de hoy.</p></div>`}
    ${term.length ? `<h3 style="margin:22px 0 10px">Terminados recientes</h3><div class="cic-list">${term.map(card).join('')}</div>` : ''}`;
  $$('.cic', v).forEach(el => el.onclick = () => location.hash = '#captura/' + el.dataset.id);
  $$('#capVista button', v).forEach(b => b.onclick = () => { S.cap.vista = b.dataset.v; render(); });
  bindRepetidos(); bindAvisos();
  $('#capAdd').onclick = () => agregarAlDia(hoy.slice(0, 7), hoy);
  $('#capFaltan') && ($('#capFaltan').onclick = () => crearCiclicosDelDia(faltan));
  $('#capSueltos') && ($('#capSueltos').onclick = () => regresarAlPlan(sueltosVer));
  $('#btnZip') && ($('#btnZip').onclick = () => zipTerminados(zip));
}

function viewCapturaDetalle(v, r) {
  const cic = Store.get('ciclicos', r.id);
  if (!cic) { v.innerHTML = `<div class="card empty"><div class="big">${IC('search')}</div>No encontré ese cíclico (puede estar sincronizándose).<p><a href="#captura">Volver</a></p></div>`; return; }
  const caps = new Map(capturasDe(cic.id).map(c => [c.id, c]));
  const p = progreso(cic);
  const F = S.cap;
  const nf = normText(F.filtro);
  const rows = cic.rows.filter(row => {
    if (nf && !(normText(row.ubicacion).includes(nf) || normText(row.sku).includes(nf) || normText(row.lote).includes(nf) || normText(row.id_qr).includes(nf) || normText(row.descripcion).includes(nf))) return false;
    if (F.soloPend) { const c = caps.get(`${cic.id}__${row.i}`); if (c && c.fisico !== null && c.fisico !== undefined) return false; }
    return true;
  });
  const extras = [...caps.values()].filter(c => c.extra);
  const term = cic.estado === 'terminado';
  v.innerHTML = `
  <div class="cap-head">
    <div class="row" style="align-items:center;gap:8px"><a class="btn ghost" href="#captura" aria-label="Volver">${IC('back')}</a>
      <div class="grow"><div style="font-weight:700;font-size:16px">${h(cic.titulo)}</div>
      <div class="hint" style="margin:0">${fechaLarga(cic.fecha)}${cic.contador ? ' · ' + h(cic.contador) : ''} · ${cic.rows.length} tarima(s)${term ? ' · <b style="color:var(--green)">terminado</b>' : ''}</div></div>
      <div style="text-align:right;font-weight:700" id="progTxt">${p.done}/${p.total}</div></div>
    <div class="prog" style="margin:8px 0"><i id="progBar" style="width:${p.total ? Math.round(p.done / p.total * 100) : 100}%"></i></div>
    <div class="row" style="gap:8px"><input type="search" class="grow" id="capBus" placeholder="Buscar ubicación, SKU, lote o QR" value="${h(F.filtro)}" style="min-width:0">
      <button class="btn" id="btnScan" title="Escanear QR o código">${IC('scan')}</button>
      <label class="chk"><input type="checkbox" id="soloPend" ${F.soloPend ? 'checked' : ''}> Pendientes</label></div>
  </div>
  ${leyendaMerma(cic)}
  ${leyendaMulti(cic)}
  <div id="capRows">${rows.map(row => capRowHtml(cic, row, caps.get(`${cic.id}__${row.i}`))).join('') || (cic.rows.length ? '<p class="hint">Sin renglones con ese filtro.</p>' : '<div class="card empty"><div class="big">' + IC('inbox') + '</div>El sistema no tiene tarimas de este producto fuera de merma y restos.<p class="hint">Si lo encuentras en piso, usa “Agregar producto encontrado”. Si no hay nada, termina el cíclico: contará como 0.</p></div>')}</div>
  ${extras.length ? `<h3>Encontrado en piso (no estaba en el sistema)</h3>${extras.map(x => extraHtml(x)).join('')}` : ''}
  <div class="card" style="margin-top:16px">
    <div class="row">
      <button class="btn" id="btnExtra">${IC('plus')} Agregar producto encontrado</button>
      ${term ? `<button class="btn" id="btnReabrir">Reabrir</button>` : `<button class="btn ok big grow" id="btnTerminar">${IC('check')} Terminar cíclico</button>`}
    </div>
    <div class="row only-pc" style="margin-top:10px">
      <button class="btn pri" id="btnXlsx">${IC('download')} Excel con mi formato</button>
      <button class="btn" id="btnPrint">${IC('printer')} Imprimir hoja llena</button>
      <button class="btn" id="btnPrintCiego">${IC('printer')} Hoja en blanco (conteo en papel)</button>
      <div class="grow"></div>
      <button class="btn danger" id="btnDel">Eliminar cíclico</button>
    </div>
    <p class="hint only-pc">${S.mach ? `Se imprime y descarga con tu formato (${h(S.mach.nombre || '')}).` : 'Se usa el formato base. Para usar el tuyo, súbelo en <a href="#archivos">Archivos y ajustes</a>.'}</p>
  </div>`;

  const bus = $('#capBus');
  bus.oninput = () => { F.filtro = bus.value; clearTimeout(S._busT); S._busT = setTimeout(() => { render(); const b = $('#capBus'); b.focus(); b.setSelectionRange(b.value.length, b.value.length); }, 250); };
  $('#soloPend').onchange = (e) => { F.soloPend = e.target.checked; render(); };
  $('#btnScan').onclick = () => escanear(cic);
  $('#btnExtra').onclick = () => agregarExtra(cic);
  $('#btnTerminar') && ($('#btnTerminar').onclick = () => terminar(cic));
  $('#btnReabrir') && ($('#btnReabrir').onclick = async () => { await Store.put('ciclicos', { ...cic, estado: 'abierto' }); });
  $('#btnXlsx').onclick = () => descargarExcel(cic);
  $('#btnPrint').onclick = () => imprimirCiclico(cic, false);
  $('#btnPrintCiego').onclick = () => imprimirCiclico(cic, true);
  $('#btnDel').onclick = () => eliminarCiclico(cic);
  bindCapRows(cic);
}

// ===== Análisis por lotes (solo vista de Inventarios; no cambia el plan ni su Excel) =====
function exLotesDe(skus) {
  if (!S.exL) return null;
  const set = new Set(skus || []), campo = S.aj.campoExistencia || 'almacen', out = {};
  for (const l in S.exL) for (const m of S.exL[l]) {
    if (!set.has(m.sku)) continue;
    const o = out[m.sku] = out[m.sku] || {};
    o[l] = (o[l] || 0) + num(campo === 'ok' ? m.ok : m.almacen);
  }
  return out;
}
// Compara por lote: primero WMS vs existencias y luego WMS vs físico. Cada lote debe cuadrar exacto.
// Índices por SKU → lote con los archivos de este equipo (WMS sin restos; merma según la regla).
function lotesVivos() {
  if (S._lv && S._lvInv === S.inv && S._lvEx === S.exL && S._lvCampo === S.aj.campoExistencia) return S._lv;
  const wms = new Map(), ex = new Map(), campo = S.aj.campoExistencia || 'almacen';
  const add = (map, sku, l, v) => { let o = map.get(sku); if (!o) map.set(sku, o = {}); o[l] = (o[l] || 0) + v; };
  if (S.inv?.rows && S.rules) for (const r of S.inv.rows) {
    if (!r.sku || S.rules.isRestos(r.ubicacion) || (!cuentaMerma() && S.rules.isMerma(r.ubicacion))) continue;
    add(wms, r.sku, r.lote || '', num(r.cantidad));
  }
  if (S.exL) for (const l in S.exL) for (const m of S.exL[l]) if (m.sku) add(ex, m.sku, l, num(campo === 'ok' ? m.ok : m.almacen));
  S._lv = { wms, ex, hayW: !!S.inv, hayE: !!S.ex }; S._lvInv = S.inv; S._lvEx = S.exL; S._lvCampo = S.aj.campoExistencia;
  return S._lv;
}

// Antes del conteo: WMS vs existencias por lote. Con el cíclico terminado se suma el físico.
function analisisLotes(c) {
  const cic = c.ciclicoId ? Store.get('ciclicos', c.ciclicoId) : null;
  const conFis = !!(cic && cic.estado === 'terminado');
  const m = new Map();
  const g = (l) => { const k = l || '(sin lote)'; let o = m.get(k); if (!o) m.set(k, o = { lote: k, wms: 0, ex: 0, fis: 0, enW: false, enE: false, enF: false }); return o; };
  let hayEx, rows = [];
  if (cic) {
    rows = cic.rows.filter(r => r.sku === c.sku);
    rows.forEach(r => { const o = g(r.lote); o.wms += num(r.cantidad); o.enW = true; });
    mermaDe(cic, c.sku).forEach(r => { const o = g(r.lote); o.wms += num(r.cantidad); o.enW = true; });
    const ex = (cic.exLotes || exLotesDe([c.sku]) || {})[c.sku] || {};
    hayEx = !!(cic.exLotes || S.ex);
    for (const l in ex) { if (!ex[l]) continue; const o = g(l); o.ex += ex[l]; o.enE = true; }
  } else {
    if (!vacio(c.fisico)) return null;   // ya contado sin cíclico: no se recalcula con archivos nuevos
    const lv = lotesVivos();
    if (!lv.hayW && !lv.hayE) return null;
    const w = lv.wms.get(c.sku) || {}, e = lv.ex.get(c.sku) || {};
    for (const l in w) { if (!w[l]) continue; const o = g(l); o.wms += w[l]; o.enW = true; }
    for (const l in e) { if (!e[l]) continue; const o = g(l); o.ex += e[l]; o.enE = true; }
    hayEx = lv.hayE;
    if (!lv.hayW) return null;
  }
  if (conFis) {
    const caps = capturasDe(cic.id);
    rows.forEach(r => { const cp = caps.find(x => x.i === r.i && !x.extra); if (cp && cp.fisico != null) { const o = g(r.lote); o.fis += num(cp.fisico); o.enF = true; } });
    caps.filter(x => x.extra && x.extra.sku === c.sku).forEach(x => { const o = g(x.extra.lote); o.fis += num(x.fisico); o.enF = true; });
    mermaDe(cic, c.sku).forEach(r => { const o = g(r.lote); o.fis += num(r.cantidad); o.enF = true; });   // merma no contada: suma con lo del sistema
  }
  // Lotes compuestos guardados con otro nombre (cíclicos viejos): se juntan por su clave.
  for (const o of [...m.values()]) {
    if (!o.enE || o.enW) continue;
    const par = [...m.values()].filter(x => x !== o && x.enW && !x.enE && claveLote(x.lote) === claveLote(o.lote));
    if (!par.length) continue;
    if (par.length === 1) { par[0].ex += o.ex; par[0].enE = true; par[0].fis += o.fis; par[0].enF = par[0].enF || o.enF; m.delete(o.lote); continue; }
    // Varios lotes del WMS con los mismos 5 dígitos (distinta fecha): se comparan juntos.
    const u = { lote: par.map(x => x.lote).join(' + '), wms: 0, ex: o.ex, fis: o.fis, enW: true, enE: true, enF: o.enF };
    par.forEach(x => { u.wms += x.wms; u.fis += x.fis; u.enF = u.enF || x.enF; m.delete(x.lote); });
    m.delete(o.lote); m.set(u.lote, u);
  }
  if (!m.size) return null;
  const lotes = [...m.values()].sort((a, b) => String(a.lote).localeCompare(String(b.lote)));
  const eq = (a, b) => Math.abs(a - b) < 0.005;
  lotes.forEach(o => {
    o.okWE = !hayEx || eq(o.wms, o.ex); o.okWF = !conFis || eq(o.wms, o.fis);
    o.estado = o.okWE && o.okWF ? 'Correcto'
      : !o.enW && o.enF ? 'Solo en piso'
      : !o.enW && o.enE ? 'Solo en existencias'
      : o.enW && hayEx && !o.enE ? 'Solo en WMS'
      : !o.okWE ? (o.okWF ? 'WMS ≠ existencias' : 'WMS ≠ existencias y físico') : 'WMS ≠ físico';
  });
  lotes.sort((x, y) => (x.estado === 'Correcto') - (y.estado === 'Correcto'));  // los que están mal, primero
  const t = lotes.reduce((s, o) => ({ wms: s.wms + o.wms, ex: s.ex + o.ex, fis: s.fis + o.fis }), { wms: 0, ex: 0, fis: 0 });
  const malos = lotes.filter(o => o.estado !== 'Correcto');
  const totalesOk = (!hayEx || eq(t.wms, t.ex)) && (!conFis || eq(t.wms, t.fis));
  return { lotes, t, hayEx, conFis, malos: malos.length, posibleAjuste: malos.length > 0 && totalesOk, cic };
}
function celdaLotes(c) {
  const a = analisisLotes(c);
  if (!a) return '<span class="muted">—</span>';
  if (!a.malos) return `<span class="lote-ok">${IC('check')} CORRECTO</span> <button class="btn xs" data-a="revLotes">Revisar</button>`;
  return `<span class="lote-bad">Diferencia en ${a.malos} lote${a.malos > 1 ? 's' : ''}${a.posibleAjuste ? ' <i>(posible ajuste)</i>' : ''}</span> <button class="btn xs" data-a="revLotes">Revisar</button>`;
}
function verLotes(c) {
  const a = analisisLotes(c); if (!a) return;
  const f = (v) => fmt(v, 2), d = (v) => Math.abs(v) < 0.005 ? '0' : (v > 0 ? '+' : '') + fmt(v, 2);
  const body = `<p style="margin:0"><b>${h(c.sku)}</b> · ${h(c.producto || '')}<br><span class="hint">${fechaLarga(c.fecha)} · ${a.cic ? `cíclico "${h(a.cic.titulo)}"` : 'sin cíclico todavía'} · ${h(nomCampo())}</span></p>
    ${a.conFis ? '' : '<p class="hint" style="margin:0">Aún sin conteo físico: se compara WMS contra existencias. El físico se suma al terminar el cíclico.</p>'}
    ${a.malos ? `<div class="msg ${a.posibleAjuste ? 'info' : 'warn'}">${a.malos} lote(s) con diferencia.${a.posibleAjuste ? ' Los totales sí cuadran: <b>posible ajuste</b> (por ejemplo, movimiento de merma entre lotes).' : ''}</div>` : '<div class="msg info">Todos los lotes cuadran exacto.</div>'}
    ${a.hayEx ? '' : '<p class="hint">Sin archivo de existencias (o al crear el cíclico): solo se compara WMS contra físico.</p>'}
    <div class="tbl-wrap"><table class="t lotes"><thead><tr><th>Lote</th><th>WMS</th><th>Existencias</th><th>Físico</th><th>WMS − Exist.</th><th>Físico − WMS</th><th>Estado</th></tr></thead><tbody>
    ${a.lotes.map(o => `<tr class="${o.estado === 'Correcto' ? '' : 'bad'}"><td>${h(o.lote)}</td><td class="num">${f(o.wms)}</td><td class="num">${a.hayEx ? f(o.ex) : '—'}</td><td class="num">${a.conFis ? f(o.fis) : '—'}</td>
      <td class="num ${o.okWE ? '' : 'neg'}">${a.hayEx ? d(o.wms - o.ex) : '—'}</td><td class="num ${o.okWF ? '' : 'neg'}">${a.conFis ? d(o.fis - o.wms) : '—'}</td><td>${o.estado === 'Correcto' ? `<span class="lote-ok">${IC('check')} Correcto</span>` : `<b class="lote-bad">${h(o.estado)}</b>`}</td></tr>`).join('')}
    <tr class="tot"><td>Total</td><td class="num">${f(a.t.wms)}</td><td class="num">${a.hayEx ? f(a.t.ex) : '—'}</td><td class="num">${a.conFis ? f(a.t.fis) : '—'}</td><td class="num">${a.hayEx ? d(a.t.wms - a.t.ex) : '—'}</td><td class="num">${a.conFis ? d(a.t.fis - a.t.wms) : '—'}</td><td></td></tr>
    </tbody></table></div>`;
  dialog('Comparativa por lote', body, [{ label: 'Cerrar', cls: 'pri' }]);
  $('#dlg').classList.add('wide');
  $('#dlg').addEventListener('close', () => $('#dlg').classList.remove('wide'), { once: true });
}

function leyendaMerma(cic) {
  if (!cuentaMerma()) return '';
  const m = (cic.merma && (cic.merma.wms !== null || cic.merma.ex !== null)) ? cic.merma : resumenMerma(cic.skus);
  if (!m) return '';
  const f = (v) => v === null ? '—' : h(fmt(v, 2));
  let estado = '';
  if (m.wms !== null && m.ex !== null) {
    const d = num(m.wms) - num(m.ex);
    estado = Math.abs(d) < 0.005 ? `<b class="ok-t">${IC('check')} Coinciden</b>` : `<b class="bad-t">No coinciden (dif. ${d > 0 ? '+' : ''}${h(fmt(d, 2))})</b>`;
  }
  return `<div class="merma-leg"><span class="lbl">MERMA</span> WMS = <b>${f(m.wms)}</b> · Existencias = <b>${f(m.ex)}</b> ${estado ? '· ' + estado : ''}${cic.mermaRows?.length ? `<div class="hint" style="margin:2px 0 0">No vas a la merma: sus ${cic.mermaRows.length} tarima(s) (${h(fmt(cic.mermaRows.reduce((s, r) => s + num(r.cantidad), 0), 2))}) se suman al total con la cantidad del sistema.</div>` : cic.includeMerma ? '' : '<div class="hint" style="margin:2px 0 0">Este cíclico no incluye las posiciones de merma.</div>'}</div>`;
}

// Posiciones de rack (sin merma, recibo ni tránsito) con 3 o más tarimas en el cíclico: se marcan en naranja.
function multiPos(cic) {
  if (cic._multi && cic._multiN === cic.rows.length) return cic._multi;
  const n = new Map();
  cic.rows.forEach(r => { const u = String(r.ubicacion || '').trim().toUpperCase(); if (!u || /RECIBO|TRANSITO|TRÁNSITO/.test(u) || (S.rules && S.rules.isMerma(u))) return; n.set(u, (n.get(u) || 0) + 1); });
  const m = new Map([...n].filter(([, k]) => k >= 3));
  Object.defineProperty(cic, '_multi', { value: m, enumerable: false, configurable: true, writable: true });
  Object.defineProperty(cic, '_multiN', { value: cic.rows.length, enumerable: false, configurable: true, writable: true });
  return m;
}
function leyendaMulti(cic) {
  const m = multiPos(cic); if (!m.size) return '';
  const l = [...m].sort((a, b) => b[1] - a[1]);
  return `<div class="multi-leg">${IC('alert')}<div><b>${l.length} posición(es) con 3 o más tarimas.</b> Están marcadas en naranja: ${l.slice(0, 6).map(([u, k]) => `${h(u)} (${k})`).join(', ')}${l.length > 6 ? '…' : ''}</div></div>`;
}

function capRowHtml(cic, row, cap) {
  const has = cap && cap.fisico !== null && cap.fisico !== undefined;
  const nPos = multiPos(cic).get(String(row.ubicacion || '').trim().toUpperCase()) || 0;
  const unSku = (cic.skus || []).length === 1;
  const sys = row.cantidad;
  // Tres estados: coincide (palomita), no está (X, físico 0) y diferente (advertencia, se escribe la cantidad)
  const est = !has ? '' : cap.estado || (cap.ok === true || (cap.ok === undefined && sys !== null && num(cap.fisico) === num(sys)) ? 'ok' : num(cap.fisico) === 0 ? 'no' : 'dif');
  const ok = est === 'ok', no = est === 'no', dif = est === 'dif', bad = no || dif;
  const open = cap && cap._open;
  return `<div class="cap-row ${ok ? 'done' : ''} ${no ? 'miss' : ''} ${dif ? 'diff' : ''} ${has ? 'has' : ''} ${nPos ? 'multi' : ''}" data-i="${row.i}">
    <div class="qr"><span class="lbl">ID QR</span><b>${h(row.id_qr || '—')}</b></div>
    <div class="row" style="align-items:baseline;gap:8px;margin-top:2px"><span class="lbl">POSICIÓN</span><div class="ub grow">${h(row.ubicacion || 'Sin posición')}</div><span class="sku">#${row.i + 1}</span></div>
    ${nPos ? `<div class="multi-tag">${IC('alert')} ${nPos} tarimas en esta posición</div>` : ''}
    ${unSku ? '' : `<div class="desc">${h(row.descripcion)}</div>`}
    <div class="sku">${unSku ? '' : `SKU <b>${h(row.sku)}</b> · `}Lote <b>${h(row.lote || '—')}</b></div>
    <div class="cap-act">
      <div class="qty"><span class="lbl">CANTIDAD</span><b>${sys === null ? '—' : h(fmt(sys, 2))}</b></div>
      <button class="ck ok ${ok ? 'on' : ''}" data-a="ok" aria-label="Coincide" title="Coincide">${IC('check')}</button>
      <button class="ck warn ${dif ? 'on' : ''}" data-a="dif" aria-label="Es diferente" title="Algo es diferente: escribe la cantidad">${IC('alert')}</button>
      <button class="ck no ${no ? 'on' : ''}" data-a="no" aria-label="No está" title="No está (cuenta 0)">${IC('x')}</button>
    </div>
    ${has ? `<div class="cap-sum ${bad ? 'bad' : 'good'}">
      <div class="grow"><span class="lbl">${no ? 'NO ESTÁ' : dif ? 'DIFERENTE · CONTADO' : 'COINCIDE · CONTADO'}</span> <b class="cnt">${h(fmt(cap.fisico, 2))}</b>${bad && sys !== null ? ` <span class="dif">(${num(cap.fisico) - num(sys) > 0 ? '+' : ''}${h(fmt(num(cap.fisico) - num(sys), 2))})</span>` : ''}
      ${cap.obs ? `<div class="sum-obs">${h(cap.obs)}</div>` : ''}</div>
      <button class="btn sm" data-a="edit">${IC('pencil')} Editar</button></div>` : ''}
    <div class="cap-com" ${open ? '' : 'hidden'}>
      <div class="lbl">CANTIDAD QUE VES</div>
      <div class="stepper"><button class="btn" data-s="-1">−</button><input class="fis" type="number" inputmode="decimal" value="${has ? cap.fisico : (sys ?? '')}" aria-label="Cantidad encontrada"><button class="btn" data-s="1">+</button><button class="btn" data-s="0">0</button></div>
      <div class="hint" style="margin:4px 0 0">La cantidad del sistema (${sys === null ? '—' : h(fmt(sys, 2))}) no se modifica; solo se guarda lo que contaste.</div>
      <div class="lbl" style="margin-top:10px">COMENTARIOS</div>
      <textarea class="obs" rows="2" placeholder="¿Qué encontraste? Ej. caja dañada, faltan 5">${h(cap?.obs || '')}</textarea>
      <div class="row" style="margin-top:8px"><span class="saved grow"></span><button class="btn ghost" data-a="cancel">Cancelar</button><button class="btn pri" data-a="guardar">Guardar</button></div>
    </div>
  </div>`;
}
function extraHtml(x) {
  return `<div class="cap-row done" data-x="${h(x.id)}">${x.extra.id_qr ? `<div class="qr"><span class="lbl">ID QR</span><b>${h(x.extra.id_qr)}</b></div>` : ''}<div class="row"><div class="ub grow">${h(x.extra.ubicacion || 'Sin ubicación')}</div><button class="btn sm" data-a="edx" aria-label="Editar">${IC('pencil')} Editar</button><button class="btn ghost" data-a="delx" aria-label="Eliminar">${IC('trash')}</button></div>
    <div class="desc">${h(x.extra.descripcion || '')}</div><div class="sku">${h(x.extra.sku)} · Lote <b>${h(x.extra.lote || '—')}</b> · Físico <b>${fmt(x.fisico, 2)}</b>${x.obs ? ' · ' + h(x.obs) : ''}</div></div>`;
}

function bindCapRows(cic) {
  $$('#capRows .cap-row[data-i]').forEach(el => bindCard(cic, el));
  $$('[data-x] [data-a=delx]').forEach(b => b.onclick = async () => { await Store.del('capturas', b.closest('[data-x]').dataset.x); });
  $$('[data-x] [data-a=edx]').forEach(b => b.onclick = () => { const c = Store.get('capturas', b.closest('[data-x]').dataset.x); if (c) agregarExtra(cic, '', c); });
}
function bindCard(cic, el) {
  {
    // i es el número de la tarima, no su lugar en la lista (al quitar la merma la lista se recorre)
    const i = +el.dataset.i, row = cic.rows.find(r => r.i === i);
    if (!row) return;
    const com = $('.cap-com', el), fis = $('.fis', el), obs = $('.obs', el), saved = $('.saved', el);
    const id = `${cic.id}__${i}`;
    const write = async (patch) => {
      const prev = Store.get('capturas', id) || {};
      await mutePut('capturas', { ...prev, id, cid: cic.id, i, obs: obs.value.trim(), por: Store.status().user?.name || '', fecha: today(), ...patch });
      updProg(cic);
      const cur = Store.get('ciclicos', cic.id);
      if (cur && cur.estado === 'terminado') await volcarAlPlan(cur);   // si ya estaba terminado, el plan se actualiza
    };
    const next = () => { const n = el.nextElementSibling; if (n && n.classList.contains('cap-row')) n.scrollIntoView({ behavior: 'smooth', block: 'center' }); };
    const repaint = () => { const c = Store.get('capturas', id); el.outerHTML = capRowHtml(cic, row, c); bindCapRows1(cic, i); setTimeout(soltarRender, 0); };
    $('[data-a=ok]', el).onclick = async () => {
      await write({ ok: true, estado: 'ok', fisico: row.cantidad ?? 0 });
      repaint(); next();
    };
    const abrir = () => { com.hidden = false; fis.focus(); fis.select(); };
    // X = no está: se guarda 0 sin escribir nada
    $('[data-a=no]', el).onclick = async () => {
      await write({ ok: false, estado: 'no', fisico: 0 });
      repaint(); next();
    };
    // advertencia = algo es diferente: se abre para escribir la cantidad que se ve
    $('[data-a=dif]', el).onclick = () => { const c = Store.get('capturas', id); fis.value = c && c.fisico != null && c.estado === 'dif' ? c.fisico : (row.cantidad ?? ''); abrir(); };
    const ed = $('[data-a=edit]', el);
    if (ed) ed.onclick = () => { const c = Store.get('capturas', id); if (c && c.fisico != null) fis.value = c.fisico; abrir(); };
    $('[data-a=cancel]', el).onclick = () => { com.hidden = true; repaint(); };
    $$('[data-s]', el).forEach(b => b.onclick = () => {
      const d = +b.dataset.s;
      fis.value = d === 0 ? 0 : Math.max(0, num(fis.value) + d);
    });
    $('[data-a=guardar]', el).onclick = async () => {
      const v = numOrNull(fis.value);
      if (v === null) return toast('Escribe la cantidad que ves.');
      const coincide = row.cantidad !== null && v === num(row.cantidad);
      await write({ ok: coincide, estado: coincide ? 'ok' : v === 0 ? 'no' : 'dif', fisico: v });
      saved.textContent = 'Guardado';
      repaint(); next();
    };
    let t = null;
    const guardarObs = async () => { clearTimeout(t); t = null; const prev = Store.get('capturas', id); if ((prev?.obs || '') === obs.value.trim()) return; await write({ fisico: prev?.fisico ?? null, ok: prev?.ok }); saved.textContent = 'Comentario guardado'; };
    obs.oninput = () => { clearTimeout(t); t = setTimeout(guardarObs, 800); };
    obs.onblur = () => { if (t) guardarObs(); };
    fis.onkeydown = (e) => { if (e.key === 'Enter') { e.preventDefault(); $('[data-a=guardar]', el).click(); } };
  }
}
function bindCapRows1(cic, i) {
  const el = $(`#capRows .cap-row[data-i="${i}"]`); if (el) bindCard(cic, el);
}
function updProg(cic) {
  const p = progreso(cic);
  const t = $('#progTxt'), b = $('#progBar');
  if (t) t.textContent = `${p.done}/${p.total}`;
  if (b) b.style.width = (p.total ? Math.round(p.done / p.total * 100) : 100) + '%';
}
// Cambios que llegan de otro dispositivo mientras se captura: se actualizan sin perder el foco.
function patchCapturas(ids) {
  const cic = Store.get('ciclicos', route().id); if (!cic) return;
  let needFull = false;
  for (const id of ids) {
    const c = Store.all('capturas', true).find(x => x.id === id);
    if (!c || c.cid !== cic.id) continue;
    if (c.extra || c._del) { needFull = true; continue; }
    const el = $(`#capRows .cap-row[data-i="${c.i}"]`);
    if (!el || el.contains(document.activeElement) || !$('.cap-com', el).hidden) continue;   // la estás editando: se respeta
    const row = cic.rows.find(r => r.i === c.i); if (!row) continue;
    el.outerHTML = capRowHtml(cic, row, c); bindCapRows1(cic, c.i);
  }
  updProg(cic);
  if (needFull && !document.activeElement?.matches('input,textarea')) render();
}

// Busca un QR en el inventario WMS de este equipo o en cualquier cíclico guardado.
function buscarQR(qr) {
  if (!qr) return null;
  if (S.inv?.rows) { const r = S.inv.rows.find(x => String(x.id_qr || '').trim() === qr); if (r) return { sku: r.sku, descripcion: r.descripcion, lote: r.lote, ubicacion: r.ubicacion }; }
  for (const c of Store.all('ciclicos')) { const r = c.rows.find(x => x.id_qr === qr); if (r) return r; }
  return null;
}

// Un QR se cuenta una sola vez por cíclico: en su tarjeta, como encontrado o como merma (que se suma sola).
function qrRepetido(cic, qr, propio = null) {
  if (!qr) return '';
  if (cic.rows.some(r => r.id_qr === qr)) return 'Ese QR ya está en este cíclico; captúralo en su tarjeta.';
  if ((cic.mermaRows || []).some(r => r.id_qr === qr)) return 'Ese QR es de merma y ya se suma solo al total.';
  if (capturasDe(cic.id).some(c => c.extra && c.id !== propio && c.extra.id_qr === qr)) return 'Ese QR ya lo agregaste como encontrado; usa Editar en su tarjeta.';
  return '';
}
async function agregarExtra(cic, qrInicial = '', editar = null) {
  // Productos posibles: primero los del cíclico, luego el resto del catálogo.
  const propios = new Map(cic.rows.map(r => [r.sku, r.descripcion]));
  (cic.skus || []).forEach(s0 => { if (!propios.has(s0)) propios.set(s0, (planDe(cic.mes)?.catalogo || []).find(c => c.sku === s0)?.producto || ''); });
  const otros = new Map();
  (planDe(cic.mes)?.catalogo || []).forEach(c => { if (!propios.has(c.sku)) otros.set(c.sku, c.producto); });
  if (S.inv) skuOptions().forEach(o => { if (!propios.has(o.sku) && !otros.has(o.sku)) otros.set(o.sku, o.desc); });
  if (editar?.extra?.sku && !propios.has(editar.extra.sku) && !otros.has(editar.extra.sku)) otros.set(editar.extra.sku, editar.extra.descripcion || '');
  const todos = new Map([...propios, ...otros]);
  const fijo = cic.tipo === 'producto' && propios.size === 1 ? [...propios.keys()][0] : null;
  const prodHtml = fijo
    ? `<div class="field">Producto<div class="fixed-prod"><b>${h(fijo)}</b> · ${h(propios.get(fijo) || '')}</div></div>`
    : `<label class="field">Producto<select id="xS"><option value="">Elige el producto…</option>
        <optgroup label="En este cíclico">${[...propios].map(([k, d]) => `<option value="${h(k)}">${h(k)} · ${h(d)}</option>`).join('')}</optgroup>
        ${otros.size ? `<optgroup label="Otros productos">${[...otros].sort((a, b) => a[0].localeCompare(b[0])).map(([k, d]) => `<option value="${h(k)}">${h(k)} · ${h(d)}</option>`).join('')}</optgroup>` : ''}
      </select></label>`;
  const body = `<p class="hint" style="margin:0">Tarima que encontraste físicamente y no aparece en la lista.</p>
    <label class="field">ID QR<div class="row" style="gap:6px;flex-wrap:nowrap"><input type="text" id="xQR" class="grow" value="${h(qrInicial)}" placeholder="Escanea o escribe el QR" style="min-width:0"><button class="btn" id="xScan" type="button" title="Escanear QR">${IC('scan')}</button></div></label>
    <div class="hint" id="xInfo" style="margin:0"></div>
    ${prodHtml}
    <label class="field">Posición<input type="text" id="xU" autocapitalize="characters" placeholder="P01SE…"></label>
    <label class="field">Lote<input type="text" id="xL" autocapitalize="characters"></label>
    <label class="field">Cantidad física<input type="number" inputmode="decimal" id="xQ"></label>
    <label class="field">Observación<input type="text" id="xO"></label>`;
  const p = dialog(editar ? 'Editar producto encontrado' : 'Agregar producto encontrado', body, [{ label: 'Cancelar' }, {
    label: 'Guardar', cls: 'pri', onClick: async (d) => {
      const sku = fijo || $('#xS', d).value, q = numOrNull($('#xQ', d).value);
      if (!sku || q === null) { toast(fijo ? 'Escribe la cantidad.' : 'Elige el producto y escribe la cantidad.'); return false; }
      const rep = qrRepetido(cic, $('#xQR', d).value.trim(), editar?.id);
      if (rep) { toast(rep, 5000); return false; }
      await Store.put('capturas', { ...(editar || {}), id: editar ? editar.id : `${cic.id}__x${uid()}`, cid: cic.id, i: null, fisico: q, obs: $('#xO', d).value.trim(), extra: { id_qr: $('#xQR', d).value.trim(), sku, descripcion: todos.get(sku) || editar?.extra?.descripcion || '', lote: $('#xL', d).value.trim().toUpperCase(), ubicacion: $('#xU', d).value.trim().toUpperCase() }, por: Store.status().user?.name || editar?.por || '', fecha: editar?.fecha || today() });
      const cur = Store.get('ciclicos', cic.id);
      if (cur && cur.estado === 'terminado') await volcarAlPlan(cur);   // si ya estaba terminado, el plan se actualiza
    },
  }]);
  const d = $('#dlg');
  if (editar) {
    const x = editar.extra || {};
    $('#xQR', d).value = x.id_qr || ''; $('#xU', d).value = x.ubicacion || ''; $('#xL', d).value = x.lote || '';
    $('#xQ', d).value = editar.fisico ?? ''; $('#xO', d).value = editar.obs || '';
    if (!fijo && $('#xS', d)) $('#xS', d).value = x.sku || '';
  }
  const aplicarQR = () => {
    const qr = $('#xQR', d).value.trim(); const info = $('#xInfo', d);
    if (!qr) { info.textContent = ''; return; }
    const rep = qrRepetido(cic, qr, editar?.id);
    if (rep) { info.innerHTML = `<span style="color:var(--amber)">${rep}</span>`; return; }
    const r = buscarQR(qr);
    if (!r) { info.textContent = 'QR nuevo: no está en el inventario.'; return; }
    info.innerHTML = `Encontrado en el sistema: <b>${h(r.sku)}</b> · ${h(r.descripcion || '')}`;
    if (!fijo && todos.has(r.sku)) $('#xS', d).value = r.sku;
    if (fijo && r.sku !== fijo) info.innerHTML += ' <span style="color:var(--amber)">(es otro producto)</span>';
    if (!$('#xU', d).value && r.ubicacion) $('#xU', d).value = r.ubicacion;
    if (!$('#xL', d).value && r.lote) $('#xL', d).value = r.lote;
  };
  $('#xQR', d).onchange = aplicarQR;
  $('#xScan', d).onclick = async () => { const v = await leerCodigo('Apunta al QR de la tarima.'); if (v) { $('#xQR', d).value = v; aplicarQR(); $('#xQ', d).focus(); } };
  if (qrInicial) aplicarQR();
  await p;
}

async function terminar(cic) {
  const p = progreso(cic);
  const falt = p.total - p.done;
  const ok = await confirmar('Terminar cíclico', falt
    ? `<p>Hay <b>${falt}</b> tarima(s) sin capturar. Se tomarán como <b>no encontradas (0)</b> para el resultado del plan.</p><p>Puedes reabrir el cíclico después si hace falta.</p>`
    : '<p>Todas las tarimas están capturadas. ¿Terminar?</p>', 'Terminar', 'ok');
  if (!ok) return;
  await Store.put('ciclicos', { ...cic, estado: 'terminado', terminado: Date.now() });
  await volcarAlPlan(cic);
  toast('Cíclico terminado.' + (cic.planRefs?.length ? ' Resultado enviado al plan.' : ''));
  location.hash = '#captura';
}

// Escribe en el plan: WMS = suma del sistema; Físico = suma capturada (incluye encontrados).
async function volcarAlPlan(cic) {
  if (!cic.planRefs?.length) return;
  const caps = capturasDe(cic.id);
  const upd = [];
  for (const ref of cic.planRefs) {
    const c = Store.get('conteos', ref); if (!c) continue;
    const rows = cic.rows.filter(r => r.sku === c.sku);
    const merma = mermaDe(cic, c.sku).reduce((s, r) => s + num(r.cantidad), 0);
    const wms = rows.reduce((s, r) => s + num(r.cantidad), 0) + merma;
    let fis = merma;
    rows.forEach(r => { const cp = caps.find(x => x.i === r.i && !x.extra); fis += cp ? num(cp.fisico) : 0; });
    caps.filter(x => x.extra && x.extra.sku === c.sku).forEach(x => fis += num(x.fisico));
    const obs = caps.filter(x => x.obs && (x.extra ? x.extra.sku === c.sku : rows.some(r => r.i === x.i))).map(x => x.obs).join(' | ');
    const a = S.ex ? autoDe(c.sku) : autoDia(c.sku, c.fecha);
    const fr = c.fechaReal || today();
    const base = { ...c, obs: c.obs || obs };
    upd.push({ ...c, wms, alm: a.alm !== null ? a.alm : (c.alm ?? null), fisico: fis, fechaReal: fr, obs: notaRealizado(base, fr) });
  }
  if (upd.length) await Store.putMany('conteos', upd);
}

async function eliminarCiclico(cic) {
  const ok = await confirmar('Eliminar cíclico', `<p>Se elimina “${h(cic.titulo)}” y sus capturas. Los conteos del plan ligados quedan como pendientes (si no tenían resultado). Si lo agregaste tú, también sale del plan.</p>`, 'Eliminar', 'danger');
  if (!ok) return;
  await Store.delMany('capturas', capturasDe(cic.id).map(c => c.id));
  const refs = (cic.planRefs || []).map(id => Store.get('conteos', id)).filter(c => c && c.ciclicoId === cic.id).map(c => ({ ...c, ciclicoId: null }));
  // Lo que agregaste tú y no se contó sale también del plan; lo programado se queda pendiente.
  const mios = refs.filter(c => ['agregado', 'reemplazo'].includes(c.origen) && !c.adelantado && vacio(c.fisico)), quedan = refs.filter(c => !mios.includes(c));
  if (mios.length) await Store.delMany('conteos', mios.map(c => c.id));
  if (quedan.length) await Store.putMany('conteos', quedan);
  await Store.del('ciclicos', cic.id);
  location.hash = '#captura';
}

// ---- escaneo de QR / código de barras (Chrome en Android) ----
// Abre la cámara en una ventana propia y regresa el texto del QR / código (o null).
function leerCodigo(texto = 'Apunta al QR de la tarima o a la etiqueta de la ubicación.') {
  return new Promise(async (resolve) => {
    if (!('BarcodeDetector' in window)) { toast('Este navegador no puede escanear con la cámara (usa Chrome en Android). Escribe el código a mano.', 4500); return resolve(null); }
    let stream;
    try { stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment' } }); }
    catch (e) { toast('No se pudo abrir la cámara: ' + e.message); return resolve(null); }
    const det = new BarcodeDetector();
    const d = document.createElement('dialog');
    d.innerHTML = `<div class="dh">Escanear</div><div class="db"><div class="scan-box"><video class="scan" autoplay playsinline muted></video><i class="mira"></i></div><p class="hint">${h(texto)} Pon el QR dentro del cuadro; si hay varios, se toma el del centro.</p></div><div class="df"><button class="btn">Cerrar</button></div>`;
    document.body.appendChild(d);
    let alive = true, val = null, previo = null, veces = 0;
    const fin = () => { if (!alive) return; alive = false; stream.getTracks().forEach(t => t.stop()); if (d.open) d.close(); d.remove(); resolve(val); };
    $('button', d).onclick = fin; d.onclose = fin;
    const video = $('video', d); video.srcObject = stream;
    d.showModal();
    const loop = async () => {
      if (!alive) return;
      try {
        const codes = await det.detect(video);
        if (codes.length) {
          // con varias etiquetas a la vista se toma la más cercana al centro de la cámara
          const cx = video.videoWidth / 2, cy = video.videoHeight / 2;
          const dist = (c) => { const b = c.boundingBox || { x: 0, y: 0, width: 0, height: 0 }; return Math.hypot(b.x + b.width / 2 - cx, b.y + b.height / 2 - cy); };
          const mejor = codes.slice().sort((a, b) => dist(a) - dist(b))[0];
          const v = String(mejor.rawValue || '').trim();
          // se acepta solo si sale igual 3 lecturas seguidas (evita que brinque a una etiqueta vecina)
          if (v && v === previo) veces++; else { previo = v; veces = 1; }
          if (v && veces >= 3) { val = v; return fin(); }
        } else { previo = null; veces = 0; }
      } catch (e) { /* sigue */ }
      requestAnimationFrame(loop);
    };
    video.onloadedmetadata = loop;
  });
}

async function escanear(cic) {
  const val = await leerCodigo();
  if (!val) return;
  const row = cic.rows.find(r => r.id_qr === val) || cic.rows.find(r => r.ubicacion === val.toUpperCase());
  if (row) {
    S.cap.filtro = row.id_qr === val ? val : row.ubicacion; render();
    toast('Leí: ' + val, 2500);
    setTimeout(() => { const el = $(`#capRows .cap-row[data-i="${row.i}"]`); el?.scrollIntoView({ block: 'center' }); }, 50);
  } else {
    S.cap.filtro = ''; render();
    if (await confirmar('Código no está en este cíclico', `<p>El QR <b>${h(val)}</b> no está en la lista.</p><p>¿Lo agregas como producto encontrado?</p>`, 'Agregar producto')) agregarExtra(cic, val);
  }
}

// =====================================================================
// IMPRESIÓN Y EXCEL
// =====================================================================
function datosCiclico(cic) {
  const caps = capturasDe(cic.id);
  const byI = new Map(caps.filter(c => !c.extra).map(c => [c.i, c]));
  // Con "Excluir merma" tampoco salen las tarimas de merma que ya estaban en el cíclico (aunque se hayan capturado).
  const sinMerma = mermaFuera() && (cic.origenPlan || !cic.includeMerma) && S.rules;
  const det = cic.rows.filter(r => !(sinMerma && S.rules.isMerma(r.ubicacion))).map(r => ({ ...r, fisico: byI.get(r.i)?.fisico ?? null, obs: byI.get(r.i)?.obs || '' }));
  caps.filter(c => c.extra).forEach(c => det.push({ id_qr: c.extra.id_qr || '', sku: c.extra.sku, descripcion: c.extra.descripcion, cantidad: null, lote: c.extra.lote, ubicacion: c.extra.ubicacion, fisico: c.fisico, obs: ('Encontrado, no estaba en sistema. ' + (c.obs || '')).trim(), extra: true }));
  // La merma excluida no sale en ningún formato (solo suma en el plan).
  return det;
}

function imprimirCiclico(cic, enBlanco) { imprimirVarios([cic], enBlanco); }
function imprimirVarios(cics, enBlanco) {
  if (S.mach?.buf) {
    toast('Preparando la impresión con tu formato…');
    return (async () => { try { const bufs = []; for (const c of cics) bufs.push((await machoteXlsx(c, { enBlanco })).buffer); await imprimirConFormato(bufs); } catch (e) { console.error(e); toast('No se pudo usar tu formato: ' + e.message, 5000); } })();
  }
  const logo = S.aj.logo ? `<img src="${S.aj.logo}">` : '';
  $('#print').innerHTML = cics.map((cic, idx) => {
    const det = datosCiclico(cic).filter(d => !(enBlanco && d.merma));
    const ciego = enBlanco;
    const porLote = new Map();
    det.forEach(d => { if (!d.lote) return; const x = porLote.get(d.lote) || { wms: 0, fis: 0 }; x.wms += num(d.cantidad); x.fis += num(d.fisico); porLote.set(d.lote, x); });
    const lotes = (cic.lotes || []).map(l => ({ ...l, ...(porLote.get(l.l) || { wms: 0, fis: 0 }) }));
    porLote.forEach((x, l) => { if (!lotes.some(y => y.l === l)) lotes.push({ l, e: 0, ...x }); });
    const tot = (k) => lotes.reduce((s, x) => s + num(x[k]), 0);
    return `<div class="${idx < cics.length - 1 ? 'pb' : ''}">
      <div class="ph">${logo}<div><h1>CONTEO CÍCLICO — ${h(cic.titulo)}</h1><div>${cic.tipo === 'posicion' ? 'Por posición' : 'Por producto'}${cic.ciego ? ' · conteo ciego' : ''}</div></div></div>
      <div class="meta"><div>Fecha de conteo: <span>${h(fechaLarga(cic.fecha))}</span></div><div>Contador: <span>${h(cic.contador || '')}</span></div><div>Hora inicio / fin: <span>&nbsp;</span></div></div>
      <div class="grid"><table><thead><tr><th>#</th><th>Id QR</th><th>Clave</th><th>Descripción</th><th>Cantidad</th><th>Lote</th><th>Ubicación</th><th>Físico</th>${ciego ? '' : '<th>Dif.</th>'}<th>Observaciones</th></tr></thead><tbody>
      ${det.filter(d => !(ciego && d.extra)).map((d, i) => `<tr><td>${i + 1}</td><td>${h(d.id_qr)}</td><td>${h(d.sku)}</td><td>${h(d.descripcion)}</td><td class="n">${d.cantidad ?? ''}</td><td>${h(d.lote)}</td><td>${h(d.ubicacion)}</td><td class="n">${ciego ? '' : (d.fisico ?? '')}</td>${ciego ? '' : `<td class="n">${d.fisico === null || d.cantidad === null ? '' : fmt(num(d.fisico) - num(d.cantidad), 2)}</td>`}<td>${ciego ? '' : h(d.obs)}</td></tr>`).join('')}
      ${ciego ? Array.from({ length: 5 }, () => `<tr><td>&nbsp;</td><td></td><td></td><td></td><td></td><td></td><td></td><td></td></tr>`).join('') : `<tr><td colspan="4"><b>TOTAL</b></td><td class="n"><b>${fmt(det.reduce((s, d) => s + num(d.cantidad), 0), 2)}</b></td><td></td><td></td><td class="n"><b>${fmt(det.reduce((s, d) => s + num(d.fisico), 0), 2)}</b></td><td></td><td></td></tr>`}
      </tbody></table>
      ${ciego ? '' : `<table><thead><tr><th>Lote</th><th>Existencia</th><th>WMS</th><th>Físico</th><th>Dif.</th></tr></thead><tbody>
        ${lotes.map(x => `<tr><td>${h(x.l)}</td><td class="n">${fmt(x.e, 2)}</td><td class="n">${fmt(x.wms, 2)}</td><td class="n">${fmt(x.fis, 2)}</td><td class="n">${fmt(x.fis - x.e, 2)}</td></tr>`).join('')}
        <tr><td><b>TOTALES</b></td><td class="n"><b>${fmt(tot('e'), 2)}</b></td><td class="n"><b>${fmt(tot('wms'), 2)}</b></td><td class="n"><b>${fmt(tot('fis'), 2)}</b></td><td class="n"><b>${fmt(tot('fis') - tot('e'), 2)}</b></td></tr></tbody></table>`}
      </div>
      <div class="firmas"><div>Firma contador</div><div>Firma de revisión</div></div></div>`;
  }).join('');
  setTimeout(() => window.print(), 50);
}

function imprimirConteoCiegoDia(lista0) {
  const lista = lista0.filter(c => !sinExDe(c));   // sin existencias: no hay nada que contar
  if (!lista.length) return toast('Los productos de este día no tienen existencias.');
  if (S.mach?.buf) {
    // con el formato subido: una hoja con todos los productos del día, con la cantidad del WMS
    return (async () => {
      try {
        const { generateCiclico } = await import('./excel.js');
        const det = [];
        lista.forEach(c => {
          const rows = S.inv ? filtrarInventario(S.inv.rows, { tipo: 'producto', skus: [c.sku] }, S.rules, cuentaMerma() && !mermaFuera()) : [];
          if (!rows.length) det.push({ sku: c.sku, descripcion: c.producto, cantidad: null });
          rows.forEach(r => det.push({ id_qr: r.id_qr || '', sku: c.sku, descripcion: c.producto, cantidad: r.cantidad === '' || r.cantidad == null ? null : num(r.cantidad), lote: r.lote || '', ubicacion: r.ubicacion || '' }));
        });
        const f = lista[0] ? new Date(lista[0].fecha + 'T00:00:00') : new Date();
        const { buffer } = await generateCiclico(await formatoBuf(), 'Conteo ciego', det, [], [], f, '');
        await imprimirConFormato([buffer]);
      } catch (e) { console.error(e); toast('No se pudo usar tu formato: ' + e.message, 5000); }
    })();
  }
  const logo = S.aj.logo ? `<img src="${S.aj.logo}">` : '';
  let n = 0;
  const filas = lista.map(c => {
    const rows = S.inv ? filtrarInventario(S.inv.rows, { tipo: 'producto', skus: [c.sku] }, S.rules, cuentaMerma() && !mermaFuera()) : [];
    const base = (r) => `<tr><td>${++n}</td><td>${h(c.sku)}</td><td>${h(c.producto)}</td><td>${c.clase}</td><td>${h(r?.ubicacion || '')}</td><td>${h(r?.lote || '')}</td><td class="n">${r && r.cantidad !== '' && r.cantidad != null ? h(fmt(num(r.cantidad), 2)) : ''}</td><td></td><td></td></tr>`;
    return rows.length ? rows.map(base).join('') : base(null);
  }).join('');
  $('#print').innerHTML = `<div class="ph">${logo}<div><h1>HOJA DE CONTEO CÍCLICO — CONTEO CIEGO</h1><div>Anota lo que encuentres en Cantidad contada.</div></div></div>
    <div class="meta"><div>Fecha: <span>${lista[0] ? h(fechaLarga(lista[0].fecha)) : ''}</span></div><div>SKU a contar: <span>${lista.length}</span></div><div>Contador: <span>&nbsp;</span></div><div>Hora inicio / fin: <span>&nbsp;</span></div></div>
    <table><thead><tr><th>#</th><th>Código</th><th>Producto</th><th>Clase</th><th>Ubicación</th><th>Lote</th><th>Cantidad WMS</th><th>Cantidad contada</th><th>Observaciones</th></tr></thead><tbody>${filas}</tbody></table>
    <div class="firmas"><div>Firma contador</div><div>Firma Mesa de Control</div></div>`;
  setTimeout(() => window.print(), 50);
}

// Formato del cíclico: el que se subió en Ajustes; si no hay, el formato base de la app.
async function formatoBuf() {
  if (S.mach?.buf) return S.mach.buf;
  if (!S._fmtBase) { const r = await fetch('plantillas/ciclico-base.xlsx'); if (!r.ok) throw new Error('No se encontró el formato base'); S._fmtBase = await r.arrayBuffer(); }
  return S._fmtBase;
}
async function machoteXlsx(cic, { enBlanco = false } = {}) {
  const { generateCiclico } = await import('./excel.js');
  let det = datosCiclico(cic);
  if (enBlanco) det = det.filter(d => !d.extra && !d.merma).map(d => ({ ...d, fisico: null, obs: '' }));
  const loteRows = (cic.lotes || []).map(x => [x.l, x.e]);
  const mermaRows = (cic.mermaLotes || []).map(x => [x.l, x.e]);
  return generateCiclico(await formatoBuf(), cic.titulo, det, loteRows, mermaRows, new Date(cic.fecha + 'T00:00:00'), cic.contador);
}
// Imprime una o varias hojas con el formato subido (solo columnas A a I).
async function imprimirConFormato(buffers) {
  const { hojaHtml } = await import('./excel.js');
  const hojas = [];
  for (const b of buffers) hojas.push(await hojaHtml(b));
  const ANCHO = 740; // ancho útil de una hoja carta vertical
  let pg = document.getElementById('pgFmt');
  if (!pg) { pg = document.createElement('style'); pg.id = 'pgFmt'; document.head.appendChild(pg); }
  pg.textContent = '@media print{@page{size:letter portrait;margin:8mm}}';
  window.addEventListener('afterprint', () => { pg.textContent = ''; }, { once: true });
  $('#print').innerHTML = hojas.map((x, i) => `<div class="xpage ${i < hojas.length - 1 ? 'pb' : ''}" style="zoom:${Math.min(1, ANCHO / x.ancho).toFixed(3)}">${x.html}</div>`).join('');
  setTimeout(() => window.print(), 80);
}
const safeName = (s) => (String(s).replace(/[^\w\-. ]+/g, '_').trim().slice(0, 80) || 'ciclico');
async function descargarExcel(cic) {
  try {
    const { buffer, warnings } = await machoteXlsx(cic);
    saveAs(new Blob([buffer]), `CICLICO_${safeName(cic.titulo)}_${cic.fecha}.xlsx`);
    if (warnings.length) toast(warnings.join(' '), 5000);
  } catch (e) { toast('Error al generar: ' + e.message, 5000); console.error(e); }
}
async function zipTerminados(cics) {
  if (!cics.length) return toast('No hay cíclicos terminados hoy.');
  const zip = new JSZip();
  for (const c of cics) { const { buffer } = await machoteXlsx(c); zip.file(`CICLICO_${safeName(c.titulo)}_${c.fecha}.xlsx`, buffer); }
  saveAs(await zip.generateAsync({ type: 'blob' }), `ciclicos_${today()}.zip`);
}

// =====================================================================
// ARCHIVOS Y AJUSTES
// =====================================================================
function viewArchivos(v) {
  const A = S.aj, st = Store.status();
  const f = (o) => o ? `<span style="color:var(--green)">${IC('check')} ${h(o.nombre)} · ${new Date(o.fecha).toLocaleString('es-MX', { dateStyle: 'short', timeStyle: 'short' })}${o.por ? ' · ' + h(o.por) : ''}${o.resumen ? ' · ' + h(o.resumen) : ''}</span>` : 'No cargado';
  v.innerHTML = `
  <div class="card"><h2>Archivos</h2>
    <p class="hint">Se leen en tu navegador y se comparten comprimidos con tus otros equipos y con las cuentas autorizadas (en tu Firebase privado, no en GitHub). Basta con cargarlos en un equipo; los demás los reciben solos al sincronizar. <b>El WMS, las existencias y el Kardex se quitan solos al terminar el día</b>; lo contado y el plan se conservan. Vuelve a cargarlos cuando cambien: el plan detecta productos nuevos solo.</p>
    <div class="tbl-wrap" style="max-height:none"><table class="t"><tbody>
      <tr><td><b>Inventario WMS</b><div class="hint" style="margin:0">Id QR, SKU, Descripción, Cantidad, Lote, Posición</div></td><td>${f(S.inv)}</td><td><input type="file" accept=".xlsx" data-k="inventario"></td></tr>
      <tr><td><b>Existencias base</b><div class="hint" style="margin:0">Columnas 1, 2 y 3 (SKU, Producto, Lote) + Existencia en almacén y Existencia OK</div></td><td>${f(S.ex)}${S.ex?.columnas ? `<div class="hint" style="margin:2px 0 0">Almacén: ${h(S.ex.columnas.almacen)} · OK: ${h(S.ex.columnas.ok)}</div>` : ''}</td><td><input type="file" accept=".xlsx" data-k="existencias"></td></tr>
      <tr><td><b>Kardex del mes pasado</b><div class="hint" style="margin:0">Hoja de salidas: Fecha Movimiento, Código, Piezas, tarimas. De aquí sale la rotación para generar el plan del mes.</div></td><td>${f(S.kar)}</td><td><input type="file" accept=".xlsx,.xlsm" data-k="kardex"></td></tr>
      <tr><td><b>Cargas y descargas del día</b><div class="hint" style="margin:0">Destino, Cantidad, SKU, Producto. Todo lo que venga aquí (cualquier color o cantidad) se marca en el plan de hoy como en movimiento. Se valida por SKU y por nombre de producto.</div></td><td>${f(S.mov)}</td><td><input type="file" accept=".xlsx,.xls" data-k="movimientos"></td></tr>
      <tr><td><b>Formato de cíclico</b><div class="hint" style="margin:0">Se usa para imprimir y descargar todos los cíclicos y conteos (solo se imprimen las columnas A a I). Si no subes uno, se usa el formato base.</div></td><td>${S.mach ? f(S.mach) : '<span class="muted">Formato base</span>'}${S.mach ? ` <button class="btn xs ghost" id="btnQuitarFmt">${IC('x')} Usar el formato base</button>` : ''}</td><td><input type="file" accept=".xlsx" data-k="machote"></td></tr>
    </tbody></table></div><div id="fileMsg">${S._fileMsg || ''}</div></div>

  <div class="card"><h2>Tu logo</h2><p class="hint">Aparece arriba en la app y en las hojas impresas. Se sincroniza con tu celular.</p>
    <div class="row" style="align-items:center">${A.logo ? `<img src="${A.logo}" style="height:56px;max-width:220px;object-fit:contain;border:1px solid var(--line);border-radius:8px;padding:4px">` : `<span class="brandmark" style="border:1px solid var(--line);border-radius:10px;padding:6px 10px">${marca(44)}</span><span class="hint" style="margin:0">Se usa tu marca. Si subes otro logo, se muestra ese.</span>`}
    <input type="file" accept="image/*" id="logoIn">${A.logo ? '<button class="btn danger" id="logoDel">Quitar</button>' : ''}</div></div>

  <div class="card"><h2>Sincronización</h2>
    ${Store.cloudConfigured ? (st.user ? `<p>Conectada como <b>${h(st.user.email)}</b>. Todo lo que captures en el celular aparece aquí en segundos.</p><button class="btn" id="btnOut">Cerrar sesión</button>` : `<p>Firebase está configurado. Inicia sesión con Google para sincronizar.</p><button class="btn pri" id="btnIn">Iniciar sesión con Google</button>`)
      : `<p class="msg warn">Firebase todavía no está configurado: los datos se guardan solo en este navegador. Sigue <b>LEEME-firebase.md</b> (10 minutos, gratis).</p>`}
  </div>

  <div class="card"><h2>Ajustes</h2><p class="hint">Versión ${VERSION_APP} de la app.</p>
    <h3>Rango de merma a excluir</h3>
    <div class="row">${['rack', 'posDesde', 'posHasta', 'nivelDesde', 'nivelHasta'].map(k => `<label class="field">${{ rack: 'Rack', posDesde: 'Posición desde', posHasta: 'hasta', nivelDesde: 'Nivel desde', nivelHasta: 'hasta' }[k]}<input class="sm" type="number" data-m="${k}" value="${A.merma[k]}"></label>`).join('')}
      <label class="field grow">Ubicaciones exactas de merma<input type="text" id="mExact" value="${h((A.merma.exactas || []).join(', '))}"></label></div>
    <h3>Tu nombre</h3>
    <div class="row"><label class="field grow">Se muestra arriba (si inicias sesión con Google se usa el de tu cuenta)<input type="text" id="aNombre" value="${h(A.nombre || '')}" placeholder="Ej. Abigail"></label></div>
    <h3>Existencia que se usa por defecto</h3>
    <p class="hint">Del archivo de existencias se toma esta columna para el plan (ABC) y para la tabla de lotes del cíclico. Con <b>Existencia en almacén</b> la merma se cuenta (y en la captura ves la merma del WMS contra la de existencias). Con <b>Existencia OK</b> la merma no se cuenta.</p>
    <div class="row" style="gap:18px">
      <label class="chk"><input type="radio" name="aCampo" value="almacen" ${A.campoExistencia !== 'ok' ? 'checked' : ''}> Existencia en almacén</label>
      <label class="chk"><input type="radio" name="aCampo" value="ok" ${A.campoExistencia === 'ok' ? 'checked' : ''}> Existencia OK</label>
    </div>
    <label class="chk" id="aExclMWrap" style="margin-top:10px${A.campoExistencia === 'ok' ? ';opacity:.5' : ''}"><input type="checkbox" id="aExclM" ${A.excluirMermaCaptura ? 'checked' : ''} ${A.campoExistencia === 'ok' ? 'disabled' : ''}> <b>Excluir merma en capturas</b></label>
    <p class="hint" style="margin-top:4px">Solo con Existencia en almacén. Las tarimas de merma no salen para contar en los cíclicos del día, pero sí suman al total (con la cantidad del sistema) y arriba de la captura sigue la leyenda de merma WMS contra existencias.</p>
    <h3>Comparar diferencias entre</h3>
    <p class="hint">Con esto se calculan Dif., % Exact., el estatus y la exactitud del Plan (también en el Excel del plan).</p>
    <div class="row" style="gap:18px">
      <label class="chk"><input type="radio" name="aDif" value="alm" ${A.difBase !== 'wms' ? 'checked' : ''}> ${h(nomCampo())} vs físico</label>
      <label class="chk"><input type="radio" name="aDif" value="wms" ${A.difBase === 'wms' ? 'checked' : ''}> Exist. WMS vs físico</label>
    </div>
    <h3>Clasificación ABC</h3>
    <div class="tbl-wrap" style="max-height:none"><table class="t"><thead><tr><th>Clase</th><th>Corte % acumulado</th><th>Conteos por mes</th><th>Tolerancia</th></tr></thead><tbody>
      ${['A', 'B', 'C'].map(c => `<tr><td><span class="badge b-${c}">${c}</span></td><td><input class="n" type="number" step="0.01" data-abc="${c}.corte" value="${A.abc[c].corte}"></td><td><input class="n" type="number" data-abc="${c}.conteos" value="${A.abc[c].conteos}"></td><td><input class="n" type="number" step="0.001" data-abc="${c}.tolerancia" value="${A.abc[c].tolerancia}"></td></tr>`).join('')}
    </tbody></table></div>
    <h3>Días festivos</h3>
    <p class="hint">Se cuenta de lunes a viernes. Los festivos oficiales ya vienen marcados y la app no les pone cíclicos (tu Excel se respeta tal cual); quita la palomita si ese día sí trabajan.</p>
    <div class="row" style="gap:6px 18px">${[0, 1].flatMap(n => festivosMx(new Date().getFullYear() + n)).filter(f => f.fecha >= today()).map(f => `<label class="chk"><input type="checkbox" data-fest="${f.fecha}" ${(A.festivosNo || []).includes(f.fecha) ? '' : 'checked'}> ${h(fechaLarga(f.fecha))} ${f.fecha.slice(0, 4)} · ${h(f.nombre)}</label>`).join('')}</div>
    <div class="row" style="margin-top:12px">
      <label class="field">Tope de cíclicos por día<input class="sm" type="number" min="1" id="aMax" value="${maxDia()}"></label>
      <label class="chk"><input type="checkbox" id="aSab" ${A.sabados ? 'checked' : ''}> Contar también sábados</label>
    </div>
    <div class="row" style="margin-top:12px">
      <label class="field grow">Otros días que no trabajan (AAAA-MM-DD, separados por coma)<input type="text" id="aFest" value="${h((A.festivos || []).filter(f => !festivosMx(+f.slice(0, 4)).some(o => o.fecha === f)).join(', '))}"></label>
      <label class="field grow">Contadores<input type="text" id="aCont" value="${h((A.contadores || []).join(', '))}"></label>
    </div>
    <div class="row" style="margin-top:14px"><button class="btn pri" id="btnSaveAj">Guardar ajustes</button></div>
  </div>
  <div class="card danger-zone"><h2>${IC('alert')} Empezar de cero</h2>
    <p class="hint">Borra <b>todos</b> los planes, conteos, cíclicos y capturas, en todos los equipos y cuentas. Se conservan los ajustes, tu logo y los archivos cargados (WMS, existencias y formato). No se puede deshacer: si quieres guardar algo, exporta antes el plan a Excel.</p>
    <div class="row"><button class="btn danger" id="btnFormatear">${IC('trash')} Formatear todo</button></div>
  </div>`;

  $$('input[type=file][data-k]', v).forEach(inp => inp.onchange = () => { const f = inp.files[0]; inp.value = ''; cargarArchivo(inp.dataset.k, f); });   // vaciarlo deja volver a cargar un archivo con el mismo nombre
  $('#logoIn').onchange = (e) => cargarLogo(e.target.files[0]);
  $('#logoDel') && ($('#logoDel').onclick = () => Store.put('ajustes', { ...S.aj, id: 'main', logo: null }));
  $('#btnQuitarFmt') && ($('#btnQuitarFmt').onclick = async () => {
    if (!await confirmar('Formato de cíclico', '<p>Se dejará de usar tu formato y se volverá al formato base, en todos los equipos.</p>', 'Usar el formato base')) return;
    S.mach = null; await Store.quitarFile('machote'); render(); toast('Se usará el formato base.');
  });
  $('#btnFormatear').onclick = () => formatearTodo();
  $$('input[name=aCampo]', v).forEach(r => r.onchange = () => { const ok = $('input[name=aCampo]:checked').value === 'ok'; $('#aExclM').disabled = ok; $('#aExclMWrap').style.opacity = ok ? .5 : 1; });
  $('#btnIn') && ($('#btnIn').onclick = () => Store.signIn().catch(e => toast(e.message, 5000)));
  $('#btnOut') && ($('#btnOut').onclick = () => Store.signOut());
  $('#btnSaveAj').onclick = async () => {
    const a = structuredClone(S.aj); a.id = 'main';
    $$('[data-m]', v).forEach(i => a.merma[i.dataset.m] = +i.value);
    a.merma.exactas = $('#mExact').value.split(',').map(s => s.trim().toUpperCase()).filter(Boolean);
    $$('[data-abc]', v).forEach(i => { const [c, k] = i.dataset.abc.split('.'); a.abc[c][k] = +i.value; });
    a.sabados = $('#aSab').checked;
    a.maxDia = Math.max(1, Math.round(num($('#aMax').value)) || 12);
    a.nombre = $('#aNombre').value.trim();
    a.campoExistencia = ($('input[name=aCampo]:checked') || {}).value || 'almacen';
    a.excluirMermaCaptura = $('#aExclM').checked;
    a.difBase = ($('input[name=aDif]:checked') || {}).value || 'alm';
    a.festivos = $('#aFest').value.split(',').map(s => s.trim()).filter(s => /^\d{4}-\d{2}-\d{2}$/.test(s));
    const vistos = $$('[data-fest]', v), no = new Set(a.festivosNo || []);
    vistos.forEach(i => i.checked ? no.delete(i.dataset.fest) : no.add(i.dataset.fest));
    a.festivosNo = [...no];
    a.contadores = $('#aCont').value.split(',').map(s => s.trim()).filter(Boolean);
    await Store.put('ajustes', a);
    loadAjustes(); aplicarCampoExistencia(); recomputeCatalogo(); pintarUsuario();
    await guardarFoto();
    const nM = await refrescarMermaCiclicos();
    if (nM) toast(`${nM} cíclico(s) abiertos se ajustaron a la regla de merma.`, 4500);
    toast('Ajustes guardados.');
  };
}

// Borra planes, conteos, cíclicos y capturas (se sincroniza: queda en cero en todos los equipos).
async function formatearTodo() {
  const n = { planes: Store.all('planes').length, conteos: Store.all('conteos').length, ciclicos: Store.all('ciclicos').length, capturas: Store.all('capturas').length };
  const total = n.planes + n.conteos + n.ciclicos + n.capturas;
  if (!total) return toast('No hay nada que borrar: ya está en cero.');
  const r = await dialog('Formatear todo', `<p>Se borrarán <b>${n.planes}</b> plan(es), <b>${n.conteos}</b> conteo(s), <b>${n.ciclicos}</b> cíclico(s) y <b>${n.capturas}</b> captura(s), en todos los equipos y cuentas.</p>
    <p>Se conservan los ajustes, el logo y los archivos cargados. <b>No se puede deshacer.</b></p>
    <label class="field">Para confirmar escribe <b>BORRAR</b><input type="text" id="fmtConf" autocomplete="off"></label>`,
    [{ label: 'Cancelar', value: false }, { label: 'Borrar todo', cls: 'danger', value: true, onClick: () => { if ($('#fmtConf').value.trim().toUpperCase() !== 'BORRAR') { toast('Escribe BORRAR para confirmar.'); return false; } } }]);
  if (!r) return;
  for (const col of ['capturas', 'ciclicos', 'conteos', 'planes']) {
    const ids = Store.all(col).map(d => d.id);
    if (ids.length) await Store.delMany(col, ids);
  }
  S.dia = null; S.mes = monthKey(); S.planBus = ''; S.diaQ = '';
  toast(`Listo: se borraron ${total} registros. Todo empieza de cero.`, 5000);
  location.hash = '#plan'; render();
}

async function cargarArchivo(k, file) {
  if (!file) return;
  const msg = $('#fileMsg'); S._fileMsg = '';
  msg.innerHTML = `<div class="msg info">Leyendo ${h(file.name)}…</div>`;
  try {
    if (!window.ExcelJS) throw new Error('No cargó la librería de Excel');
    const X = await import('./excel.js');
    const buf = await X.readFileAsArrayBuffer(file);
    const antes = valoresHoy();
    const meta = { nombre: file.name, fecha: Date.now(), por: S.aj.nombre || Store.status().user?.name || '' };
    if (k === 'inventario') {
      const rows = await X.readInventarioWorkbook(buf);
      S.inv = { ...meta, rows, resumen: `${rows.length} renglones` };
      await Store.setFile('inventario', S.inv);
      aplicarCampoExistencia();
    } else if (k === 'existencias') {
      const r = await X.readExistenciasWorkbook(buf);
      S.ex = { ...meta, lotes: r.lotes, columnas: r.columnas, hoja: r.hoja, hastaDia: r.hastaDia, noCuadra: r.noCuadra, resumen: `hoja "${r.hoja}" · ${Object.keys(r.lotes).length} lotes${r.hastaDia ? ` · movimientos hasta el ${fDMA(r.hastaDia)}` : ''}` };
      aplicarCampoExistencia();
      await Store.setFile('existencias', S.ex);
    } else if (k === 'kardex') {
      const r = await X.readKardexWorkbook(buf);
      const rot = {};
      r.salidas.forEach(x => { const o = rot[claveSku(x.sku)] = rot[claveSku(x.sku)] || { tar: 0, pz: 0, mov: 0 }; o.tar += x.tarimas; o.pz += x.piezas; o.mov++; });
      S.kar = { ...meta, rot, desde: r.desde, hasta: r.hasta, resumen: `${r.salidas.length} salidas de ${Object.keys(rot).length} SKU${r.desde ? `, del ${fDMA(r.desde)} al ${fDMA(r.hasta)}` : ''}` };
      await Store.setFile('kardex', S.kar);
    } else if (k === 'movimientos') {
      const r = await X.readMovimientosWorkbook(buf);
      S.mov = { ...meta, dia: today(), rows: r.rows, resumen: `${mapaMov(r.rows).size} SKU en movimiento` };
      await Store.setFile('movimientos', S.mov);
      const a = await aplicarMovimientos(today(), file.name);
      const enDia = Store.all('conteos').filter(c => c.fecha === today() && c.noRealizable);
      render();
      $('#fileMsg').innerHTML = `<div class="msg ok">${h(file.name)} cargado (${r.rows.length} renglones). ${a.dia ? `En el plan de hoy quedaron <b>${a.total}</b> producto(s) como <b>No realizable (en movimiento)</b>${enDia.length ? ': ' + enDia.map(c => h(c.sku)).join(', ') : ''}. <a href="#plan">Ver en Plan</a>` : 'Hoy no hay conteos en el plan; se aplicará solo cuando los haya.'}</div>`;
      return;
    } else {
      S.mach = { ...meta, buf, resumen: 'listo' };
      await Store.setFile('machote', S.mach);
    }
    recomputeCatalogo();
    const cam = DIARIOS.includes(k) && faltaHoy() ? juntarCambios(antes) : null;
    await guardarFoto(cam && cam.nuevos.length ? JSON.stringify(cam.todo) : undefined);
    if (k === 'kardex' && !S.inv && !S.ex && cam?.nuevos.length) await Store.put('archivos', { ...(Store.get('archivos', 'dia-' + today()) || { id: 'dia-' + today() }), cambios: JSON.stringify(cam.todo) });
    await anotarSinEx();
    render();
    const mal = k === 'existencias' ? S.ex.noCuadra || [] : [];
    const plan = planDe(monthKey());
    const { nuevos } = nuevosVsPlan(plan, conteosDe(monthKey()));
    $('#fileMsg').innerHTML = `<div class="msg ok">${h(file.name)} cargado.${k === 'existencias' ? ` ${h(S.ex.resumen)}.` : ''}${mal.length ? ` <b>Ojo:</b> en ${mal.length} producto(s) los lotes no suman lo mismo que TOTALES: ${mal.slice(0, 5).map(h).join(', ')}.` : ''}${nuevos.length ? ` <b>${nuevos.length} producto(s) nuevo(s)</b> no están en el plan del mes: <a href="#plan">revisar en Plan</a>.` : ''}</div>`;
    S._fileMsg = $('#fileMsg')?.innerHTML || '';   // que no se borre si la pantalla se vuelve a pintar
    if (cam?.nuevos.length) verCambios(file.name);
  } catch (e) {
    console.error(e);
    msg.innerHTML = `<div class="msg err">No pude leer ${h(file.name)}: ${h(e.message)}</div>`;
  }
}

function cargarLogo(file) {
  if (!file) return;
  const img = new Image();
  const rd = new FileReader();
  rd.onload = () => { img.src = rd.result; };
  img.onload = async () => {
    // se reduce a 400 px de alto máx. para que sincronice rápido
    const scale = Math.min(1, 400 / img.height, 1200 / img.width);
    const c = document.createElement('canvas'); c.width = Math.round(img.width * scale); c.height = Math.round(img.height * scale);
    c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
    const data = file.type === 'image/svg+xml' && file.size < 200000 ? rd.result : c.toDataURL('image/png');
    await Store.put('ajustes', { ...S.aj, id: 'main', logo: data });
    toast('Logo guardado.');
  };
  rd.readAsDataURL(file);
}

boot().catch(e => { console.error(e); $('#view').innerHTML = `<div class="msg err">Error al iniciar: ${h(e.message)}</div>`; });
