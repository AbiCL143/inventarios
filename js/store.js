// =====================================================================
// store.js — Capa de datos
// ---------------------------------------------------------------------
// • Todo se guarda primero en IndexedDB (en el navegador): la app abre y
//   responde al instante, incluso sin internet.
// • Si hay configuración de Firebase y sesión iniciada, cada cambio se
//   sube a Firestore y los cambios de otros dispositivos (celular/PC)
//   llegan en vivo. Solo se descargan documentos que cambiaron desde la
//   última sincronización (consulta por _srv), para gastar pocas lecturas.
// • Los archivos pesados (inventario WMS, existencias, machote) se quedan
//   SOLO en el dispositivo donde se cargaron ("files").
// =====================================================================
import { FIREBASE_CONFIG } from './firebase-config.js';

const DB_NAME = 'suite-inventarios';
const DB_VER = 1;
export const SYNCED = ['ajustes', 'planes', 'conteos', 'ciclicos', 'capturas'];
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

  // ---- archivos locales (no se sincronizan) ----
  async getFile(key) { const r = await req2p(tx('files').objectStore('files').get(key)); return r ? r.val : null; },
  async setFile(key, val) { await req2p(tx('files', 'readwrite').objectStore('files').put({ key, val })); emit('files', [key], false); },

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
    }
    if (maxSrv > lastSrv) { lastSrv = maxSrv; setMeta(metaKey, lastSrv); }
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
const inflight = new Map(); // 'col/id' -> _upd ya enviado (evita reenviar lo mismo sin internet)
async function pushDirty() {
  if (!cloud.uid || pushing) return;
  pushing = true;
  try {
    const { fs, db } = cloud;
    for (const col of SYNCED) {
      const dirty = [];
      cache[col].forEach(d => { if (d._dirty && inflight.get(col + '/' + d.id) !== d._upd) dirty.push(d); });
      // lotes de máx. 400 escrituras (límite de Firestore: 500)
      for (let i = 0; i < dirty.length; i += 400) {
        const chunk = dirty.slice(i, i + 400);
        const b = fs.writeBatch(db);
        chunk.forEach(d => {
          inflight.set(col + '/' + d.id, d._upd);
          const { _dirty, ...clean } = d;
          b.set(fs.doc(db, ...ruta(col), d.id), { ...clean, _srv: fs.serverTimestamp() });
        });
        // Con la caché persistente, el lote queda encolado aunque no haya internet.
        b.commit().then(async () => {
          const done = chunk.filter(d => cache[col].get(d.id) && cache[col].get(d.id)._upd === d._upd)
            .map(d => { const { _dirty, ...c } = cache[col].get(d.id); return c; });
          await putLocalRaw(col, done);
          emitStatus();
        }).catch(e => {
          chunk.forEach(d => inflight.delete(col + '/' + d.id));
          status.error = msgError(e); emitStatus(); console.error(e);
        });
      }
    }
  } finally { pushing = false; }
}
