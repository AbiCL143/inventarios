// =====================================================================
// store.js — Capa de datos
// ---------------------------------------------------------------------
// • Todo se guarda primero en IndexedDB (en el navegador): la app abre y
//   responde al instante, incluso sin internet.
// • Si hay configuración de Firebase y sesión iniciada, cada cambio se
//   sube a Firestore y los cambios de otros dispositivos (celular/PC)
//   llegan en vivo. Solo se descargan documentos que cambiaron desde la
//   última sincronización (consulta por _srv), para gastar pocas lecturas.
// • Los archivos ya leídos (inventario WMS, existencias, formato de cíclico,
//   cargas y descargas) se guardan en el equipo ("files") y además se suben
//   comprimidos y en partes a la colección "archivos", para que el celular y
//   las otras cuentas los reciban solos.
// =====================================================================
import { FIREBASE_CONFIG } from './firebase-config.js';

const DB_NAME = 'suite-inventarios';
const DB_VER = 1;
export const SYNCED = ['ajustes', 'planes', 'conteos', 'ciclicos', 'capturas', 'archivos'];
// Espacio compartido en la nube: todas las cuentas autorizadas en las reglas
// de Firestore ven y editan los mismos planes, cíclicos y capturas.
const ESPACIO = 'principal';
const ruta = (col) => ['equipos', ESPACIO, col];

let idb = null;
const cache = {};            // col -> Map(id -> doc)
const listeners = new Set(); // cambios de datos
const statusListeners = new Set();
const status = { mode: FIREBASE_CONFIG ? 'conectando' : 'local', user: null, pending: 0, online: navigator.onLine, error: '' };

SYNCED.forEach(c => cache[c] = new Map());

function req2p(r) { return new Promise((res, rej) => { r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); }); }
function tx(stores, mode = 'readonly') { return idb.transaction(stores, mode); }

function openDB() {
  return new Promise((res, rej) => {
    const r = indexedDB.open(DB_NAME, DB_VER);
    r.onupgradeneeded = () => {
      const db = r.result;
      if (!db.objectStoreNames.contains('docs')) {
        const s = db.createObjectStore('docs', { keyPath: 'k' });
        s.createIndex('col', 'col');
      }
      if (!db.objectStoreNames.contains('files')) db.createObjectStore('files', { keyPath: 'key' });
      if (!db.objectStoreNames.contains('meta')) db.createObjectStore('meta', { keyPath: 'key' });
    };
    r.onsuccess = () => res(r.result);
    r.onerror = () => rej(r.error);
  });
}

function emit(col, ids, remote) { listeners.forEach(fn => { try { fn({ col, ids, remote }); } catch (e) { console.error(e); } }); }
function emitStatus() {
  status.pending = 0;
  SYNCED.forEach(c => cache[c].forEach(d => { if (d._dirty) status.pending++; }));
  statusListeners.forEach(fn => { try { fn({ ...status }); } catch (e) { console.error(e); } });
}

