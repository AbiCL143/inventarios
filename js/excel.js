// =====================================================================
// excel.js — Lectura de los Excel y llenado del machote de cíclico.
// Las funciones de lectura y de llenado son las del Generador v2 (mismo
// comportamiento probado: expansión de tablas, fórmulas y formato), con
// un cambio: ahora también escribe el conteo FÍSICO y las observaciones
// capturadas desde el celular.
// Requiere window.ExcelJS (lib/exceljs.min.js).
// =====================================================================
import { normText } from './core.js';
const ExcelJS = window.ExcelJS;

export const CFG = {
  DETAIL_FIRST_ROW: 8,
  DETAIL_LAST_ROW_INITIAL: 35,   // capacidad inicial: 28 renglones (filas 8-35)
  LOTE_FIRST_ROW: 8,
  LOTE_LAST_ROW_INITIAL: 17,     // capacidad inicial: 10 lotes (filas 8-17)
  LOTE_TOTALES_ROW_INITIAL: 18,  // fila de totales de la tabla LOTES / EXISTENCIAS OK
  MERMA_FIRST_ROW: 22,
  MERMA_LAST_ROW_INITIAL: 31,    // capacidad inicial: 10 lotes (filas 22-31)
  MERMA_TOTALES_ROW_INITIAL: 32, // fila de totales de la tabla MERMA
  ALMACEN_ROW_INITIAL: 34,       // fila "EXISTENCIAS ALMACÉN" (=LOTES totales + MERMA totales)
  ALMACEN_COL: 13,               // M
  TOTAL_ROW_INITIAL: 36,         // fila "TOTAL" (suma de la columna Cantidad)
  DETAIL_COLS: { tarima: 1, id_qr: 2, sku: 3, descripcion: 4, cantidad: 5, lote: 6, ubicacion: 7 }, // A-G
  OBS_COL: 9,                    // I = Comentarios/Observaciones
  OBS_MERGE_ENABLED: false,      // false = no se toca la columna I: queda como en el machote (renglón por renglón, sin combinar, con sus bordes originales)
  OBS_INCLUDE_HEADER_ROW: true,  // combina también la celda del encabezado (donde dice "Observaciones") — solo aplica si OBS_MERGE_ENABLED es true
  OBS_HEADER_ROW: 7,             // fila del encabezado "Observaciones" (normalmente 1 arriba de DETAIL_FIRST_ROW)
  LOTE_COLS: { lote: 12, existencia: 13 }, // L, M (usadas tanto en la tabla LOTES como en la tabla MERMA)
  TITLE_ROWS_PROTECTED: 2,       // filas 1 y 2 nunca se tocan (CONTEO CICLICO, 4 PACK AAK, etc.)
  FISICO_COL_DEFAULT: 8,         // H = Físico (se detecta solo leyendo la fórmula FÍSICO de la tabla de lotes)
  FECHA_CELL: { row: 4, col: 2 },     // B4, junto a "Fecha de Conteo:"
  CONTADOR_CELL: { row: 4, col: 6 },  // F4, junto a "Contador:"
};

function cellText(cell) {
  if (cell === null || cell === undefined) return '';
  if (typeof cell === 'object') {
    if (cell.richText) return cell.richText.map(t => t.text).join('');
    if (cell.result !== undefined) return cell.result;
    if (cell.text !== undefined) return cell.text;
    if (cell instanceof Date) return cell;
  }
  return cell;
}

export async function readInventarioWorkbook(buffer) {
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(buffer);
  const ws = wb.worksheets[0];
  const rows = [];
  let rowIdx = 0;
  ws.eachRow({ includeEmpty: false }, (row) => {
    rowIdx++;
    if (rowIdx === 1) return; // encabezado
    const v = row.values; // 1-indexed
    const id_qr = cellText(v[1]);
    const sku = cellText(v[2]);
    const descripcion = cellText(v[3]);
    const cantidad = cellText(v[4]);
    const lote = cellText(v[5]);
    const ubicacion = cellText(v[6]);
    if ((sku === '' || sku === null) && (descripcion === '' || descripcion === null) && (ubicacion === '' || ubicacion === null)) {
      return;
    }
    const item = {
      id_qr: id_qr === null || id_qr === undefined ? '' : String(id_qr).trim(),
      sku: sku === null || sku === undefined ? '' : String(sku).trim(),
      descripcion: descripcion === null || descripcion === undefined ? '' : String(descripcion).trim(),
      cantidad: (cantidad === null || cantidad === undefined || cantidad === '') ? '' : cantidad,
      lote: lote === null || lote === undefined ? '' : String(lote).trim(),
      ubicacion: ubicacion === null || ubicacion === undefined ? '' : String(ubicacion).trim(),
    };
    rows.push(item);
  });
  return rows;
}

