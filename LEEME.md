# Sistema de Inventarios: app web

Abre `index.html` (el panel con todas las herramientas) o directo `ciclicos.html`.
Para usarla desde el celular hay que publicarla. Los pasos están en **LEEME-firebase.md**.

## Qué hay en la carpeta
| Archivo | Para qué |
|---|---|
| `index.html` | Panel con el menú de las 5 herramientas, con tu logo. |
| `ciclicos.html` + `js/` + `css/` | Nuevo generador de cíclicos: plan mensual, cíclicos por producto o por posición, captura en celular, impresión y Excel con tu machote. |
| `modulos/` | Auditoría, Cotejo WMS, Conciliación de merma y Cruce merma × calidad. Son tus versiones originales y no se cambiaron. |
| `lib/` | Librerías incluidas (ExcelJS, JSZip, FileSaver, Firebase) para que todo cargue rápido y sin internet. |
| `js/firebase-config.js` | Aquí se pega tu configuración de Firebase. |
| `firestore.rules` | Reglas de seguridad para pegar en Firebase. |
| `sw.js`, `manifest.webmanifest`, `img/` | Hacen que se pueda instalar en el celular y abra al instante. |

## Flujo de trabajo
1. **PC, en Archivos y ajustes:** carga el Inventario WMS, las Existencias base y tu machote. Se guardan solo en ese navegador. Ahí mismo subes tu logo.
2. **PC, en Plan:** usa "Generar plan" una vez al mes (ABC: A 4 veces, B 2 veces, C 1 vez, repartido en días hábiles).
   Cada vez que vuelves a cargar existencias, la app compara contra el plan y avisa si hay productos nuevos.
   "Agregar al plan" los acomoda **solo en los días que faltan**, sin tocar lo ya hecho.
3. **PC, en Plan → Crear cíclicos del día:** crea un cíclico por producto. También puedes usar **Nuevo cíclico** por producto o por posición (rack, posición y nivel).
4. **Celular, en Captura:** cada tarima muestra el ID del QR, la posición, el producto, el SKU y la cantidad. Toca ✓ si coincide. Si no, toca ✗, escribe el comentario, ajusta la cantidad que ves (ej. 40 → 35) y toca Guardar. También puedes escanear con 📷 y agregar lo que no esté en el sistema.
5. **Terminar cíclico:** el WMS y el físico pasan solos al plan, que calcula diferencia, % de exactitud y estatus.
6. **PC:** usa "Excel con mi formato" (llena tu machote, incluida la columna Físico) o "Imprimir hoja llena".

## Cambios respecto al generador v2
- Se quitó el logo y el texto de la empresa. El logo ahora se sube en Ajustes.
- Las reglas de merma y restos, la lectura de los Excel y el llenado del machote son las mismas del v2.
  Lo nuevo es que el machote también recibe el **físico** (columna que suma la fórmula FÍSICO de la tabla de lotes, normalmente H) y las observaciones (columna I).
- Antes los archivos se cargaban cada vez. Ahora se recuerdan, y el plan, los cíclicos y las capturas se guardan.