export const Store = {
  status: () => ({ ...status }),
  on(fn) { listeners.add(fn); return () => listeners.delete(fn); },
  onStatus(fn) { statusListeners.add(fn); fn({ ...status }); return () => statusListeners.delete(fn); },

  async init({ cloud: useCloud = true } = {}) {
    idb = await openDB();
    const rows = await req2p(tx('docs').objectStore('docs').getAll());
    rows.forEach(r => { if (cache[r.col]) cache[r.col].set(r.id, r.data); });
    if (useCloud) armarArchivos().catch(e => console.warn('archivos', e));
    window.addEventListener('online', () => { status.online = true; emitStatus(); pushDirty(); });
    window.addEventListener('offline', () => { status.online = false; emitStatus(); });
    emitStatus();
    if (FIREBASE_CONFIG && useCloud) startCloud().catch(e => { status.mode = 'error'; status.error = e.message; emitStatus(); console.error(e); });
  },

  all(col, includeDeleted = false) {
    const out = [];
    cache[col].forEach(d => { if (includeDeleted || !d._del) out.push(d); });
    return out;
  },
  get(col, id) { const d = cache[col].get(id); return d && !d._del ? d : null; },

  async putMany(col, docs) {
    if (!docs.length) return;
    const now = Date.now();
    const t = tx('docs', 'readwrite');
    const s = t.objectStore('docs');
    const ids = [];
    for (const d0 of docs) {
      const d = { ...d0, _upd: now, _dirty: true };
      if (!d.id) throw new Error('Documento sin id en ' + col);
      cache[col].set(d.id, d);
      s.put({ k: col + '/' + d.id, col, id: d.id, data: d });
      ids.push(d.id);
    }
    await new Promise((res, rej) => { t.oncomplete = res; t.onerror = () => rej(t.error); });
    emit(col, ids, false);
    emitStatus();
    pushDirty();
  },
  put(col, doc) { return this.putMany(col, [doc]); },
  async delMany(col, ids) {
    const docs = ids.map(id => cache[col].get(id)).filter(Boolean).map(d => ({ id: d.id, _del: true }));
    return this.putMany(col, docs);
  },
  del(col, id) { return this.delMany(col, [id]); },

  // Pregunta directo al servidor (no a la copia local). Falla si no hay internet o sesión.
  async consultar(col, campo, valores) {
    const { fs, db, uid } = cloud;
    if (!uid) throw new Error('Sin sesión');
    const out = [];
    for (let i = 0; i < valores.length; i += 30) {
      const snap = await fs.getDocsFromServer(fs.query(fs.collection(db, ...ruta(col)), fs.where(campo, 'in', valores.slice(i, i + 30))));
      snap.docs.forEach(d => { const x = { ...d.data(), id: d.id }; if (!x._del) out.push(x); });
    }
    return out;
  },

  // ---- archivos locales (no se sincronizan) ----
  async getFile(key) { const r = await req2p(tx('files').objectStore('files').get(key)); return r ? r.val : null; },
  async setFile(key, val, { compartir = true } = {}) {
    if (val && compartir) val = { ...val, _ver: Date.now() + '-' + Math.random().toString(36).slice(2, 7) };
    await req2p(tx('files', 'readwrite').objectStore('files').put({ key, val }));
    emit('files', [key], false);
    if (val && compartir && FIREBASE_CONFIG) await subirArchivo(key, val).catch(e => { status.error = 'No se pudo compartir el archivo: ' + e.message; emitStatus(); console.error(e); });
  },

  // Quita un archivo aquí y en la nube (los demás equipos también lo quitan).
  async quitarFile(key) {
    await req2p(tx('files', 'readwrite').objectStore('files').delete(key));
    emit('files', [key], false);
    const meta = cache.archivos.get(key);
    if (meta && !meta._del) { const ids = [key]; for (let i = 0; i < (meta.partes || 0); i++) ids.push(`${key}~${i}`); await this.delMany('archivos', ids); }
  },

  // Quita un archivo de un día anterior, aquí y en la nube. Antes le pregunta a la nube: si otro equipo
  // ya cargó el de hoy, ese no se toca. Sin internet falla y se intenta después.
  async quitarVencido(key) {
    if (FIREBASE_CONFIG) {
      const [meta] = await this.consultar('archivos', 'id', [key]);
      if (meta && vencido(key, meta)) {
        const ids = [key]; for (let i = 0; i < (meta.partes || 0); i++) ids.push(`${key}~${i}`);
        await this.putMany('archivos', ids.map(id => ({ id, _del: true })));
      }
    }
    if (vencido(key, await this.getFile(key))) await req2p(tx('files', 'readwrite').objectStore('files').delete(key));
  },

  // ---- sesión ----
  signIn: () => cloud.signIn ? cloud.signIn() : Promise.reject(new Error('Firebase no está configurado')),
  signOut: () => cloud.signOut ? cloud.signOut() : Promise.resolve(),
  cloudConfigured: !!FIREBASE_CONFIG,
};

// =====================================================================
// Sincronización con Firestore
// =====================================================================
const cloud = {};

async function putLocalRaw(col, docs) {
  const t = tx('docs', 'readwrite');
  const s = t.objectStore('docs');
  docs.forEach(d => { cache[col].set(d.id, d); s.put({ k: col + '/' + d.id, col, id: d.id, data: d }); });
  await new Promise((res, rej) => { t.oncomplete = res; t.onerror = () => rej(t.error); });
}
async function getMeta(key) { const r = await req2p(tx('meta').objectStore('meta').get(key)); return r ? r.val : null; }
async function setMeta(key, val) { await req2p(tx('meta', 'readwrite').objectStore('meta').put({ key, val })); }