// Lee el archivo de existencias y lotes. Busca la hoja que tenga los encabezados
// SKU / Producto / Lote (no importa en qué posición esté la hoja) y localiza por
// nombre las columnas EXISTENCIA EN ALMACEN, EXISTENCIA OK y RECHAZADO/CADUCADO/DAÑADO
// (las versiones en KG se ignoran). Estructura esperada por producto:
//   renglón con el nombre del producto → renglones de lote → renglón TOTALES con el SKU.
// Devuelve { lotes: { lote: [{sku, producto, almacen, ok, rech}] }, columnas, hoja }.
export async function readExistenciasWorkbook(buffer) {
  // Se usa SheetJS (más ligero que ExcelJS) porque este archivo es grande:
  // primero se leen solo 6 renglones de cada hoja para encontrar la correcta,
  // y luego se lee completa únicamente esa hoja.
  const X = window.XLSX;
  if (!X) throw new Error('No cargó la librería SheetJS');
  const norm = (v) => normText(v).replace(/\s+/g, ' ');
  const peek = X.read(buffer, { type: 'array', sheetRows: 6, dense: true, cellFormula: false, cellHTML: false, cellText: false });
  let hoja = null, headerIdx = -1;
  for (const name of peek.SheetNames) {
    const rows = X.utils.sheet_to_json(peek.Sheets[name], { header: 1, raw: true, defval: null });
    const i = rows.findIndex(r => r && norm(r[0]) === 'sku' && norm(r[2]).startsWith('lote'));
    if (i >= 0) { hoja = name; headerIdx = i; break; }
  }
  if (!hoja) throw new Error('No encontré una hoja con los encabezados SKU, Producto y Lote.');
  const wb = X.read(buffer, { type: 'array', sheets: [hoja], dense: true, cellFormula: false, cellHTML: false, cellText: false, cellDates: false });
  const rows = X.utils.sheet_to_json(wb.Sheets[hoja], { header: 1, raw: true, defval: null, blankrows: false });
  const hv = rows[headerIdx] || [];
  const find = (re) => { for (let c = 3; c < hv.length; c++) { const t = norm(hv[c]); if (re.test(t) && !/\bkg\b/.test(t)) return c; } return null; };
  let cAlm = find(/^existencias? en almacen$/);
  let cOk = find(/^existencias? ok$/);
  const cRech = find(/^rechazado/);
  if (cAlm === null && cOk === null) { const c = cRech !== null ? cRech + 1 : 3; cAlm = c; cOk = c; }
  if (cAlm === null) cAlm = cOk;
  if (cOk === null) cOk = cAlm;

  const n = (x) => typeof x === 'number' ? x : (parseFloat(x) || 0);
  const str = (x) => (x === null || x === undefined) ? '' : String(x).trim();
  const lotes = {};
  // Último día con entradas o salidas: sirve para saber de cuándo es el archivo.
  const dias = hv.map((x, c) => c > 11 && typeof x === 'number' && x > 40000 && x < 60000 ? c : -1).filter(c => c >= 0);
  let ultimo = 0; const noCuadra = [];
  let producto = null, buf = [];
  for (let i = headerIdx + 1; i < rows.length; i++) {
    const v = rows[i]; if (!v) continue;
    const sku = str(v[0]), prod = str(v[1]), lote = str(v[2]);
    if (lote.toUpperCase() === 'TOTALES') {
      if (sku) {
        for (const c of dias) if (hv[c] > ultimo && n(v[c])) ultimo = hv[c];
        if (typeof v[cAlm] === 'number' && Math.abs(buf.reduce((s, x) => s + x.a, 0) - v[cAlm]) > 0.01) noCuadra.push(sku);
      }
      if (sku) buf.forEach(x => { (lotes[x.l] = lotes[x.l] || []).push({ sku, producto: producto || prod, almacen: x.a, ok: x.o, rech: x.r }); });
      buf = []; producto = null; continue;
    }
    if (lote && !sku) { buf.push({ l: lote, a: n(v[cAlm]), o: n(v[cOk]), r: cRech !== null ? n(v[cRech]) : 0 }); if (!producto && prod) producto = prod; continue; }
    if (prod && !sku && !lote && !producto) producto = prod;
  }
  const L = (c) => c !== null ? `${hv[c]} (col. ${c + 1})` : '—';
  return { lotes, hoja, noCuadra, hastaDia: ultimo ? new Date(Math.round((ultimo - 25569) * 864e5)).toISOString().slice(0, 10) : null, columnas: { almacen: L(cAlm), ok: L(cOk), rechazado: L(cRech) } };
}

// Lee un plan mensual ya hecho (formato "Programa de Conteos": Día, Fecha, Sem., Código,
// Producto, Clase, Exist. base, Exist. WMS al conteo, Conteo físico, Causa raíz, Responsable, Observaciones).
export async function readPlanWorkbook(buffer) {
  const X = window.XLSX;
  if (!X) throw new Error('No cargó la librería SheetJS');
  const norm = (v) => normText(v).replace(/[.\s]+/g, ' ').trim();
  const wb = X.read(buffer, { type: 'array', dense: true, cellFormula: false, cellHTML: false, cellText: false, cellDates: false });
  let hoja = null, hi = -1, rows = null;
  const names = [...wb.SheetNames].sort((a, b) => (/programa|conteo|plan/i.test(b) ? 1 : 0) - (/programa|conteo|plan/i.test(a) ? 1 : 0));
  for (const name of names) {
    const r = X.utils.sheet_to_json(wb.Sheets[name], { header: 1, raw: true, defval: null, blankrows: false });
    const i = r.slice(0, 20).findIndex(v => v && v.some(c => /^(codigo|sku)$/.test(norm(c))) && v.some(c => norm(c) === 'fecha'));
    if (i >= 0) { hoja = name; hi = i; rows = r; break; }
  }
  if (!hoja) throw new Error('No encontré una hoja con los encabezados Fecha y Código (o SKU).');
  const hv = rows[hi].map(norm);
  const col = (re, not) => { const i = hv.findIndex(t => re.test(t) && !(not && not.test(t))); return i >= 0 ? i : null; };
  const C = {
    dia: col(/^dia$/), fecha: col(/^fecha$/), sem: col(/^sem/), sku: col(/^(codigo|sku)$/),
    producto: col(/^(producto|descripcion)/), clase: col(/^clase$/), base: col(/base/),
    wms: col(/wms/), fisico: col(/fisico/), causa: col(/^causa/), responsable: col(/^responsable/), obs: col(/^observ/),
  };
  const serial = (n) => new Date(Math.round((n - 25569) * 864e5)).toISOString().slice(0, 10);
  const aFecha = (v) => {
    if (v === null || v === undefined || v === '') return null;
    if (typeof v === 'number') return serial(v);
    const s = String(v).trim();
    let m = /^(\d{4})-(\d{1,2})-(\d{1,2})/.exec(s); if (m) return `${m[1]}-${m[2].padStart(2, '0')}-${m[3].padStart(2, '0')}`;
    m = /^(\d{1,2})[\/\-.](\d{1,2})[\/\-.](\d{2,4})/.exec(s); if (m) { const y = m[3].length === 2 ? '20' + m[3] : m[3]; return `${y}-${m[2].padStart(2, '0')}-${m[1].padStart(2, '0')}`; }
    // "1-dic-2026", "01 dic 26", "martes, 1 de diciembre de 2026"
    const t = normText(s);
    m = /(\d{1,2})(?:\s*de)?[\s\-\/.]+([a-z]{3,})\.?(?:\s*de)?[\s\-\/.]+(\d{2,4})/.exec(t);
    if (m) { const mi = MESES_ES.findIndex(x => m[2].startsWith(x)); if (mi >= 0) { const y = m[3].length === 2 ? '20' + m[3] : m[3]; return `${y}-${String(mi + 1).padStart(2, '0')}-${m[1].padStart(2, '0')}`; } }
    return null;
  };
  const numN = (v) => (v === null || v === undefined || v === '') ? null : (typeof v === 'number' ? v : (Number.isFinite(parseFloat(v)) ? parseFloat(v) : null));
  const txt = (v, esFecha) => {
    if (v === null || v === undefined) return '';
    if (typeof v === 'number' && esFecha && v > 40000 && v < 60000) { const f = serial(v); return `${f.slice(8, 10)}/${f.slice(5, 7)}/${f.slice(2, 4)}`; }
    return String(v).trim();
  };
  const get = (v, k) => C[k] === null ? null : v[C[k]];
  const out = [], sinFecha = [];
  for (let i = hi + 1; i < rows.length; i++) {
    const v = rows[i]; if (!v) continue;
    const sku = txt(get(v, 'sku')); const fecha = aFecha(get(v, 'fecha')); const diaN = numN(get(v, 'dia'));
    // Sin fecha legible pero con número de Día: se acomoda después por su Día.
    if (!sku || (!fecha && !(diaN > 0))) { if (sku) sinFecha.push({ fila: i + 1, valor: txt(get(v, 'fecha')) }); continue; }
    const clase = txt(get(v, 'clase')).toUpperCase();
    out.push({
      dia: diaN, fecha, fechaTxt: txt(get(v, 'fecha')), sem: numN(get(v, 'sem')), sku, producto: txt(get(v, 'producto')),
      clase: ['A', 'B', 'C'].includes(clase) ? clase : '', base: numN(get(v, 'base')),
      wms: numN(get(v, 'wms')), fisico: numN(get(v, 'fisico')),
      causa: txt(get(v, 'causa'), true), responsable: txt(get(v, 'responsable'), true), obs: txt(get(v, 'obs'), true),
    });
  }
  if (!out.length) throw new Error(`La hoja "${hoja}" no tiene renglones con fecha y código.`);
  return { hoja, rows: out, sinFecha };
}
const MESES_ES = ['ene', 'feb', 'mar', 'abr', 'may', 'jun', 'jul', 'ago', 'sep', 'oct', 'nov', 'dic'];

