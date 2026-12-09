# Cómo activar la sincronización celular ↔ PC (Firebase, gratis)

Mientras no hagas esto, la app funciona igual pero guarda todo **solo en el navegador donde la usas**.
Tiempo aproximado: 15 minutos. No necesitas tarjeta de crédito (plan Spark).

## 1. Crear el proyecto
1. Entra a <https://console.firebase.google.com> con tu cuenta de Google.
2. **Crear un proyecto** → ponle un nombre (ej. `mis-inventarios`). Puedes desactivar Google Analytics.

## 2. Activar el inicio de sesión con Google
1. Menú **Compilación → Authentication → Comenzar**.
2. Pestaña **Método de acceso** → **Google** → Habilitar → Guardar.

## 3. Crear la base de datos
1. Menú **Compilación → Firestore Database → Crear base de datos**.
2. Ubicación: elige la más cercana (ej. `us-central` o `northamerica-south1`). **Modo de producción**.
3. Pestaña **Reglas**: borra lo que haya, pega el contenido del archivo `firestore.rules` de esta carpeta,
   **cambia `TU_CORREO@gmail.com` por tu correo** y pulsa **Publicar**.
   Con esto solo tu cuenta puede leer o escribir tus datos.

## 4. Registrar la app web y copiar la configuración
1. En la página principal del proyecto pulsa el ícono **`</>` (Web)** → ponle un apodo → **Registrar app**
   (no hace falta activar Hosting).
2. Te muestra un bloque `const firebaseConfig = { apiKey: ..., authDomain: ..., ... }`.
3. Abre `js/firebase-config.js` y reemplaza `export const FIREBASE_CONFIG = null;` por:
   ```js
   export const FIREBASE_CONFIG = { apiKey: "...", authDomain: "...", projectId: "...", storageBucket: "...", messagingSenderId: "...", appId: "..." };
   ```
   (Esos valores no son secretos; lo que protege tus datos son las reglas del paso 3.)

## 5. Publicar la app
Se publica en **GitHub Pages**. Sigue **GUIA-GITHUB.md**, que también explica cómo autorizar tu dominio
`TU-USUARIO.github.io` en Firebase (Authentication → Settings → Authorized domains).

## 6. Usarla
1. En la PC abre la dirección → Cíclicos → pastilla de arriba a la derecha → **Iniciar sesión con Google**.
2. En el celular (Chrome en Android o Safari en iPhone) abre la misma dirección, inicia sesión con la misma cuenta
   y elige **Agregar a pantalla de inicio**: queda como una app y abre al instante, incluso sin señal.
3. Lo que captures sin internet se sube solo cuando vuelva la señal.

## Límites del plan gratuito (de sobra para este uso)
- 50,000 lecturas, 20,000 escrituras y 20,000 borrados por día; 1 GiB guardado.
- La app solo descarga lo que cambió desde la última vez, así que un día normal gasta unos cientos de lecturas.
- El plan Spark no se pausa por inactividad.

## Cuando cambies algo de la app
Edita `sw.js` y cambia el texto de `VERSION` (ej. `v2-2027-01-15`) antes de volver a subir la carpeta,
para que los celulares descarguen la versión nueva.
