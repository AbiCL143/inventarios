// Sesión del panel: solo Firebase Auth (sin Firestore), para que el inicio de sesión
// se haga una vez en la barra y sirva para todas las herramientas del mismo sitio.
import { FIREBASE_CONFIG } from './firebase-config.js';

export const configurado = !!FIREBASE_CONFIG;
let api = null;

export async function iniciarAuth(onUser) {
  if (!configurado) { onUser(null, 'local'); return; }
  const [appM, authM] = await Promise.all([import('../lib/firebase-app.js'), import('../lib/firebase-auth.js')]);
  // Mismo nombre de app que en las herramientas: así comparten la sesión guardada.
  const app = appM.initializeApp(FIREBASE_CONFIG);
  const auth = authM.getAuth(app);
  try { await authM.setPersistence(auth, authM.indexedDBLocalPersistence); } catch (e) { /* usa la predeterminada */ }
  api = {
    entrar: async () => {
      const p = new authM.GoogleAuthProvider();
      p.setCustomParameters({ prompt: 'select_account' });
      try { await authM.signInWithPopup(auth, p); }
      catch (e) { if (/popup/i.test(e.code || '')) return authM.signInWithRedirect(auth, p); throw e; }
    },
    salir: () => authM.signOut(auth),
  };
  try { await authM.getRedirectResult(auth); } catch (e) { console.warn(e); }
  authM.onAuthStateChanged(auth, (u) => onUser(u ? { name: u.displayName || '', email: u.email || '', photo: u.photoURL || '' } : null, 'nube'));
}

export const entrar = () => api ? api.entrar() : Promise.reject(new Error('Firebase no está configurado'));
export const salir = () => api ? api.salir() : Promise.resolve();

export function mensajeError(e) {
  const c = (e && e.code) || '';
  if (/unauthorized-domain/.test(c)) return 'Este dominio no está autorizado en Firebase (Authentication → Settings → Authorized domains).';
  if (/popup-closed|cancelled-popup/.test(c)) return 'Se cerró la ventana de Google antes de terminar.';
  if (/network/.test(c)) return 'Sin conexión a internet. Inténtalo de nuevo.';
  return (e && e.message) || String(e);
}
