// =====================================================================
// core.js — Reglas de negocio (sin interfaz): merma/restos, filtros,
// lotes, clasificación ABC, generación y re-generación del plan mensual.
// =====================================================================

export function normText(s) {
  if (s === null || s === undefined) return '';
  return String(s).trim().normalize('NFKD').replace(/[̀-ͯ]/g, '').toLowerCase();
}
export function escapeHtml(s) {
  if (s === null || s === undefined) return '';
  return String(s).replace(/[&<>"']/g, m => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[m]));
}
export const num = (v) => { const n = typeof v === 'number' ? v : parseFloat(String(v).replace(/,/g, '')); return Number.isFinite(n) ? n : 0; };
export const fmt = (n, d = 0) => (Number(n) || 0).toLocaleString('es-MX', { maximumFractionDigits: d, minimumFractionDigits: 0 });
export const pct = (n) => (n === null || n === undefined || !Number.isFinite(n)) ? '—' : (n * 100).toLocaleString('es-MX', { maximumFractionDigits: 1 }) + '%';
export const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 7);

// ---------------- Fechas (siempre en hora local, formato YYYY-MM-DD) ----------------
const pad = (n) => String(n).padStart(2, '0');
export const isoDate = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
export const today = () => isoDate(new Date());
export const parseIso = (s) => { const [y, m, d] = s.split('-').map(Number); return new Date(y, m - 1, d); };
export const monthKey = (d = new Date()) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}`;
const DOW = ['Dom', 'Lun', 'Mar', 'Mié', 'Jue', 'Vie', 'Sáb'];
const MES = ['enero', 'febrero', 'marzo', 'abril', 'mayo', 'junio', 'julio', 'agosto', 'septiembre', 'octubre', 'noviembre', 'diciembre'];
export const fechaCorta = (iso) => { const d = parseIso(iso); return `${DOW[d.getDay()]} ${d.getDate()}`; };
export const fechaLarga = (iso) => { const d = parseIso(iso); return `${DOW[d.getDay()]} ${d.getDate()} de ${MES[d.getMonth()]}`; };
export const nombreMes = (mk) => { const [y, m] = mk.split('-').map(Number); return `${MES[m - 1]} ${y}`; };

// Descansos obligatorios de México (Ley Federal del Trabajo, art. 74). No incluye jornadas electorales.
export function festivosMx(y) {
  const lunes = (m, n) => { const d = new Date(y, m - 1, 1); d.setDate(1 + (8 - d.getDay()) % 7 + (n - 1) * 7); return isoDate(d); };
  const l = [[`${y}-01-01`, 'Año Nuevo'], [lunes(2, 1), 'Constitución'], [lunes(3, 3), 'Benito Juárez'], [`${y}-05-01`, 'Día del Trabajo'], [`${y}-09-16`, 'Independencia'],
    [lunes(11, 3), 'Revolución'], [`${y}-12-25`, 'Navidad']];
  if ((y - 2024) % 6 === 0) l.push([`${y}-10-01`, 'Cambio de gobierno federal']);
  return l.map(([fecha, nombre]) => ({ fecha, nombre })).sort((a, b) => a.fecha.localeCompare(b.fecha));
}

// Días hábiles (lunes a viernes, o lunes a sábado) del mes, a partir de `desde`, sin festivos.
export function diasHabiles(mes, { desde = null, sabados = false, festivos = [] } = {}) {
  const [y, m] = mes.split('-').map(Number);
  const fest = new Set(festivos);
  const out = [];
  for (let d = new Date(y, m - 1, 1); d.getMonth() === m - 1; d.setDate(d.getDate() + 1)) {
    const dow = d.getDay();
    if (dow === 0 || (dow === 6 && !sabados)) continue;
    const iso = isoDate(d);
    if (fest.has(iso)) continue;
    if (desde && iso < desde) continue;
    out.push(iso);
  }
  return out;
}

// ---------------- Ajustes por defecto ----------------
export const DEFAULT_AJUSTES = {
  id: 'main',
  logo: null,                 // dataURL del logo de Abigail
  nombreApp: 'Sistema de Inventarios',
  merma: { rack: 11, posDesde: 1, posHasta: 14, nivelDesde: 1, nivelHasta: 5, exactas: ['P01SEMR01'] },
  ubicacionPrefijo: 'P01SE',
  abc: {
    A: { corte: 0.80, conteos: 4, tolerancia: 0 },
    B: { corte: 0.95, conteos: 2, tolerancia: 0.005 },
    C: { corte: 1.00, conteos: 1, tolerancia: 0.01 },
  },
  sabados: false,
  maxDia: 12,                 // máximo de cíclicos por día al generar el plan
  festivos: [],               // además de los oficiales, que ya vienen puestos (festivosMx)
  festivosNo: [],             // oficiales que sí se trabajan
  contadores: [],
  causas: ['Sin diferencia (conteo exacto)', 'Error de captura en WMS', 'Producto mal ubicado', 'Resto sin licencia', 'Salida no registrada', 'Merma o daño no reportado', 'Pendiente de investigar', 'Error de captura en Existencias', 'Otro'],
  responsables: ['Mesa de Control', 'Inventarios', 'Almacén', 'Devoluciones', 'Embarques', 'Planeación'],
  ciegoPorDefecto: false,
  difBase: 'alm',               // diferencia: 'alm' = existencia (almacén u OK) vs físico · 'wms' = WMS vs físico
  campoExistencia: 'almacen',   // 'almacen' = EXISTENCIA EN ALMACEN · 'ok' = EXISTENCIA OK
  nombre: '',                   // nombre que se muestra arriba si no hay sesión de Google
};

// ---------------- Merma y restos ----------------
export function makeLocationRules(aj) {
  const m = aj.merma || DEFAULT_AJUSTES.merma;
  const exact = new Set((m.exactas || []).map(s => String(s).trim().toUpperCase()));
  const re = /^P01SE(\d{2})(\d{2})(\d{2})$/;
  const isMerma = (u) => {
    if (!u) return false;
    u = String(u).trim().toUpperCase();
    if (exact.has(u)) return true;
    const x = re.exec(u);
    if (!x) return false;
    const rack = +x[1], pos = +x[2], niv = +x[3];
    return rack === +m.rack && pos >= +m.posDesde && pos <= +m.posHasta && niv >= +m.nivelDesde && niv <= +m.nivelHasta;
  };
  const isRestos = (u) => !!u && normText(u).includes('resto');
  return { isMerma, isRestos };
}

// Descompone P01SE RR PP NN -> {rack, pos, nivel}
// Grupo de una ubicación para los cíclicos por rack: 1–11, 'R' (Recibo) u 'O' (otra).
export function grupoRack(u, rules) {
  const s = String(u || '').trim().toUpperCase();
  if (s.includes('RECIBO')) return 'R';
  const p = parseUbicacion(s);
  if (p) return p.rack;
  if (rules && rules.isMerma(s)) return 11;
  return 'O';
}
export function parseUbicacion(u) {
  const x = /^P01SE(\d{2})(\d{2})(\d{2})$/.exec(String(u || '').trim().toUpperCase());
  return x ? { rack: +x[1], pos: +x[2], nivel: +x[3] } : null;
}

// ---------------- Filtros de inventario ----------------
// criterio por producto: { tipo:'producto', skus:[...] }
// criterio por posición: { tipo:'posicion', rack, posDesde, posHasta, nivelDesde, nivelHasta, texto }
export function filtrarInventario(inv, criterio, rules, includeMerma) {
  const out = [];
  const skus = criterio.tipo === 'producto' ? new Set(criterio.skus) : null;
  const t = criterio.texto ? normText(criterio.texto) : '';
  for (const r of inv) {
    if (rules.isRestos(r.ubicacion)) continue;
    if (!includeMerma && rules.isMerma(r.ubicacion)) continue;
    if (skus) { if (!skus.has(r.sku)) continue; }
    else {
      if (criterio.racks || criterio.recibo) {
        // Varios racks (1–11) y/o Recibo. La merma exacta (P01SEMR01…) cuenta como rack 11.
        const u = String(r.ubicacion || '').trim().toUpperCase();
        const p = parseUbicacion(u);
        const racks = criterio.racks || [];
        let ok = false;
        if (criterio.recibo && u.includes('RECIBO')) ok = true;
        else if (p && racks.includes(p.rack)) {
          ok = !(criterio.posDesde && p.pos < +criterio.posDesde) && !(criterio.posHasta && p.pos > +criterio.posHasta)
            && !(criterio.nivelDesde && p.nivel < +criterio.nivelDesde) && !(criterio.nivelHasta && p.nivel > +criterio.nivelHasta);
        } else if (!p && racks.includes(11) && rules.isMerma(u)) ok = true;
        if (!ok) continue;
        if (t && !normText(r.ubicacion).includes(t)) continue;
        out.push(r); continue;
      }
      if (t && !normText(r.ubicacion).includes(t)) continue;
      if (criterio.rack) {
        const p = parseUbicacion(r.ubicacion);
        if (!p || p.rack !== +criterio.rack) continue;
        if (criterio.posDesde && p.pos < +criterio.posDesde) continue;
        if (criterio.posHasta && p.pos > +criterio.posHasta) continue;
        if (criterio.nivelDesde && p.nivel < +criterio.nivelDesde) continue;
        if (criterio.nivelHasta && p.nivel > +criterio.nivelHasta) continue;
      } else if (!t) continue;
    }
    out.push(r);
  }
  out.sort((a, b) => String(a.ubicacion).localeCompare(String(b.ubicacion)) || String(a.sku).localeCompare(String(b.sku)) || String(a.lote).localeCompare(String(b.lote)));
  return out;
}

// Igual que el generador v2: lotes del WMS + lotes del archivo de existencias para esos SKUs,
// sumando existencias y omitiendo los que quedan en 0. Devuelve [{l, e}].
export function lotesParaSeleccion(rows, loteIndex, skus) {
  const seen = [], seenSet = new Set();
  const add = (l) => { if (l && !seenSet.has(l)) { seenSet.add(l); seen.push(l); } };
  rows.forEach(r => add(r.lote));
  const skusSet = skus && skus.length ? new Set(skus) : null;
  if (skusSet) for (const l in loteIndex) if (loteIndex[l].some(m => skusSet.has(m.sku))) add(l);
  const out = [];
  for (const l of seen) {
    const matches = loteIndex[l] || [];
    const rel = skusSet ? matches.filter(m => skusSet.has(m.sku)) : matches;
    const e = (rel.length ? rel : matches).reduce((s, m) => s + (Number(m.existencia) || 0), 0);
    if (e !== 0) out.push({ l, e });
  }
  return out;
}

// ---------------- Catálogo y ABC ----------------
// Catálogo = SKUs con existencia (> 0) en el archivo de existencias base; si no se cargó,
// se usa la suma del inventario WMS.
export function construirCatalogo({ loteIndex, inventario }) {
  const map = new Map();
  if (loteIndex && Object.keys(loteIndex).length) {
    for (const l in loteIndex) for (const m of loteIndex[l]) {
      if (!m.sku) continue;
      const c = map.get(m.sku) || { sku: m.sku, producto: m.producto || '', base: 0 };
      c.base += Number(m.existencia) || 0;
      if (!c.producto && m.producto) c.producto = m.producto;
      map.set(m.sku, c);
    }
  }
  const usarWms = map.size === 0;
  for (const r of inventario || []) {
    if (!r.sku) continue;
    const c = map.get(r.sku);
    if (c) { if (!c.producto) c.producto = r.descripcion; continue; }
    if (usarWms) {
      const n = map.get(r.sku) || { sku: r.sku, producto: r.descripcion, base: 0 };
      n.base += num(r.cantidad);
      map.set(r.sku, n);
    }
  }
  return [...map.values()].filter(c => c.base > 0);
}

// valor: con qué se ordena y clasifica (existencia, o rotación si hay Kardex).
export function clasificarABC(items, abc, valor = (c) => c.base) {
  const tot = items.reduce((s, c) => s + valor(c), 0) || 1;
  const sorted = [...items].sort((a, b) => valor(b) - valor(a) || b.base - a.base);
  let acum = 0;
  return sorted.map((c, i) => {
    acum += valor(c) / tot;
    // igual que el Excel: % acumulado <= corte A → A; <= corte B → B; resto C
    const clase = acum <= abc.A.corte + 1e-9 ? 'A' : acum <= abc.B.corte + 1e-9 ? 'B' : 'C';
    return { ...c, rank: i + 1, part: valor(c) / tot, acum, clase, conteosMes: abc[clase].conteos };
  });
}

// ---------------- Asignación de días ----------------
// items (en orden de prioridad): [{ sku, veces, ya }], donde `ya` son los conteos que ya tiene en el mes.
// Nunca pasa de `max` por día ni repite un producto el mismo día. Primero todos los productos una vez,
// luego las repeticiones por prioridad. Cada producto se reparte parejo en el mes.
// Regresa { asign: [{sku, fecha}], sinLugar: [sku que no cupo ni una vez] }.
export function planificar(items, dias, { max, carga = new Map(), ocupados = new Map() }) {
  const n = dias.length, asign = [], load = new Map(dias.map(d => [d, carga.get(d) || 0]));
  let cupo = dias.reduce((s, d) => s + Math.max(0, max - load.get(d)), 0);
  const libres = (it) => { const o = ocupados.get(it.sku); return o ? dias.filter(d => !o.has(d)).length : n; };
  const da = new Map(items.map(it => [it, 0])), tope = Math.max(0, ...items.map(it => (it.ya || 0) + it.veces));
  for (let r = 1; r <= tope && cupo > 0; r++) for (const it of items) {
    if (cupo <= 0) break;
    const ya = it.ya || 0;
    if (r <= ya || r > ya + it.veces || da.get(it) >= libres(it)) continue;
    da.set(it, da.get(it) + 1); cupo--;
  }
  const puestos = new Set();
  for (const it of [...items].sort((a, b) => da.get(b) - da.get(a))) {
    const f = da.get(it), usados = new Set(ocupados.get(it.sku) || []);
    for (let j = 0; j < f; j++) {
      const ini = j * n / f, fin = (j + 1) * n / f, centro = (ini + fin - 1) / 2;
      let best = -1, bestV = null;
      for (let i = 0; i < n; i++) {
        if (load.get(dias[i]) >= max || usados.has(dias[i])) continue;
        const dentro = i >= Math.floor(ini) && i < Math.max(Math.floor(ini) + 1, Math.floor(fin));
        const v = [dentro ? 0 : 1, dentro ? load.get(dias[i]) : Math.abs(i - centro), Math.abs(i - centro)];
        if (!bestV || v[0] < bestV[0] || (v[0] === bestV[0] && (v[1] < bestV[1] || (v[1] === bestV[1] && v[2] < bestV[2])))) { best = i; bestV = v; }
      }
      if (best < 0) break;
      const d = dias[best];
      usados.add(d); load.set(d, load.get(d) + 1); asign.push({ sku: it.sku, fecha: d }); puestos.add(it.sku);
    }
  }
  return { asign, sinLugar: items.filter(it => it.veces > 0 && !(it.ya > 0) && !puestos.has(it.sku)).map(it => it.sku) };
}

// ---------------- Evaluación de un conteo ----------------
// Contra qué se compara el físico (Ajustes → "Comparar diferencias entre").
let BASE_DIF = 'alm';
export function setBaseDif(b) { BASE_DIF = b === 'wms' ? 'wms' : 'alm'; }
const vacioV = (v) => v === null || v === undefined || v === '';
export function baseDe(conteo) {
  return BASE_DIF === 'alm' && !vacioV(conteo.alm) ? conteo.alm : conteo.wms;
}

export function evaluar(conteo, abc) {
  const tol = (abc[conteo.clase] || abc.C).tolerancia;
  if (conteo.fisico === null || conteo.fisico === undefined || conteo.fisico === '') {
    if (conteo.sinExist && !conteo.noRealizable) return { dif: null, exact: 1, estatus: 'Sin existencias' };   // nada en sistema, nada que contar
    if (conteo.noRealizable) return { dif: null, exact: null, estatus: 'No realizable (en movimiento)' };
    return { dif: null, exact: null, estatus: conteo.fecha < today() ? 'Vencido' : 'Pendiente' };
  }
  const wms = num(baseDe(conteo)), fis = num(conteo.fisico);
  const dif = fis - wms;
  const exact = wms === 0 ? (fis === 0 ? 1 : 0) : 1 - Math.abs(dif) / wms;
  const estatus = dif === 0 ? 'Exacto' : exact >= 1 - tol ? 'Dentro de tolerancia' : 'Fuera de tolerancia';
  return { dif, exact, estatus };
}

export function kpis(conteos, abc) {
  const k = { prog: conteos.length, ejec: 0, sinEx: 0, exactos: 0, dentro: 0, fuera: 0, vencidos: 0, difAbs: 0, teorico: 0, porClase: {} };
  for (const c of conteos) {
    const e = evaluar(c, abc);
    const pc = k.porClase[c.clase] = k.porClase[c.clase] || { prog: 0, ejec: 0, exactos: 0, fuera: 0 };
    pc.prog++;
    if (e.estatus === 'Vencido') k.vencidos++;
    if (e.estatus === 'Sin existencias') k.sinEx++;   // cumplido, pero no entra a la exactitud (ERI)
    if (e.dif === null) continue;
    k.ejec++; pc.ejec++;
    k.difAbs += Math.abs(e.dif); k.teorico += num(baseDe(c));
    if (e.estatus === 'Exacto') { k.exactos++; pc.exactos++; }
    else if (e.estatus === 'Dentro de tolerancia') k.dentro++;
    else { k.fuera++; pc.fuera++; }
  }
  k.cumpl = k.prog ? (k.ejec + k.sinEx) / k.prog : 0;
  k.eriReg = k.ejec ? k.exactos / k.ejec : null;
  k.eriPza = k.teorico ? 1 - k.difAbs / k.teorico : null;
  return k;
}