// Lee el plan del día de cargas y descargas (DESTINO, CANTIDAD, SKU, PRODUCTO).
export async function readMovimientosWorkbook(buffer) {
  const X = window.XLSX;
  if (!X) throw new Error('No cargó la librería SheetJS');
  const limpia = (v) => (v === null || v === undefined) ? '' : String(v).replace(/[\s ]+/g, ' ').trim();
  const norm = (v) => normText(limpia(v));
  const wb = X.read(buffer, { type: 'array', dense: true, cellFormula: false, cellHTML: false, cellText: false });
  for (const name of wb.SheetNames) {
    const rows = X.utils.sheet_to_json(wb.Sheets[name], { header: 1, raw: true, defval: null, blankrows: false });
    const hi = rows.slice(0, 20).findIndex(r => r && r.some(c => /^(sku|codigo|item\/sku|clave)$/.test(norm(c))));
    if (hi < 0) continue;
    const hv = rows[hi].map(norm);
    const col = (re) => { const i = hv.findIndex(t => re.test(t)); return i >= 0 ? i : null; };
    const cS = col(/^(sku|codigo|item\/sku|clave)$/), cQ = col(/cantidad/), cD = col(/destino|cliente|origen|proveedor/), cP = col(/producto|descripcion/), cT = col(/^(tipo|movimiento|operacion)/);
    const out = [];
    for (let i = hi + 1; i < rows.length; i++) {
      const r = rows[i]; if (!r) continue;
      const sku = limpia(r[cS]); if (!sku) continue;
      out.push({ sku, cantidad: cQ !== null ? (parseFloat(r[cQ]) || 0) : null, destino: cD !== null ? limpia(r[cD]) : '', producto: cP !== null ? limpia(r[cP]) : '', tipo: cT !== null ? limpia(r[cT]) : '' });
    }
    return { hoja: name, rows: out };
  }
  throw new Error('No encontré una hoja con la columna SKU.');
}

// Lee las salidas del Kardex: hojas con Código/SKU y Piezas cuyo "Tipo Movimiento" (o el nombre de la
// hoja, si no trae esa columna) sea salida. Regresa { salidas: [{sku, piezas, tarimas}], desde, hasta }.
export async function readKardexWorkbook(buffer) {
  const X = window.XLSX;
  if (!X) throw new Error('No cargó la librería SheetJS');
  const norm = (v) => normText(v).replace(/\s+/g, ' ');
  const wb = X.read(buffer, { type: 'array', dense: true, cellFormula: false, cellHTML: false, cellText: false, cellDates: false });
  const n = (v) => typeof v === 'number' && Number.isFinite(v) ? v : (parseFloat(String(v ?? '').replace(/,/g, '')) || 0);
  const salidas = []; let desde = null, hasta = null;
  for (const name of wb.SheetNames) {
    const rows = X.utils.sheet_to_json(wb.Sheets[name], { header: 1, raw: true, defval: null, blankrows: false });
    const hi = rows.slice(0, 20).findIndex(r => r && r.some(c => /^(codigo|sku)$/.test(norm(c))) && r.some(c => /^(piezas|cantidad)$/.test(norm(c))));
    if (hi < 0) continue;
    const hv = Array.from(rows[hi], norm), col = (re) => { const i = hv.findIndex(t => re.test(t)); return i >= 0 ? i : null; };
    const cS = col(/^(codigo|sku)$/), cP = col(/^(piezas|cantidad)$/), cT = col(/^tipo/), cF = col(/^fecha/), cTar = col(/^tarimas$/), cArm = col(/^armado$/);
    if (cT === null && !/salida/.test(norm(name))) continue;
    for (let i = hi + 1; i < rows.length; i++) {
      const r = rows[i]; if (!r) continue;
      const sku = String(r[cS] ?? '').trim(); if (!sku) continue;
      if (cT !== null && !/^salida/.test(norm(r[cT]))) continue;
      const piezas = Math.abs(n(r[cP])), arm = cArm !== null ? n(r[cArm]) : 0;
      const tar = cTar !== null && n(r[cTar]) ? Math.abs(n(r[cTar])) : arm > 0 ? piezas / arm : piezas / 40;
      salidas.push({ sku, piezas, tarimas: tar });
      const f = cF !== null ? r[cF] : null;
      if (typeof f === 'number' && f > 40000 && f < 60000) { const d = new Date(Math.round((f - 25569) * 864e5)).toISOString().slice(0, 10); if (!desde || d < desde) desde = d; if (!hasta || d > hasta) hasta = d; }
    }
  }
  if (!salidas.length) throw new Error('No encontré salidas. Necesito una hoja con Código, Piezas y Tipo Movimiento = SALIDA.');
  return { salidas, desde, hasta };
}

// Arma los índices que usa el resto de la app según la existencia elegida en Ajustes.
export function indicesExistencias(lotes, campo = 'almacen') {
  const loteIndex = {}, loteIndexMerma = {};
  for (const l in lotes) for (const m of lotes[l]) {
    (loteIndex[l] = loteIndex[l] || []).push({ sku: m.sku, producto: m.producto, existencia: m[campo] ?? m.almacen });
    (loteIndexMerma[l] = loteIndexMerma[l] || []).push({ sku: m.sku, producto: m.producto, existencia: m.rech || 0 });
  }
  return { loteIndex, loteIndexMerma };
}