async function startCloud() {
  const [appM, authM, fs] = await Promise.all([
    import('../lib/firebase-app.js'),
    import('../lib/firebase-auth.js'),
    import('../lib/firebase-firestore.js'),
  ]);
  const app = appM.initializeApp(FIREBASE_CONFIG);
  const auth = authM.getAuth(app);
  const db = fs.initializeFirestore(app, {
    ignoreUndefinedProperties: true,
    localCache: fs.persistentLocalCache({ tabManager: fs.persistentMultipleTabManager() }),
  });
  cloud.fs = fs; cloud.db = db;

  cloud.signIn = async () => {
    const p = new authM.GoogleAuthProvider();
    try { await authM.signInWithPopup(auth, p); }
    catch (e) {
      if (/popup/i.test(e.code || '')) return authM.signInWithRedirect(auth, p);
      throw e;
    }
  };
  cloud.signOut = () => authM.signOut(auth);

  let unsubs = [];
  authM.onAuthStateChanged(auth, async (user) => {
    unsubs.forEach(u => u()); unsubs = [];
    cloud.uid = user ? user.uid : null;
    status.user = user ? { name: user.displayName, email: user.email, photo: user.photoURL } : null;
    status.mode = user ? 'nube' : 'sin-sesion';
    emitStatus();
    if (!user) return;
    status.error = '';
    await migrar(user).catch(e => console.warn('migración', e));
    for (const col of SYNCED) unsubs.push(await listen(col));
    pushDirty();
  });
}

async function listen(col) {
  const { fs, db } = cloud;
  const metaKey = `lastSrv:${ESPACIO}:${col}`;
  let lastSrv = (await getMeta(metaKey)) || 0;
  // margen de 2 min para no perder cambios por desfase de relojes
  const q = fs.query(fs.collection(db, ...ruta(col)), fs.where('_srv', '>', fs.Timestamp.fromMillis(Math.max(0, lastSrv - 120000))));
  let primera = false;
  return fs.onSnapshot(q, { includeMetadataChanges: false }, async (snap) => {
    const incoming = [];
    let maxSrv = lastSrv;
    snap.docChanges().forEach(ch => {
      if (ch.type === 'removed') return;
      if (ch.doc.metadata.hasPendingWrites) return; // es un cambio propio aún no confirmado
      const data = ch.doc.data({ serverTimestamps: 'estimate' });
      const srv = data._srv && data._srv.toMillis ? data._srv.toMillis() : 0;
      if (srv > maxSrv) maxSrv = srv;
      delete data._srv;
      data.id = ch.doc.id;
      const local = cache[col].get(data.id);
      if (local && (local._upd || 0) > (data._upd || 0)) return; // lo local es más nuevo
      incoming.push(data);
    });
    if (incoming.length) {
      await putLocalRaw(col, incoming);
      emit(col, incoming.map(d => d.id), true);
      if (col === 'archivos') armarArchivos().catch(e => console.warn('archivos', e));
    }
    if (maxSrv > lastSrv) { lastSrv = maxSrv; setMeta(metaKey, lastSrv); }
    if (col === 'archivos' && !primera) { primera = true; compartirPendientes().catch(e => console.warn('archivos', e)); }
    if (status.mode !== 'nube') { status.mode = 'nube'; }
    emitStatus();
  }, (err) => { status.mode = 'error'; status.error = msgError(err); emitStatus(); console.error(err); });
}

function msgError(e) {
  if (/permission|insufficient/i.test((e && (e.code || '')) + ' ' + (e && e.message || '')))
    return `La cuenta ${status.user?.email || ''} no tiene permiso todavía. Hay que agregar ese correo en las reglas de Firestore (lista de correos autorizados).`;
  return e && e.message || String(e);
}

