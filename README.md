# Sistema de Inventarios Cíclicos

App web para planear, capturar e imprimir **conteos cíclicos de inventario** desde el celular o la PC.
Abre en menos de un segundo, funciona sin internet y lee los Excel dentro del navegador: ningún archivo se sube a un servidor.

**Demo:** `https://TU-USUARIO.github.io/inventarios/`

| Captura en celular | Plan del mes en PC |
|---|---|
| ![Captura](docs/captura-celular.png) | ![Plan](docs/plan-pc.png) |

## Qué resuelve
- **Plan mensual ABC:** clasifica los productos por existencia (A se cuenta 4 veces al mes, B 2 y C 1) y reparte los conteos en los días hábiles.
  Cuando aparece un producto nuevo en las existencias, la app avisa y lo acomoda solo en los días que faltan, sin mover lo ya contado.
- **Cíclicos por producto o por posición** (rack, posición y nivel), con exclusión automática de las posiciones de merma y restos.
- **Captura en celular:** cada tarima muestra el ID del QR, la posición, el producto, el SKU y la cantidad. Se marca con ✓ si coincide.
  Con ✗ se escribe un comentario y la cantidad real. También tiene escaneo de QR y un botón para registrar producto encontrado que no estaba en el sistema.
- **Hoja lista para imprimir:** llena tu plantilla de Excel (machote) con lo capturado, incluido el físico y las diferencias por lote, o la imprime directo.
- **Indicadores:** cumplimiento del programa, ERI por registro y por pieza, conteos fuera de tolerancia y conteos vencidos.
- **Panel unificado** con otras herramientas: auditoría Base vs WMS, cotejo WMS, conciliación de merma y cruce merma × calidad.

## Tecnología
- HTML, CSS y JavaScript sin framework ni paso de compilación. Es una PWA que se puede instalar en el celular.
- **IndexedDB** guarda los datos en el dispositivo y un **Service Worker** permite abrirla sin conexión.
- **Firebase Auth + Firestore** (plan gratuito) sincroniza el celular y la PC. Es opcional, y las reglas solo permiten el acceso a la cuenta dueña.
- **ExcelJS** lee los Excel y llena la plantilla respetando fórmulas, combinaciones y formato.
- Se publica gratis en **GitHub Pages**.

## Estructura
```
index.html            panel con todas las herramientas
ciclicos.html         app de cíclicos
js/core.js            reglas: merma, ABC, reparto de días, exactitud
js/store.js           IndexedDB + sincronización con Firestore
js/excel.js           lectura de Excel y llenado de la plantilla
js/app.js             interfaz
modulos/              herramientas complementarias
lib/                  librerías incluidas (sin CDN)
```

## Uso local
Abre la carpeta con cualquier servidor estático, por ejemplo la extensión *Live Server* de VS Code,
o súbela a GitHub Pages siguiendo [GUIA-GITHUB.md](GUIA-GITHUB.md).

## Privacidad
El repositorio contiene solo el programa. Los inventarios, existencias y plantillas se cargan en cada dispositivo y nunca forman parte del código.

## Versión
V.47.