function colNumToLetter(n) {
  let s = '';
  while (n > 0) {
    const m = (n - 1) % 26;
    s = String.fromCharCode(65 + m) + s;
    n = Math.floor((n - 1) / 26);
  }
  return s;
}
function colLetterToNum(s) {
  let n = 0;
  for (let i = 0; i < s.length; i++) n = n * 26 + (s.charCodeAt(i) - 64);
  return n;
}
function parseRange(rangeStr) {
  const [a, b] = rangeStr.split(':');
  const ma = /^(\$?)([A-Z]+)(\$?)(\d+)$/.exec(a);
  const mb = /^(\$?)([A-Z]+)(\$?)(\d+)$/.exec(b);
  return {
    minCol: colLetterToNum(ma[2]), minRow: parseInt(ma[4], 10),
    maxCol: colLetterToNum(mb[2]), maxRow: parseInt(mb[4], 10),
  };
}
function rangeToStr(minCol, minRow, maxCol, maxRow) {
  return `${colNumToLetter(minCol)}${minRow}:${colNumToLetter(maxCol)}${maxRow}`;
}

// Ajusta, dentro de TODAS las fórmulas de la hoja, cualquier referencia que sea
// EXTREMO FINAL de un rango (después de ":") y cuyo número de fila coincida
// exactamente con oldEndRow, cambiándolo a newEndRow. Así se extienden sumas
// y SUMIF cuyo rango debía cubrir renglones recién insertados.
function extendRangeEnds(ws, oldEndRow, newEndRow) {
  if (oldEndRow === newEndRow) return;
  const re = new RegExp(`:(\\$?[A-Z]{1,3}\\$?)${oldEndRow}(?!\\d)`, 'g');
  ws.eachRow({ includeEmpty: true }, (row) => {
    row.eachCell({ includeEmpty: true }, (cell) => {
      let formula = null;
      if (cell.formula) formula = cell.formula;
      else if (typeof cell.value === 'object' && cell.value && cell.value.formula) formula = cell.value.formula;
      if (formula) {
        const nf = formula.replace(re, (m, colPart) => `:${colPart}${newEndRow}`);
        if (nf !== formula) cell.value = { formula: nf };
      }
    });
  });
}

// Copia una fórmula de una fila origen a una fila destino, desplazando SOLO las
// referencias de fila relativas (sin "$" antes del número de fila).
function shiftFormulaRelativeRows(formula, deltaRows) {
  return formula.replace(/(\$?)([A-Z]{1,3})(\$?)(\d+)/g, (m, d1, col, d2, rowStr) => {
    if (d2 === '$') return m; // fila absoluta: no se mueve
    const newRow = parseInt(rowStr, 10) + deltaRows;
    return `${d1}${col}${d2}${newRow}`;
  });
}

// Inserta `count` filas en blanco antes de `atRow`, preservando y desplazando
// los merges existentes, copiando el estilo (y fórmulas, ajustadas) desde
// `styleSourceRow` a cada fila nueva.
function insertRowsPreservingFormat(ws, atRow, count, styleSourceRow) {
  if (count <= 0) return;
  const maxCol = Math.max(ws.columnCount || 1, 20);

  // 1) Recolectar y desmergear rangos afectados
  const merges = (ws.model && ws.model.merges) ? ws.model.merges.slice() : [];
  const toRestore = [];
  merges.forEach(rangeStr => {
    const r = parseRange(rangeStr);
    if (r.maxRow < atRow) return; // totalmente arriba: no se toca
    ws.unMergeCells(rangeStr);
    if (r.minRow >= atRow) {
      // rango completo debajo del punto de inserción: se desplaza entero
      toRestore.push({ minCol: r.minCol, minRow: r.minRow + count, maxCol: r.maxCol, maxRow: r.maxRow + count });
    } else {
      // rango que cruza el punto de inserción: se extiende para absorber las filas nuevas
      toRestore.push({ minCol: r.minCol, minRow: r.minRow, maxCol: r.maxCol, maxRow: r.maxRow + count });
    }
  });

  // 2) Insertar filas en blanco (desplaza valores/estilos existentes hacia abajo)
  const blanks = new Array(count).fill([]);
  ws.spliceRows(atRow, 0, ...blanks);

  // 3) Restaurar merges desplazados/extendidos
  toRestore.forEach(r => {
    ws.mergeCells(rangeToStr(r.minCol, r.minRow, r.maxCol, r.maxRow));
  });

  // 4) Estilar y copiar fórmulas (ajustadas) en las filas nuevas, tomando como
  //    plantilla la fila styleSourceRow (que en este punto ya pudo desplazarse
  //    si estaba en o después de atRow).
  const srcRowNum = (styleSourceRow >= atRow) ? styleSourceRow + count : styleSourceRow;
  const srcRow = ws.getRow(srcRowNum);
  for (let i = 0; i < count; i++) {
    const dstRowNum = atRow + i;
    const dstRow = ws.getRow(dstRowNum);
    dstRow.height = srcRow.height;
    for (let c = 1; c <= maxCol; c++) {
      const srcCell = srcRow.getCell(c);
      const dstCell = dstRow.getCell(c);
      if (srcCell.style) dstCell.style = JSON.parse(JSON.stringify(srcCell.style));
      let srcFormula = null;
      if (srcCell.formula) srcFormula = srcCell.formula;
      else if (typeof srcCell.value === 'object' && srcCell.value && srcCell.value.formula) srcFormula = srcCell.value.formula;
      if (srcFormula) {
        const delta = dstRowNum - srcRowNum;
        dstCell.value = { formula: shiftFormulaRelativeRows(srcFormula, delta) };
      }
    }
    dstRow.commit && dstRow.commit();
  }
}

