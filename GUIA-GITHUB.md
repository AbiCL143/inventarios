# Guía paso a paso: publicar la app en GitHub Pages (gratis)

Toma unos 20 minutos la primera vez. No necesitas instalar nada: todo se hace desde el navegador.

> **Importante:** con una cuenta gratuita, GitHub Pages solo funciona si el repositorio es **público**.
> Es seguro: en el repositorio va solo el programa. Tus Excel, el plan y las capturas **no** se suben ahí.
> Los Excel se quedan en tu navegador, y el plan y las capturas en tu Firebase privado.
> **Nunca** subas archivos de inventario a la carpeta del repositorio.

---

## Parte 1: Crear la cuenta y el repositorio
1. Entra a <https://github.com> y crea una cuenta, o inicia sesión.
   Elige bien tu **usuario**, porque formará parte de la dirección (ej. `abigail-ch` → `abigail-ch.github.io`).
2. Arriba a la derecha, pulsa **+ → New repository**.
3. Llénalo así:
   - **Repository name:** `inventarios`
   - **Description:** `Sistema de inventarios cíclicos: plan mensual, captura móvil e impresión`
   - **Public**
   - No marques "Add a README" (ya viene uno en la carpeta).
4. Pulsa **Create repository**.

## Parte 2: Subir los archivos
1. Descomprime `app-inventarios.zip` en tu computadora.
2. En la página del repositorio recién creado, pulsa el enlace **uploading an existing file**.
3. Abre la carpeta `app-inventarios`, selecciona **todo su contenido** (Ctrl+A) y **arrástralo** a la página.
   - Arrastra el contenido, no la carpeta, para que `index.html` quede en la raíz del repositorio.
   - Si el navegador no sube las subcarpetas al arrastrar, usa Chrome o Edge, que sí las suben.
4. Abajo, en **Commit changes**, escribe `Primera versión` y pulsa **Commit changes**.
5. Revisa que en la lista aparezcan `index.html`, `ciclicos.html` y las carpetas `js`, `css`, `lib`, `modulos`, `img` y `docs`.

## Parte 3: Activar GitHub Pages
1. En el repositorio, ve a **Settings** (pestaña con un engrane) → **Pages** (menú izquierdo).
2. En **Build and deployment → Source**, elige **Deploy from a branch**.
3. En **Branch**, elige `main` y la carpeta `/ (root)`, y pulsa **Save**.
4. Espera de 1 a 2 minutos y recarga la página. Arriba aparecerá:
   **Your site is live at `https://TU-USUARIO.github.io/inventarios/`**
5. Abre esa dirección. Ya funciona guardando en el navegador (la pastilla dirá "Solo local").

## Parte 4: Conectar Firebase para sincronizar celular y PC
Sigue los pasos 1 a 4 de **LEEME-firebase.md**: crear el proyecto, activar Google, crear Firestore con las reglas y copiar la configuración. Después:

1. **Pegar tu configuración en GitHub:** en el repositorio abre `js/firebase-config.js` → ícono de lápiz (Edit) →
   reemplaza `export const FIREBASE_CONFIG = null;` por el bloque que te dio Firebase → **Commit changes**.
2. **Autorizar tu dominio en Firebase:** Authentication → Settings → **Authorized domains → Add domain** →
   escribe `TU-USUARIO.github.io` (sin `https://` ni `/inventarios`).
3. **Avisar a los celulares que hay versión nueva:** edita `sw.js` y cambia la línea `const VERSION = 'v2-...'`
   por otro texto, por ejemplo con la fecha de hoy → **Commit changes**. Haz esto cada vez que cambies algo.
4. Espera 1 minuto, abre la dirección en la PC, toca la pastilla de arriba a la derecha y elige **Iniciar sesión con Google**.

## Parte 5: Instalar en el celular
1. Abre `https://TU-USUARIO.github.io/inventarios/ciclicos.html` en el celular, con Chrome en Android o Safari en iPhone.
2. Inicia sesión con la **misma** cuenta de Google.
3. En Chrome usa el menú ⋮ → **Agregar a la pantalla principal**. En Safari usa Compartir → **Agregar a inicio**.
4. Listo: abre como app y funciona sin señal. Lo que captures se sube solo cuando vuelva el internet.

## Parte 6: Uso diario
1. **En la PC** (Archivos y ajustes): carga el Inventario WMS, las Existencias y tu machote, y sube tu logo.
2. **Plan →** "Generar plan" (una vez al mes) → elige el día → **Crear cíclicos del día**.
3. **En el celular** (Captura): abre el cíclico. Por cada tarima toca ✓ si la cantidad coincide.
   Si no, toca ✗, escribe el comentario, ajusta la cantidad que ves (ej. 40 → 35) y toca **Guardar cantidad**.
4. **Terminar cíclico:** el resultado pasa solo al plan.
5. **En la PC:** "Excel con mi formato" o "Imprimir hoja llena".

## Si algo falla
| Problema | Solución |
|---|---|
| La página dice 404 | Espera 2 minutos y revisa que `index.html` esté en la raíz, no dentro de otra carpeta. |
| "auth/unauthorized-domain" al iniciar sesión | Falta el paso 2 de la Parte 4 (dominio autorizado). |
| "Missing or insufficient permissions" | Revisa que en las reglas de Firestore esté tu correo exacto. |
| El celular no muestra los cambios | Cambia `VERSION` en `sw.js`, cierra la app y ábrela de nuevo. |
| No veo los cíclicos en el celular | Usa la misma cuenta de Google en los dos y revisa que la pastilla diga "Sincronizado". |