// Una sola vez por cuenta y dispositivo: pasa al espacio compartido lo que había
// en la carpeta personal anterior (users/{uid}) y lo guardado en este dispositivo.
async function migrar(user) {
  const key = `migrado:${ESPACIO}:${user.uid}`;
  if (await getMeta(key)) return;
  const { fs, db } = cloud;
  for (const col of SYNCED) {
    const byId = new Map();
    try {
      const snap = await fs.getDocs(fs.collection(db, 'users', user.uid, col));
      snap.docs.forEach(d => { const x = d.data(); delete x._srv; x.id = d.id; byId.set(d.id, x); });
    } catch (e) { /* sin carpeta anterior o sin permiso: no pasa nada */ }
    cache[col].forEach((d, id) => { const o = byId.get(id); if (!o || (d._upd || 0) >= (o._upd || 0)) byId.set(id, d); });
    const docs = [...byId.values()].map(d => ({ ...d, _dirty: true }));
    if (docs.length) { await putLocalRaw(col, docs); emit(col, docs.map(d => d.id), true); }
  }
  await setMeta(key, 1);
}

let pushing = false;
// Envía un lote; si Firestore lo rechaza, reintenta documento por documento para
// que un registro con problema no impida subir los demás.
function enviarLote(col, chunk, reintentar) {
  const { fs, db } = cloud;
  const b = fs.writeBatch(db);
  try {
    chunk.forEach(d => {
      inflight.set(col + '/' + d.id, d._upd);
      const { _dirty, ...clean } = d;
      b.set(fs.doc(db, ...ruta(col), d.id), { ...clean, _srv: fs.serverTimestamp() });
    });
  } catch (e) {
    chunk.forEach(d => inflight.delete(col + '/' + d.id));
    if (reintentar && chunk.length > 1) { chunk.forEach(d => enviarLote(col, [d], false)); return; }
    status.error = `${col}/${chunk[0]?.id}: ${msgError(e)}`; emitStatus(); console.error(e); return;
  }
  // Con la caché persistente, el lote queda encolado aunque no haya internet.
  b.commit().then(async () => {
    const done = chunk.filter(d => cache[col].get(d.id) && cache[col].get(d.id)._upd === d._upd)
      .map(d => { const { _dirty, ...c } = cache[col].get(d.id); return c; });
    await putLocalRaw(col, done);
    emitStatus();
  }).catch(e => {
    chunk.forEach(d => inflight.delete(col + '/' + d.id));
    if (reintentar && chunk.length > 1 && !/permission|insufficient/i.test(String(e && (e.code || e.message)))) { chunk.forEach(d => enviarLote(col, [d], false)); return; }
    status.error = msgError(e); emitStatus(); console.error(e);
  });
}
const inflight = new Map(); // 'col/id' -> _upd ya enviado (evita reenviar lo mismo sin internet)
async function pushDirty() {
  if (!cloud.uid || pushing) return;
  pushing = true;
  try {
    const { fs, db } = cloud;
    for (const col of SYNCED) {
      const dirty = [];
      cache[col].forEach(d => { if (d._dirty && inflight.get(col + '/' + d.id) !== d._upd) dirty.push(d); });
      // Lotes de máx. 400 escrituras y ~6 MB (límites de Firestore: 500 y 10 MB).
      // Un documento de más de ~1 MB no se puede guardar: se avisa y no frena a los demás.
      const lotes = []; let cur = [], peso = 0;
      for (const d of dirty) {
        const n = JSON.stringify(d).length;
        if (n > 1000000) { status.error = `Un registro de ${col} es demasiado grande para la nube (${Math.round(n / 1024)} KB): ${d.titulo || d.id}`; emitStatus(); continue; }
        if (cur.length && (cur.length >= 400 || peso + n > 6000000)) { lotes.push(cur); cur = []; peso = 0; }
        cur.push(d); peso += n;
      }
      if (cur.length) lotes.push(cur);
      for (const chunk of lotes) enviarLote(col, chunk, true);
    }
  } finally { pushing = false; }
}