// Detecta en qué columna del detalle va el conteo FÍSICO: lee la fórmula de la
// columna "FÍSICO" de la tabla de lotes (O8, normalmente =SUMIF(F:F,L8,H:H)) y
// toma la columna del rango que se suma. Si no la encuentra, usa H.
function detectFisicoCol(ws) {
  try {
    const r = CFG.LOTE_FIRST_ROW;
    const fWms = formulaOf(ws.getCell(r, CFG.LOTE_COLS.existencia + 1));
    const fFis = formulaOf(ws.getCell(r, CFG.LOTE_COLS.existencia + 2));
    const sumCol = (f) => {
      if (!f) return null;
      let m = /SUMIFS\(\s*\$?([A-Z]{1,3})\$?\d*/i.exec(f);
      if (m) return colLetterToNum(m[1].toUpperCase());
      m = /SUMIF\(([^,]+),([^,]+),\s*\$?([A-Z]{1,3})/i.exec(f);
      if (m) return colLetterToNum(m[3].toUpperCase());
      return null;
    };
    const cw = sumCol(fWms), cf = sumCol(fFis);
    if (cf && cf !== cw && cf <= 12) return cf;
  } catch (e) { /* usa el valor por defecto */ }
  return CFG.FISICO_COL_DEFAULT;
}
function formulaOf(cell) {
  if (!cell) return null;
  if (cell.formula) return cell.formula;
  if (cell.value && typeof cell.value === 'object' && cell.value.formula) return cell.value.formula;
  if (cell.value && typeof cell.value === 'object' && cell.value.sharedFormula) return null;
  return null;
}

// Las fórmulas compartidas de Excel (una fórmula maestra que se copia a un rango) truenan en ExcelJS
// cuando se insertan o copian renglones ("Shared Formula master must exist above..."). Antes de tocar
// el formato se vuelven fórmulas normales, cada celda con su propia fórmula ya trasladada.
function descompartirFormulas(ws) {
  const cambios = [];
  ws.eachRow({ includeEmpty: true }, (row) => row.eachCell({ includeEmpty: true }, (cell) => {
    const v = cell.value;
    if (!v || typeof v !== 'object' || !(v.sharedFormula || v.shareType)) return;
    let f = null; try { f = cell.formula; } catch (e) { f = null; }
    cambios.push([cell, f || v.formula || null, v.result]);
  }));
  cambios.forEach(([cell, f, r]) => { cell.value = f ? { formula: f, result: r } : (r === undefined ? null : r); });
}

export async function generateCiclico(machoteBuffer, titulo, detailRows, loteRows, mermaRows, fechaConteo, nombreContador) {
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(machoteBuffer.slice(0));
  wb.worksheets.forEach(descompartirFormulas);
  const ws = wb.worksheets[0];
  const fisicoCol = detectFisicoCol(ws);

  // Requisito: las filas 1 y 2 (títulos "CONTEO CICLICO", "4 PACK AAK", etc.)
  // NUNCA se modifican. No se escribe ningún título ni encabezado ahí.

  // --- B4 (Fecha de Conteo) y F4 (Contador): solo se escribe el valor, sin tocar
  //     el borde/formato existente de la celda (que ya trae el machote). ---
  if (fechaConteo) {
    const fc = ws.getCell(CFG.FECHA_CELL.row, CFG.FECHA_CELL.col);
    fc.value = fechaConteo;
    fc.numFmt = 'mm-dd-yy';
  }
  if (nombreContador) {
    ws.getCell(CFG.CONTADOR_CELL.row, CFG.CONTADOR_CELL.col).value = nombreContador;
  }

  let detailFirst = CFG.DETAIL_FIRST_ROW;
  let detailLast = CFG.DETAIL_LAST_ROW_INITIAL;
  let loteFirst = CFG.LOTE_FIRST_ROW;
  let loteLast = CFG.LOTE_LAST_ROW_INITIAL;
  let loteTotales = CFG.LOTE_TOTALES_ROW_INITIAL;
  let mermaFirst = CFG.MERMA_FIRST_ROW;
  let mermaLast = CFG.MERMA_LAST_ROW_INITIAL;
  let mermaTotales = CFG.MERMA_TOTALES_ROW_INITIAL;
  let almacenRow = CFG.ALMACEN_ROW_INITIAL;
  let totalRow = CFG.TOTAL_ROW_INITIAL;

  const warnings = [];

  // --- FASE A: expandir la tabla LOTES/EXISTENCIAS OK si hay más de 10 lotes ---
  const loteCapacityInicial = loteLast - loteFirst + 1;
  if (loteRows.length > loteCapacityInicial) {
    const extra = loteRows.length - loteCapacityInicial;
    insertRowsPreservingFormat(ws, loteTotales, extra, loteLast);
    const oldLoteLast = loteLast;
    const oldDetailLast = detailLast;
    loteLast += extra;
    loteTotales += extra;
    mermaFirst += extra;
    mermaLast += extra;
    mermaTotales += extra;
    almacenRow += extra;
    totalRow += extra;
    detailLast += extra; // todo lo que estaba en/después de loteTotales se recorrió, incl. MERMA, ALMACÉN, TOTAL y el resto del detalle
    // Ajustar fórmulas que referían el viejo límite de la tabla de lotes (fila de TOTALES, p.ej. M8:M17)
    extendRangeEnds(ws, oldLoteLast, loteLast);
    // Ajustar fórmulas (SUMIF de LOTES y MERMA, y la fila TOTAL) que referían el viejo límite de la tabla de detalle
    extendRangeEnds(ws, oldDetailLast, detailLast);
  }

  // --- FASE B: expandir la tabla MERMA si hay más de 10 lotes con merma ---
  const mermaCapacityInicial = mermaLast - mermaFirst + 1;
  if (mermaRows.length > mermaCapacityInicial) {
    const extra = mermaRows.length - mermaCapacityInicial;
    insertRowsPreservingFormat(ws, mermaTotales, extra, mermaLast);
    const oldMermaLast = mermaLast;
    const oldDetailLast = detailLast;
    mermaLast += extra;
    mermaTotales += extra;
    almacenRow += extra;
    totalRow += extra;
    detailLast += extra; // todo lo que estaba en/después de mermaTotales se recorrió, incl. ALMACÉN, TOTAL y el resto del detalle
    // Ajustar fórmulas que referían el viejo límite de la tabla MERMA (fila de TOTALES, p.ej. M22:M31)
    extendRangeEnds(ws, oldMermaLast, mermaLast);
    // Ajustar fórmulas (SUMIF y la fila TOTAL) que referían el viejo límite de la tabla de detalle
    extendRangeEnds(ws, oldDetailLast, detailLast);
  }

  // --- FASE C: expandir la tabla de detalle si hay más de 28 renglones ---
  const detailCapacityActual = detailLast - detailFirst + 1;
  let rowsExtended = 0;
  if (detailRows.length > detailCapacityActual) {
    const extra2 = detailRows.length - detailCapacityActual;
    const insertAt = detailLast + 1;
    insertRowsPreservingFormat(ws, insertAt, extra2, detailLast);
    const oldDetailLast2 = detailLast;
    detailLast += extra2;
    totalRow += extra2; // la fila TOTAL (y todo lo que está debajo: Observaciones, pie de página) se recorre hacia abajo
    extendRangeEnds(ws, oldDetailLast2, detailLast);
    rowsExtended = extra2;
  }

  // --- Reparar la fórmula de "EXISTENCIAS ALMACÉN" (LOTES totales + MERMA totales):
  //     sus referencias son celdas puntuales, no un rango, así que extendRangeEnds no
  //     las toca; se reconstruye explícitamente con las filas de totales finales. ---
  {
    const almacenCell = ws.getCell(almacenRow, CFG.ALMACEN_COL);
    const hasFormula = almacenCell.formula || (almacenCell.value && typeof almacenCell.value === 'object' && almacenCell.value.formula);
    if (hasFormula) {
      almacenCell.value = { formula: `+M${loteTotales}+M${mermaTotales}` };
    }
  }

  // --- Reparar las fórmulas de TOTALES de la tabla MERMA (M/N/O): a diferencia de la
  //     tabla LOTES (cuyo rango siempre empieza en la fila 8, que nunca se mueve), el
  //     rango de la tabla MERMA empieza en mermaFirst, que SÍ se recorre hacia abajo
  //     cuando la tabla LOTES crece (FASE A). extendRangeEnds solo ajusta el final del
  //     rango, así que aquí se reconstruyen completas (inicio y final) para evitar que
  //     queden apuntando a las filas equivocadas. ---
  {
    const mermaTotalsCols = [CFG.LOTE_COLS.existencia, CFG.LOTE_COLS.existencia + 1, CFG.LOTE_COLS.existencia + 2]; // M, N, O
    mermaTotalsCols.forEach((col) => {
      const cell = ws.getCell(mermaTotales, col);
      const hasFormula = cell.formula || (cell.value && typeof cell.value === 'object' && cell.value.formula);
      if (hasFormula) {
        const colLetter = String.fromCharCode(64 + col); // 13->M, 14->N, 15->O
        cell.value = { formula: `SUM(${colLetter}${mermaFirst}:${colLetter}${mermaLast})` };
      }
    });
  }

  // --- Columna Tarima: numeración consecutiva (1, 2, 3...) para cada renglón que se rellena ---
  detailRows.forEach((item, i) => {
    const r = detailFirst + i;
    if (r > detailLast) return;
    ws.getCell(r, CFG.DETAIL_COLS.tarima).value = i + 1;
  });

  // --- Tabla principal: Id QR, Clave, Descripción, Cantidad, Lote, Ubicación ---
  detailRows.forEach((item, i) => {
    const r = detailFirst + i;
    if (r > detailLast) return; // seguridad
    ws.getCell(r, CFG.DETAIL_COLS.id_qr).value = item.id_qr || null;
    ws.getCell(r, CFG.DETAIL_COLS.sku).value = item.sku || null;
    ws.getCell(r, CFG.DETAIL_COLS.descripcion).value = item.descripcion || null;
    ws.getCell(r, CFG.DETAIL_COLS.cantidad).value = (item.cantidad !== '' && item.cantidad !== null && item.cantidad !== undefined) ? item.cantidad : null;
    ws.getCell(r, CFG.DETAIL_COLS.lote).value = item.lote || null;
    ws.getCell(r, CFG.DETAIL_COLS.ubicacion).value = item.ubicacion || null;
    // NUEVO: conteo físico capturado desde el celular y observaciones
    if (item.fisico !== null && item.fisico !== undefined && item.fisico !== '') {
      ws.getCell(r, fisicoCol).value = Number(item.fisico);
    }
    if (item.obs) ws.getCell(r, CFG.OBS_COL).value = item.obs;
  });

  // --- Columna I (Comentarios/Observaciones): por defecto NO se toca. Se deja tal cual
  //     viene en el machote — renglón por renglón, sin combinar celdas, con sus bordes
  //     originales. Si en algún momento se necesita volver a combinarla en una sola
  //     celda, activa CFG.OBS_MERGE_ENABLED. ---
  if (CFG.OBS_MERGE_ENABLED) {
    const obsCol = CFG.OBS_COL;
    const obsTop = CFG.OBS_INCLUDE_HEADER_ROW ? CFG.OBS_HEADER_ROW : detailFirst;
    // Conservar el texto del encabezado si existe, para no perderlo al combinar.
    const headerCell = CFG.OBS_INCLUDE_HEADER_ROW ? ws.getCell(CFG.OBS_HEADER_ROW, obsCol) : null;
    const headerValue = headerCell ? headerCell.value : null;

    // Desmerge CUALQUIER combinación existente que se cruce con la columna de Observaciones
    // dentro de este rango de filas, aunque abarque otras columnas. Sin esto, mergeCells
    // puede fallar en silencio.
    const merges = (ws.model && ws.model.merges) ? ws.model.merges.slice() : [];
    merges.forEach(rangeStr => {
      const r = parseRange(rangeStr);
      const colOverlap = obsCol >= r.minCol && obsCol <= r.maxCol;
      const rowOverlap = !(r.maxRow < obsTop || r.minRow > detailLast);
      if (colOverlap && rowOverlap) {
        try { ws.unMergeCells(rangeStr); } catch (e) { /* ya estaba deshecha */ }
      }
    });

    // Limpiar valores residuales de las celdas que quedarán "debajo" de la combinación
    // (mergeCells requiere que solo la celda ancla conserve el valor).
    for (let r = obsTop; r <= detailLast; r++) {
      if (r === obsTop) continue;
      ws.getCell(r, obsCol).value = null;
    }
    if (headerCell) headerCell.value = headerValue;

    try {
      ws.mergeCells(rangeToStr(obsCol, obsTop, obsCol, detailLast));
    } catch (e) {
      warnings.push(`'${titulo}': no se pudo combinar la columna de Observaciones automáticamente (${e.message}); revísala manualmente en el archivo generado.`);
    }
  }

  // --- Tabla LOTES / EXISTENCIAS OK: columna L (lote), columna M (existencia) ---
  const loteCapacityFinal = loteLast - loteFirst + 1;
  const lotesTruncated = loteRows.length > loteCapacityFinal;
  loteRows.slice(0, loteCapacityFinal).forEach(([lote, existencia], i) => {
    const r = loteFirst + i;
    ws.getCell(r, CFG.LOTE_COLS.lote).value = lote;
    ws.getCell(r, CFG.LOTE_COLS.existencia).value = existencia;
    // N (WMS), O (FÍSICO) y P (DIFERENCIA) conservan su fórmula original del machote.
  });

  // --- Tabla MERMA: columna L (lote), columna M (RECHAZADO/CADUCADO/DAÑADO) ---
  const mermaCapacityFinal = mermaLast - mermaFirst + 1;
  const mermaTruncated = mermaRows.length > mermaCapacityFinal;
  mermaRows.slice(0, mermaCapacityFinal).forEach(([lote, existencia], i) => {
    const r = mermaFirst + i;
    ws.getCell(r, CFG.LOTE_COLS.lote).value = lote;
    ws.getCell(r, CFG.LOTE_COLS.existencia).value = existencia;
    // N (WMS), O (REGISTRO) conservan su fórmula original del machote.
  });

  if (rowsExtended > 0) {
    warnings.push(`'${titulo}': se agregaron ${rowsExtended} fila(s) extra para dar cabida a ${detailRows.length} renglón(es).`);
  }
  if (loteRows.length > loteCapacityInicial) {
    warnings.push(`'${titulo}': la tabla LOTES/EXISTENCIAS se expandió para dar cabida a los ${loteRows.length} lotes distintos, respetando la fila de totales.`);
  }
  if (lotesTruncated) {
    warnings.push(`'${titulo}': no fue posible ubicar todos los lotes en la tabla LOTES/EXISTENCIAS (${loteRows.length}); revisa el archivo generado.`);
  }
  if (mermaRows.length > mermaCapacityInicial) {
    warnings.push(`'${titulo}': la tabla MERMA se expandió para dar cabida a los ${mermaRows.length} lotes con merma, respetando la fila de totales.`);
  }
  if (mermaTruncated) {
    warnings.push(`'${titulo}': no fue posible ubicar todos los lotes en la tabla MERMA (${mermaRows.length}); revisa el archivo generado.`);
  }

  fijarImpresion(ws); // al imprimir el Excel solo sale la hoja de conteo (A:I)
  const arrayBuffer = await wb.xlsx.writeBuffer();
  return { buffer: arrayBuffer, warnings };
}

// ---------------------------------------------------------------------
// Exportar el plan del mes a Excel (Programa de Conteos + Catálogo ABC + KPI)
// ---------------------------------------------------------------------
export async function exportarPlan({ mes, conteos, catalogo, evaluar, kpi, abc, nomCampo }) {
  const wb = new ExcelJS.Workbook();
  const head = (ws, cols) => {
    ws.columns = cols.map(c => ({ header: c[0], key: c[1], width: c[2] || 14 }));
    const h = ws.getRow(1);
    h.font = { bold: true, color: { argb: 'FFFFFFFF' } };
    h.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF1F5FA8' } };
    ws.views = [{ state: 'frozen', ySplit: 1 }];
  };
  const ws = wb.addWorksheet('Programa de Conteos');
  head(ws, [['Día', 'dia', 6], ['Fecha', 'fecha', 12], ['Sem.', 'sem', 6], ['Código', 'sku', 16], ['Producto', 'producto', 38], ['Clase', 'clase', 7], ['Exist. base', 'base'], ['Exist. WMS al conteo', 'wms'], [nomCampo || 'Exist. almacén', 'alm'], ['Conteo físico', 'fisico'], ['Diferencia', 'dif'], ['% Exactitud', 'exact'], ['Estatus', 'estatus', 20], ['Causa raíz', 'causa', 26], ['Responsable', 'responsable', 18], ['Observaciones / Reconteo', 'obs', 30], ['Origen', 'origen', 12]]);
  for (const c of conteos) {
    const e = evaluar(c, abc);
    const row = ws.addRow({ ...c, alm: c.alm ?? null, fecha: c.fecha, dif: e.dif, exact: e.exact, estatus: e.estatus, wms: c.wms === '' ? null : c.wms, fisico: c.fisico === '' ? null : c.fisico });
    row.getCell('exact').numFmt = '0.0%';
    if (e.estatus === 'Fuera de tolerancia') row.getCell('estatus').font = { color: { argb: 'FFC0392B' }, bold: true };
  }
  ws.autoFilter = { from: 'A1', to: 'Q1' };

  const wc = wb.addWorksheet('Catálogo ABC');
  head(wc, [['#', 'rank', 5], ['Código', 'sku', 16], ['Producto', 'producto', 38], ['Existencia base', 'base'], ['% partic.', 'part'], ['% acumulado', 'acum'], ['Clase', 'clase', 7], ['Conteos/mes', 'conteosMes'], ['Programados', 'prog'], ['Ejecutados', 'ejec']]);
  for (const c of catalogo) {
    const mine = conteos.filter(x => x.sku === c.sku);
    const r = wc.addRow({ ...c, prog: mine.length, ejec: mine.filter(x => x.fisico !== null && x.fisico !== '' && x.fisico !== undefined).length });
    r.getCell('part').numFmt = '0.00%'; r.getCell('acum').numFmt = '0.00%';
  }

  const wk = wb.addWorksheet('Tablero KPI');
  wk.columns = [{ width: 46 }, { width: 16 }];
  [['TABLERO — ' + mes, ''], ['Conteos programados', kpi.prog], ['Conteos ejecutados', kpi.ejec], ['% cumplimiento', kpi.cumpl], ['ERI por registro', kpi.eriReg], ['ERI por pieza', kpi.eriPza], ['Exactos', kpi.exactos], ['Dentro de tolerancia', kpi.dentro], ['Fuera de tolerancia', kpi.fuera], ['Vencidos sin contar', kpi.vencidos]]
    .forEach((r, i) => { const row = wk.addRow(r); if (i === 0) row.font = { bold: true, size: 14 }; if ([3, 4, 5].includes(i)) row.getCell(2).numFmt = '0.0%'; });
  return wb.xlsx.writeBuffer();
}

export function readFileAsArrayBuffer(file) {
  return new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(r.result);
    r.onerror = () => reject(r.error);
    r.readAsArrayBuffer(file);
  });
}