// =====================================================================
// Archivos compartidos: JSON → gzip → base64, en partes de ~600 KB
// (el límite de Firestore es 1 MB por documento).
// =====================================================================
const PARTE = 600000;
const ab2b64 = (ab) => { const u = new Uint8Array(ab); let s = ''; for (let i = 0; i < u.length; i += 0x8000) s += String.fromCharCode.apply(null, u.subarray(i, i + 0x8000)); return btoa(s); };
const b642ab = (b) => { const s = atob(b); const u = new Uint8Array(s.length); for (let i = 0; i < s.length; i++) u[i] = s.charCodeAt(i); return u.buffer; };
async function comprimir(val) {
  const json = JSON.stringify(val, (k, x) => x instanceof ArrayBuffer ? { __ab: ab2b64(x) } : (ArrayBuffer.isView(x) ? { __ab: ab2b64(x.buffer.slice(x.byteOffset, x.byteOffset + x.byteLength)) } : x));
  const gz = await new Response(new Blob([json]).stream().pipeThrough(new CompressionStream('gzip'))).arrayBuffer();
  return ab2b64(gz);
}
async function descomprimir(b64) {
  const txt = await new Response(new Blob([b642ab(b64)]).stream().pipeThrough(new DecompressionStream('gzip'))).text();
  return JSON.parse(txt, (k, x) => (x && typeof x === 'object' && typeof x.__ab === 'string') ? b642ab(x.__ab) : x);
}
async function subirArchivo(key, val) {
  const data = await comprimir(val);
  const partes = Math.max(1, Math.ceil(data.length / PARTE));
  const prev = cache.archivos.get(key);
  const docs = [{ id: key, ver: val._ver, partes, nombre: val.nombre || '', fecha: val.fecha || Date.now(), resumen: val.resumen || '', tam: data.length }];
  for (let i = 0; i < partes; i++) docs.push({ id: `${key}~${i}`, ver: val._ver, data: data.slice(i * PARTE, (i + 1) * PARTE) });
  await Store.putMany('archivos', docs);
  const sobran = [];
  for (let i = partes; i < (prev && !prev._del ? prev.partes : 0); i++) sobran.push(`${key}~${i}`);
  if (sobran.length) await Store.delMany('archivos', sobran);
}
// Archivos del día: al cambiar la fecha dejan de valer y no se vuelven a bajar ni a subir.
export const DIARIOS = ['inventario', 'existencias', 'kardex'];
const diaLocal = (ms) => { const d = new Date(ms || 0); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };
export const vencido = (key, o) => DIARIOS.includes(key) && !!o && diaLocal(o.fecha) < diaLocal(Date.now());
let armando = false, otraVez = false;
async function armarArchivos() {
  if (armando) { otraVez = true; return; }
  armando = true;
  try {
    do {
      otraVez = false;
      for (const meta of cache.archivos.values()) {
        if (meta.id.includes('~')) continue;
        if (meta._del) {
          const loc = await Store.getFile(meta.id);
          if (loc && loc._ver && !meta._dirty && !((loc.fecha || 0) > (meta._upd || 0))) { await req2p(tx('files', 'readwrite').objectStore('files').delete(meta.id)); emit('files', [meta.id], true); }
          continue;
        }
        if (!meta.ver || vencido(meta.id, meta)) continue;
        const local = await Store.getFile(meta.id);
        if (local && local._ver === meta.ver) continue;
        // Lo cargado aquí es más reciente que la copia de la nube (todavía no se sube): no se pisa.
        if (local && (local.fecha || 0) > (meta.fecha || 0)) continue;
        const partes = [];
        for (let i = 0; i < meta.partes; i++) { const d = cache.archivos.get(`${meta.id}~${i}`); if (!d || d._del || d.ver !== meta.ver) { partes.length = 0; break; } partes.push(d.data); }
        if (partes.length !== meta.partes) continue;   // faltan partes: se arma cuando lleguen
        try {
          const val = await descomprimir(partes.join(''));
          val._ver = meta.ver;
          await req2p(tx('files', 'readwrite').objectStore('files').put({ key: meta.id, val }));
          emit('files', [meta.id], true);
        } catch (e) { console.warn('No se pudo armar', meta.id, e); }
      }
    } while (otraVez);
  } finally { armando = false; }
}

// Archivos que se cargaron en este equipo antes de que existiera esta función
// (o sin internet): se suben una vez si la nube no tiene una versión más nueva.
async function compartirPendientes() {
  const keys = await req2p(tx('files').objectStore('files').getAllKeys());
  for (const key of keys) {
    const local = await Store.getFile(key); if (!local || vencido(key, local)) continue;
    const meta = cache.archivos.get(key);
    if (meta && (meta._del || meta.ver === local._ver || (meta.fecha || 0) >= (local.fecha || 0))) continue;
    const val = local._ver ? local : { ...local, _ver: Date.now() + '-' + Math.random().toString(36).slice(2, 7) };
    if (!local._ver) await req2p(tx('files', 'readwrite').objectStore('files').put({ key, val }));
    await subirArchivo(key, val);
  }
}