// ---------------------------------------------------------------------
// Formato de cíclico: área de impresión y vista para imprimir.
// Solo se imprimen las columnas de la hoja de conteo (A a I); las tablas
// de la derecha (lotes, merma, comentarios) se llenan pero no se imprimen.
// ---------------------------------------------------------------------
export const COLS_IMPRESION = 9; // A..I

function ultimaFilaImpresion(ws) {
  let last = 1;
  ws.eachRow({ includeEmpty: true }, (row, r) => {
    for (let c = 1; c <= COLS_IMPRESION; c++) {
      const cell = row.getCell(c);
      const b = cell.border || {};
      if ((cell.value !== null && cell.value !== undefined && cell.value !== '') || b.top || b.bottom || b.left || b.right) { last = Math.max(last, r); break; }
    }
  });
  (ws.model.merges || []).forEach(m => { const r = parseRange(m); if (r.minCol <= COLS_IMPRESION) last = Math.max(last, r.maxRow); });
  return last;
}

// Deja lista el área de impresión (A1:I última fila) y que quepa a lo ancho.
export function fijarImpresion(ws) {
  const last = ultimaFilaImpresion(ws);
  ws.pageSetup = { ...(ws.pageSetup || {}), printArea: `A1:I${last}`, fitToPage: true, fitToWidth: 1, fitToHeight: 0, orientation: ws.pageSetup?.orientation || 'portrait' };
  return last;
}

const BORDE = { thin: '1px solid', hair: '1px solid', medium: '2px solid', thick: '3px solid', double: '3px double', dotted: '1px dotted', dashed: '1px dashed', mediumDashed: '2px dashed', dashDot: '1px dashed', mediumDashDot: '2px dashed', slantDashDot: '2px dashed' };
const color = (c, def) => { if (!c) return def; if (c.argb && c.argb.length === 8) return '#' + c.argb.slice(2); if (c.argb) return '#' + c.argb; if (c.theme === 1 || c.theme === 0) return c.theme === 1 ? '#000' : '#fff'; return def; };
const escH = (s) => String(s ?? '').replace(/[&<>"]/g, ch => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[ch]));

function valorVisible(ws, cell) {
  let v = cell.value;
  if (v === null || v === undefined) return '';
  if (typeof v === 'object' && !(v instanceof Date)) {
    if (v.richText) return v.richText.map(t => t.text).join('');
    if (v.formula || v.sharedFormula) {
      const f = v.formula || '';
      const m = /^\+?SUM\((\$?[A-Z]+\$?\d+):(\$?[A-Z]+\$?\d+)\)$/i.exec(f.replace(/\s/g, ''));
      if (m) { // suma simple: se calcula para que salga el total en la hoja
        const r = parseRange(m[1].replace(/\$/g, '') + ':' + m[2].replace(/\$/g, ''));
        let s = 0, hay = false;
        for (let rr = r.minRow; rr <= r.maxRow; rr++) for (let cc = r.minCol; cc <= r.maxCol; cc++) { const x = ws.getCell(rr, cc).value; if (typeof x === 'number') { s += x; hay = true; } }
        return hay ? s : '';
      }
      return v.result !== undefined && typeof v.result !== 'object' ? v.result : '';
    }
    if (v.text) return v.text;
    if (v.hyperlink) return v.text || v.hyperlink;
    return '';
  }
  return v;
}
function texto(v, numFmt) {
  if (v instanceof Date) return v.toLocaleDateString('es-MX', { day: '2-digit', month: '2-digit', year: 'numeric', timeZone: 'UTC' });
  if (typeof v === 'number') return Number.isInteger(v) ? v.toLocaleString('es-MX') : v.toLocaleString('es-MX', { maximumFractionDigits: 2 });
  return String(v);
}

// Convierte la hoja (ya llena) en HTML con su formato: anchos, altos, celdas
// combinadas, bordes, rellenos, letra, alineación y el logo.
export async function hojaHtml(buffer) {
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(buffer.slice ? buffer.slice(0) : buffer);
  const ws = wb.worksheets[0];
  const last = ultimaFilaImpresion(ws);
  const colW = []; for (let c = 1; c <= COLS_IMPRESION; c++) { const w = ws.getColumn(c).width; colW.push(Math.round((w || 8.43) * 7 + 5)); }
  const rowH = []; for (let r = 1; r <= last; r++) { const hgt = ws.getRow(r).height; rowH.push(Math.round((hgt || 15) * 4 / 3)); }
  const merges = (ws.model.merges || []).map(parseRange).filter(m => m.minCol <= COLS_IMPRESION && m.minRow <= last);
  const tapada = new Set(), ancla = new Map();
  merges.forEach(m => {
    const maxC = Math.min(m.maxCol, COLS_IMPRESION), maxR = Math.min(m.maxRow, last);
    ancla.set(`${m.minRow},${m.minCol}`, { rs: maxR - m.minRow + 1, cs: maxC - m.minCol + 1, m });
    for (let r = m.minRow; r <= maxR; r++) for (let c = m.minCol; c <= maxC; c++) if (r !== m.minRow || c !== m.minCol) tapada.add(`${r},${c}`);
  });
  const borde = (b) => b && b.style ? `${BORDE[b.style] || '1px solid'} ${color(b.color, '#000')}` : '';
  let filas = '';
  for (let r = 1; r <= last; r++) {
    let tds = '';
    for (let c = 1; c <= COLS_IMPRESION; c++) {
      if (tapada.has(`${r},${c}`)) continue;
      const cell = ws.getCell(r, c);
      const a = ancla.get(`${r},${c}`);
      const st = [];
      const f = cell.font || {};
      if (f.bold) st.push('font-weight:700'); if (f.italic) st.push('font-style:italic');
      if (f.size) st.push(`font-size:${f.size}pt`); if (f.color) st.push(`color:${color(f.color, '#000')}`);
      if (f.underline) st.push('text-decoration:underline');
      const fill = cell.fill;
      if (fill && fill.type === 'pattern' && fill.pattern === 'solid') { const bg = color(fill.fgColor, ''); if (bg) st.push(`background:${bg}`); }
      // bordes: en celdas combinadas se toman del borde exterior
      const bR = a ? ws.getCell(r, Math.min(a.m.maxCol, COLS_IMPRESION)) : cell, bB = a ? ws.getCell(Math.min(a.m.maxRow, last), c) : cell;
      const bd = cell.border || {};
      if (bd.top) st.push(`border-top:${borde(bd.top)}`); if (bd.left) st.push(`border-left:${borde(bd.left)}`);
      if ((bR.border || {}).right) st.push(`border-right:${borde(bR.border.right)}`);
      if ((bB.border || {}).bottom) st.push(`border-bottom:${borde(bB.border.bottom)}`);
      const al = cell.alignment || {};
      const v = valorVisible(ws, cell);
      const hz = al.horizontal || (typeof v === 'number' ? 'right' : 'left');
      st.push(`text-align:${hz === 'centerContinuous' ? 'center' : hz}`);
      st.push(`vertical-align:${al.vertical === 'top' ? 'top' : al.vertical === 'middle' ? 'middle' : 'bottom'}`);
      if (al.wrapText) st.push('white-space:normal'); 
      tds += `<td${a ? ` rowspan="${a.rs}" colspan="${a.cs}"` : ''} style="${st.join(';')}">${escH(texto(v, cell.numFmt))}</td>`;
    }
    filas += `<tr style="height:${rowH[r - 1]}px">${tds}</tr>`;
  }
  // logo / imágenes dentro de A:I
  let imgs = '';
  const left = (col, off) => colW.slice(0, col).reduce((s, x) => s + x, 0) + (off || 0) / 9525;
  const top = (row, off) => rowH.slice(0, row).reduce((s, x) => s + x, 0) + (off || 0) / 9525;
  for (const im of (ws.getImages ? ws.getImages() : [])) {
    try {
      const tl = im.range.tl; if (tl.nativeCol >= COLS_IMPRESION) continue;
      const img = wb.getImage(Number(im.imageId)); if (!img || !img.buffer) continue;
      const u8 = img.buffer instanceof Uint8Array ? img.buffer : new Uint8Array(img.buffer);
      let bin = ''; for (let i = 0; i < u8.length; i += 0x8000) bin += String.fromCharCode.apply(null, u8.subarray(i, i + 0x8000));
      const x = left(tl.nativeCol, tl.nativeColOff), y = top(tl.nativeRow, tl.nativeRowOff);
      let w, hh;
      if (im.range.br) { w = left(im.range.br.nativeCol, im.range.br.nativeColOff) - x; hh = top(im.range.br.nativeRow, im.range.br.nativeRowOff) - y; }
      else if (im.range.ext) { w = im.range.ext.width; hh = im.range.ext.height; }
      imgs += `<img src="data:image/${img.extension || 'png'};base64,${btoa(bin)}" style="position:absolute;left:${x}px;top:${y}px;${w ? `width:${w}px;` : ''}${hh ? `height:${hh}px;` : ''}object-fit:contain">`;
    } catch (e) { console.warn('imagen', e); }
  }
  const ancho = colW.reduce((s, x) => s + x, 0);
  return { ancho, html: `<div class="xsheet" style="width:${ancho}px"><table class="xs"><colgroup>${colW.map(w => `<col style="width:${w}px">`).join('')}</colgroup><tbody>${filas}</tbody></table>${imgs}</div>` };
}
