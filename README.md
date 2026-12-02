# Robot de subidas

Robot para Windows que sube los PDF de una carpeta de Google Drive a **ControlDoc
(Universidad de Cartagena)**, **uno por cada fila de un Excel local**, y escribe en
esa misma fila el código que devuelve la plataforma. Trabaja con **4 ventanas de Edge a la vez**, lleva la cuenta del
dinero (180 archivos = $50.000) y tiene un auditor que impide subir un archivo
dos veces o escribir un ID en la fila equivocada.

> ### 👉 Si eres una IA (OpenCode, Claude, Copilot…) que va a continuar este proyecto
>
> 0. El prompt listo para empezar está en **`PROMPT_PENDIENTES.md`**.
> 1. Lee las secciones **1 a 4** completas antes de tocar código. El resto es referencia.
> 2. La sección **3. Lo que falta por hacer** es tu lista de trabajo, en orden.
>    Cada tarea dice qué archivos tocar y cuándo se da por terminada.
> 3. Escribe en **español**: respuestas, comentarios, nombres de funciones y
>    variables, mensajes al operador y commits. Todo el código ya está en español.
> 4. Antes de dar algo por terminado: `npm test` y `npm run tipos` deben pasar.
> 5. Si te falta un dato de la plataforma real (selectores, campos, formato del ID),
>    **pídeselo al dueño**: no lo inventes.

---

## 1. Qué quiere el dueño

**Plataforma:** ControlDoc de la Universidad de Cartagena,
<https://unicartagena.com.co/ControlDoc/Home/Login>

**El flujo.** Una fila del Excel es un documento.

1. **Leer el Excel local (`.xlsx`)**: sus encabezados y sus registros.
2. **Buscar en Google Drive** el PDF de cada fila y descargarlo.
3. **Entrar a ControlDoc y llenar el formulario**, cada campo con su columna del Excel.
4. **Adjuntar el PDF** y hacer la carga.
5. **Capturar el código único** que ControlDoc muestra en el mensaje de carga exitosa.
6. **Escribir ese código en la fila exacta** del Excel, conservando el formato del archivo.
7. Seguir con las filas pendientes.

**Interfaz web**, además de la consola actual. Debe permitir:

- seleccionar el Excel local;
- conectar Google Drive y elegir la carpeta de los PDF;
- ver los registros pendientes y los procesados;
- iniciar, pausar y reanudar;
- ver el progreso, los códigos generados y los errores;
- descargar el Excel actualizado.

**Validaciones que pide el dueño**

- Cada PDF corresponde a su fila del Excel.
- No hay cargas duplicadas.
- No se procesan filas que ya tienen código, **salvo autorización explícita**.
- Solo se escribe en el Excel cuando ControlDoc confirmó la carga.
- Se guardan los avances para reanudar después de una interrupción.
- Queda registro de las operaciones exitosas y fallidas.

**Metodología que impuso el dueño.** **No asumas cómo funcionan los formularios de
ControlDoc.** El dueño va a entregar capturas y la explicación del procedimiento
manual: los campos del formulario, qué columna del Excel va en cada campo, dónde
están los PDF en Drive, el procedimiento de carga, el mensaje de confirmación y
dónde aparece el código, y la columna exacta del Excel donde va ese código. Hasta
tener eso, **no se escribe la receta de ControlDoc**.

**Cómo debe trabajar**

- **4 ventanas de Edge abiertas al mismo tiempo.** El operador inicia sesión en
  cada una y el robot trabaja con esas sesiones.
- Al dueño le sirven los **dos modos**. Lo que importa es que **funcione y que sea
  lo más rápido posible**:

  | Modo | Qué hace | Velocidad |
  | --- | --- | --- |
  | **Directo** | Con la sesión de las ventanas, repite el mismo envío que hace la página al pulsar «subir», sin dibujar pantallas | ~1–3 s por archivo, muchos a la vez |
  | **Ventanas** | En cada ventana llena el formulario y da clic, como una persona | ~10–30 s por archivo en cada ventana |

  **Prioridad: modo directo si la plataforma lo permite; si no, modo ventanas.**
  Eso es lo que ya hace `modo = "auto"` en `robot.toml`: usa el directo cuando la
  receta lo trae y, si no, el de ventanas.
- **Nunca** subir un archivo dos veces. **Nunca** escribir un ID en una fila que
  no es la suya. **Solo se cobra** lo que el robot subió y la plataforma confirmó.
- Pago: cada 180 archivos subidos valen $50.000 COP. Cortes por quincena.

### Decisión de tecnología: seguir en TypeScript

El documento del dueño proponía Python + Playwright + OpenPyXL + FastAPI + React.
El dueño pidió tomar la opción más rápida. El 2 de diciembre de 2026 se decidió
**seguir con el motor existente en Node.js 24 + TypeScript**, porque ya hace la
mayor parte del flujo. Reescribirlo en Python sería rehacer unas 9.000 líneas ya
probadas. **No reabras esta decisión** salvo que el dueño lo pida.

| Propuesto | Lo que se usa aquí |
| --- | --- |
| Python | Node.js 24 + TypeScript |
| Playwright | Playwright (`playwright-core`, el mismo motor) |
| OpenPyXL | `exceljs` (**por agregar**, Tarea 2) |
| Google Drive API | Ya implementada en `src/google/` |
| FastAPI | Servidor HTTP local en Node (**por agregar**, Tarea 3) |
| React | React, en la carpeta `web/` (**por agregar**, Tarea 3) |

---

## 2. Estado actual (2 de diciembre de 2026)

**El motor está completo, pero solo se ha probado contra una plataforma falsa**
que viene en el proyecto (`src/demo/plataforma-falsa.ts`). **Nunca se ha
usado con la plataforma real**, porque todavía no existe su receta: el archivo que
describe sus pantallas, sus campos y dónde aparece el ID.

### Lo que está hecho y probado

Hay 78 pruebas automáticas (`npm test`), incluidas pruebas con Edge real contra la
plataforma falsa. El commit del 28 de noviembre dice que pasaban todas.

> ⚠️ **El 2 de diciembre de 2026 la corrida no terminó.** Pasaron las 54 pruebas
> de los 8 primeros archivos (de `aprender` a `margen`), pero
> **`tests/orquestador.test.ts` se quedó colgado**: más de 15 minutos sin usar CPU.
> También se quedó colgado corriéndolo solo, con `--test-timeout=90000`.
> `regulador`, `tablero` y `ventanas` no se alcanzaron a correr. **La causa no se
> ha averiguado** (Tarea 0).

| Pieza | Estado |
| --- | --- |
| Modo directo: envío HTTP con la sesión, ficha CSRF y campos ocultos (`__VIEWSTATE`), ID en JSON, HTML o redirección | ✅ Hecho y probado |
| Modo ventanas: reconoce pantallas, llena, adjunta, da clic y lee el ID; el auditor relee el formulario antes de enviar | ✅ Hecho y probado con Edge |
| Varias ventanas a la vez, en mosaico, con su sesión guardada para el día siguiente | ✅ Hecho y probado |
| Bitácora SQLite: estados, ID único y retomar tras un corte de luz sin subir doble | ✅ Hecho y probado |
| Auditor: antes de enviar, después de enviar, cuadre hoja↔bitácora y margen de error (Wilson 95 %) | ✅ Hecho y probado |
| Regulador: cuántas ventanas o envíos simultáneos según ritmo, CPU, RAM y errores | ✅ Hecho y probado |
| Tablero en consola con conteo y dinero (corrida, hoy, corte, total) | ✅ Hecho y probado |
| Hoja **Google Sheets** | ✅ Hecho, probado solo contra un Sheets falso (`tests/dobles/sheets-falso.ts`) |
| Hoja **CSV** | ✅ Hecho y probado |
| Hoja **Excel `.xlsx`** | ❌ **No existe** (Tarea 2) |
| Origen **carpeta del PC** | ✅ Hecho y probado |
| Origen **Google Drive** | ✅ Hecho, **nunca probado contra Drive real** |
| Autorización con Google (OAuth / cuenta de servicio) | ✅ Hecho, **nunca probado de verdad** (en este PC no hay credenciales) |
| Comandos `aprender`, `grabar`, `ensayar`, `simular`, `estado`, `cuenta`, `auditar`, `demo` | ✅ Hechos (la línea de comandos no tiene pruebas automáticas) |
| **Receta de ControlDoc** | ❌ **No existe** (Tareas 1 y 4) |
| **Interfaz web** | ❌ **No existe** (Tarea 3) |
| Reprocesar una fila que ya tiene código, con autorización | ❌ **No existe**: hoy esas filas siempre se saltan (Tarea 3) |

### Lo que nunca se ha hecho

- No se ha subido ni un archivo a la plataforma real.
- No existe `robot.toml` en ningún PC, ni la carpeta de datos `%LOCALAPPDATA%\RobotSubidas`.
- No se ha conectado a Google de verdad.

---

## 3. Lo que falta por hacer (en orden)

**Orden para ir más rápido.** La Tarea 1 depende del dueño. Mientras llegan sus
evidencias, avanza con las Tareas 0, 2, 3 y 6, que no dependen de ControlDoc. Al
llegar las evidencias, haz la 4, la 5 si hace falta, la 7 y la 8.

### Tarea 0 — Averiguar por qué se cuelgan las pruebas del orquestador  🔴

1. Corre `tests/orquestador.test.ts` con `--test-reporter=spec` y la salida directa
   a un archivo, para ver en qué prueba se detiene.
2. Revisa si las pruebas terminan pero el proceso no se cierra porque algo sigue
   vivo: un `setInterval` del orquestador, el servidor de la plataforma falsa o la
   bitácora sin cerrar. También puede ser una espera que nunca se cumple.
3. Arregla la causa. **No** la tapes con `--test-force-exit` ni saltándote pruebas.

**Terminado cuando:** `npm test` termina con las 78 pruebas en verde.

### Tarea 1 — Recibir las evidencias de ControlDoc  🔴 bloquea la receta

El dueño las va a entregar. Si faltan, pídeselas. **No las inventes ni entres a
ControlDoc a explorar por tu cuenta.**

1. **Capturas de cada paso** del procedimiento manual, desde el inicio de sesión
   hasta el mensaje de confirmación: dónde se hace clic y qué se llena.
2. **Qué columna del Excel va en cada campo** del formulario.
3. **Dónde están los PDF en Drive**: la carpeta, si hay subcarpetas y cómo se llama
   cada PDF respecto a la fila del Excel.
4. **El mensaje de confirmación**: dónde aparece el código y su **formato exacto**.
5. **La columna exacta del Excel** donde se escribe el código.
6. Límite de tamaño del PDF, si hay **captcha**, ventanas de «¿Está seguro?» o
   avisos que aparecen de vez en cuando.
7. Si existe: la pantalla donde se **consulta un documento** por su código y la
   pantalla donde se **busca** un documento. El auditor las usa para verificar y
   para resolver envíos dudosos.
8. **Un Excel de ejemplo** con las columnas reales (puede tener datos de prueba).

También sirve que el dueño corra `robot aprender` (graba el envío real al subir un
archivo a mano) y `robot grabar` (graba los clics con sus selectores) y te pase lo
que generan. Ver la sección 6.

### Tarea 2 — Leer y escribir un Excel local (`.xlsx`)  🔴 el dueño lo necesita

Hoy la hoja solo puede ser Google Sheets o CSV. El dueño va a trabajar con un
**Excel local**.

**Qué hacer**

1. Crear `src/fuentes/hoja-excel.ts` con una clase `HojaExcel implements Hoja`
   (interfaz en `src/tipos.ts`). Toma como modelo **`src/fuentes/hoja-csv.ts`**:
   tiene que hacer lo mismo y usar las mismas funciones de `src/hoja-comun.ts`
   (`ubicarColumnas`, `leerTabla`, `ubicarFilas`, `prepararEscritura`, `confirmarEscritura`).
   - Leer la pestaña indicada y convertirla a `Cuadricula` (`string[][]`).
   - Si faltan las columnas del robot (`ID PLATAFORMA`, `ESTADO ROBOT`,
     `FECHA SUBIDA`), crearlas al final del encabezado.
   - Escribir **ubicando cada fila por su llave, nunca por el número de fila**.
   - **Nunca pisar** una celda que ya tiene otro ID.
   - **Releer** el archivo después de guardar y confirmar cada escritura.
2. Librería: se recomienda **`exceljs`**, porque conserva el formato del libro
   (colores, anchos, filtros) al guardar. La edición gratuita de SheetJS pierde los
   estilos al escribir. Fija la **versión exacta** en `package.json`, como las demás
   dependencias.
3. Detalles que tienen que quedar bien:
   - Leer cada celda **como el texto que se ve** (`cell.text`). Un nombre como
     `001234` guardado como número no puede perder los ceros. Si la celda tiene una
     fórmula, usar su resultado.
   - Escribir el ID **como texto**, para que `000123` no quede como `123`.
   - Escribir la fecha como texto `AAAA-MM-DD HH:MM`, hora de Bogotá (usar
     `fechaHora()` de `src/conteo.ts`). `robot cuenta --desde-hoja` lee ese formato.
   - Guardar **entero o nada**: escribir a un temporal en la misma carpeta y
     renombrarlo, como hace `guardar()` en `hoja-csv.ts`.
   - **Excel abierto:** Windows bloquea el archivo mientras Excel lo tiene
     abierto. Ante `EBUSY`/`EPERM`/`EACCES`, reintentar y luego lanzar un error claro
     («Ciérralo en Excel»), igual que el CSV. El orquestador ya reintenta las
     escrituras fallidas y la bitácora guarda lo pendiente: no se pierde nada.
   - Guardar una copia `.bak` del libro al empezar cada corrida.
4. Conectarlo:
   - `src/config.ts`: aceptar `[hoja] tipo = "excel"`, resolver la ruta relativa
     como en el CSV (línea `hoja: tipoHoja === 'csv' && …`) y ajustar el mensaje de
     error cuando falta la ruta.
   - `src/arranque.ts`: en `conectar()` crear `HojaExcel`; en `trabajoDe()`
     devolver `excel:<ruta en minúsculas>#<pestaña>`.
   - `robot.toml.ejemplo`: documentar `tipo = "excel"`. En Excel en español la
     primera pestaña se llama `Hoja1`, sin espacio.
5. **Copia de trabajo, para la interfaz web.** Cuando el operador selecciona el
   Excel en la interfaz, el robot guarda una copia en su carpeta de datos
   (`<datos>\trabajos\…`) y trabaja sobre ella. «Descargar Excel actualizado»
   entrega esa copia. Así el operador puede tener su Excel abierto sin bloquear al
   robot. Desde la consola sigue funcionando con la ruta de `robot.toml`.
6. Pruebas en `tests/hojas.test.ts`, copiando las del CSV: leer y escribir por llave,
   crear columnas al final, no pisar otro ID, fila borrada o repetida, IDs con ceros
   a la izquierda, archivo bloqueado y conservar el formato de otra celda.

**Terminado cuando:** las pruebas nuevas pasan, `robot simular` con
`tipo = "excel"` muestra las filas emparejadas y `robot demo` sigue funcionando.
Agrega a la demostración una opción para usar un `.xlsx`.

### Tarea 3 — Interfaz web (React) sobre el motor existente

La interfaz **usa el mismo motor** que la consola: no dupliques la lógica.

1. **Servidor local** en `src/web/servidor.ts`, que solo escucha en `127.0.0.1`.
   Usa `node:http`; si hace falta, una librería liviana con versión exacta. Agrega el
   comando `robot web`, que levanta el servidor y abre el navegador.
2. **Progreso en vivo:** `Orquestador.instantanea()` ya trae todo lo que muestra el
   tablero de la consola (conteo, dinero, estados, sesiones, auditor y avisos).
   Envíalo a la página por **Server-Sent Events**, por ejemplo cada segundo.
3. **Acciones:** iniciar es lo que hace hoy `abrirYTrabajar()` en `src/cli.ts`.
   Muévelo a una función que puedan usar la consola y la web. Pausar y reanudar
   usan `orq.alternarPausa()`; terminar, `orq.terminarConCalma()`; seguir tras un
   crítico, `orq.continuarTrasCritico()`; más o menos ventanas, `orq.mas()` y
   `orq.menos()`.
4. **Pantallas de la interfaz**, en `web/` (React + Vite; el resultado se compila y
   lo sirve el mismo robot):
   - Excel: seleccionarlo (se sube la copia de trabajo, Tarea 2), elegir la pestaña
     y ver las columnas encontradas.
   - Drive: conectar la cuenta (el OAuth que ya existe en `src/google/auth.ts`) y
     **pegar el enlace de la carpeta**, que es lo más rápido. Un selector de
     carpetas (Google Picker) puede venir después.
   - Registros: tabla con pendientes, procesados, por revisar y con error, con su
     código y su motivo. Los datos salen de la bitácora (`Bitacora.todos()`).
   - Ventanas: el estado de cada una (`GrupoDeVentanas.describir()`), para que el
     operador sepa en cuál iniciar sesión.
   - Botones: iniciar, pausar, reanudar, terminar y **descargar el Excel actualizado**.
   - Errores y avisos del auditor, con la franja roja o amarilla como en la consola.
5. **Reprocesar con autorización:** hoy una fila que ya tiene código **siempre se
   salta**. Agrega en la interfaz una acción explícita, fila por fila, que autorice
   volver a cargarla. Debe quedar anotada en la bitácora: quién, cuándo y el código
   anterior. Pruébala en `tests/orquestador.test.ts`.
6. Ninguna acción de la interfaz puede saltarse al auditor ni la bitácora.

**Terminado cuando:** `robot web` permite hacer la demostración completa
(`robot demo` con la plataforma falsa) desde el navegador, de principio a fin, y
descargar el Excel con los códigos.

### Tarea 4 — Escribir la receta de ControlDoc (solo con las evidencias de la Tarea 1)

Archivo nuevo `src/plataformas/controldoc.ts`. Es **lo único que cambia de una
plataforma a otra**: no metas nada propio de la plataforma en el motor. Los modelos
son `src/plataformas/falsa.ts` (página moderna con API) y
`src/plataformas/falsa-clasica.ts` (formulario clásico sin API). La sección 6
explica cada campo.

1. **Siempre** la parte del modo ventanas: `pantallas`, `pasos`, `id` y
   `mensajeError`. Es el respaldo.
2. **Si la plataforma lo permite**, también `directo`, que es el modo rápido. Sale de
   `robot aprender`. No sirve si la plataforma pide captcha en cada envío o si la
   sesión no va en cookies (ver Tarea 5).
3. `formatoId` exacto: un ID que no cuadre detiene todo.
4. `consultar` y `buscar`, si la plataforma tiene esas pantallas. Sin `consultar` no
   hay verificación ni margen de error medido. Sin `buscar`, un envío cortado queda
   POR REVISAR en vez de resolverse solo.
5. Selectores estables: `#id`, `[name=…]`, texto visible. **No** uses posiciones
   (`nth-child`), porque se rompen.
6. En `robot.toml`, `[plataforma] receta = "controldoc"`.

**Terminado cuando:** `robot ensayar` llega hasta antes del envío final y dice «El
auditor autorizó el envío», y `robot iniciar --limite 1` sube un archivo y escribe
su ID en la fila correcta.

### Tarea 5 — Ampliar el motor solo si ControlDoc lo necesita

Hoy los `pasos` del modo ventanas solo saben `llenar`, `elegir` (solo un `<select>`
nativo), `archivo`, `clic` y `enviar`. Según cómo sea la plataforma puede hacer
falta algo de esto. **Implementa solo lo que la plataforma use.**

| Si la plataforma… | Qué falta | Dónde |
| --- | --- | --- |
| muestra un `confirm("¿Está seguro?")` del navegador al enviar | Hoy **no se atienden los diálogos**: Playwright los cierra solos con «Cancelar», el envío no sale y el archivo queda POR REVISAR. Aceptar los diálogos que la receta declare (`page.on('dialog')`). | `src/navegador.ts` (`CarrilVentana`) y `src/receta.ts` |
| sube el archivo en segundo plano y hay que esperar una barra de progreso | Un paso `esperar: '<selector>'` | `Paso` en `src/receta.ts`, `CarrilVentana.subir()` |
| tiene casillas para marcar | Un paso `marcar` | ídem |
| tiene listas desplegables que no son `<select>` (buscadores, autocompletar) | Un paso que escriba el valor de la columna y elija la opción por su texto | ídem |
| tiene el formulario dentro de un `<iframe>` | Soporte de `frameLocator` en los selectores | ídem |
| no tiene `<input type=file>` y abre el selector de archivos con un botón | Usar el evento `filechooser` | ídem |
| abre el resultado en una pestaña nueva | Leer el ID en la ventana emergente | ídem |
| (modo directo) guarda la sesión en `localStorage` o como `Authorization: Bearer` | Hoy la sesión del modo directo **solo copia cookies** (`Ventana.cookies()` → `SesionHttp`) | `src/navegador.ts`, `src/directo.ts` |
| (modo directo) manda la ficha CSRF en una cookie (`XSRF-TOKEN`) | Hoy la ficha solo se lee de campos ocultos o de una etiqueta del HTML | `RecetaDirecta.ficha` en `src/receta.ts`, `leerFicha()` en `src/directo.ts` |

Por cada ampliación:

1. Agrega el caso a la plataforma falsa (`src/demo/plataforma-falsa.ts`).
2. Agrega una prueba en `tests/ventanas.test.ts` o `tests/directo.test.ts`.
3. Todo valor que se llene tiene que quedar en `esperados`, para que el auditor lo
   compare con la hoja antes de enviar.

### Tarea 6 — Conectar Google Drive de verdad (los PDF están en Drive)

1. El dueño sigue la sección 7.2 (credencial OAuth de escritorio) y corre `robot google`.
2. La primera vez con Drive real, comprueba que:
   - lista toda la carpeta, con subcarpetas y unidades compartidas;
   - descarga y la huella MD5 coincide;
   - lee la pestaña y crea las columnas del robot.

### Tarea 7 — Piloto con ControlDoc

1. `robot simular`: revisa que las filas se emparejen bien con los archivos.
2. `robot ensayar`: lo arma todo sin enviar.
3. `robot iniciar --limite 5`: revisa esas 5 filas en el Excel **y** en la plataforma.
4. `robot iniciar --limite 50` con 2 ventanas, después 4 ventanas sin límite.
5. Si algo falla, mira las capturas que deja el robot en
   `%LOCALAPPDATA%\RobotSubidas\evidencias` y ajusta la receta.

### Tarea 8 — Sacarle la máxima velocidad (después del piloto)

- Prueba si el **modo directo** funciona: `robot ensayar --modo directo`. Si
  funciona, es entre 5 y 10 veces más rápido.
- Modo directo: sube `[directo] maximo` y `por_sesion` mientras el tablero muestre
  que el ritmo crece y no aparezcan errores 429 o 5xx. El regulador ya sube y baja
  solo dentro de ese rango.
- Modo ventanas: 4 ventanas por omisión. El robot ya bloquea imágenes, fuentes y
  analítica mientras trabaja. Si la plataforma carga algo pesado que no hace falta,
  agrégalo a `bloquear` en la receta.
- `[pc] descargas_simultaneas`: súbelo si el ritmo se frena esperando descargas de Drive.
- Con Excel: cada guardado reescribe el libro entero. Si el libro es muy grande y el
  guardado tarda, haz que el lote de escritura del Excel sea más espaciado. Hoy se
  escribe cada 5 s (`intervaloEscrituraMs` en `src/orquestador.ts`).

---

## 4. Reglas para modificar el código

### Lo que no se puede romper

Cada regla tiene pruebas que la vigilan. Si una prueba de estas falla, el cambio
está mal: **no cambies la prueba para que pase**.

1. **Nunca subir dos veces.** El estado `SUBIENDO` se guarda en la bitácora
   **antes** del clic o del envío final. Al retomar, lo que quedó `SUBIENDO` se
   busca en la plataforma antes de volver a subirlo.
2. **El auditor autoriza cada envío.** Todo carril llama a `autorizar(armado)` justo
   antes de enviar. Si lanza `AtajadoError`, no sale nada.
3. **Un solo paso `enviar`** por receta (`definirPlataforma()` lo exige).
4. **Un ID pertenece a un solo archivo.** La base de datos lo impide (`IdRepetidoError`).
5. **La hoja se ubica por llave, no por número de fila**, no se pisa un ID ajeno y
   se relee lo escrito.
6. **Cada error dice si el archivo pudo llegar** (`llego: 'no' | 'quizas' | 'si'`,
   en `src/carril.ts`). Un error `'quizas'` nunca se reintenta a ciegas.
7. **Solo se cobra** `SUBIDO` y `VALIDADO`. Lo que «ya existía» se escribe en la
   hoja, pero no se cobra.
8. La receta es lo único que cambia por plataforma: nada de la plataforma real dentro
   del motor.

### Técnicas

- **Node.js 24 ejecuta los `.ts` directamente, sin compilar.** Por eso solo se
  admite sintaxis de tipos que se puede borrar: **nada de `enum`, `namespace` ni
  propiedades en el constructor** (`constructor(private x)`). Los `import` llevan la
  extensión `.ts`.
- `npm test`: todas las pruebas, en serie. Algunas abren **Microsoft Edge** sin
  mostrarlo, así que Edge tiene que estar instalado.
- `npm run tipos`: revisión de tipos con TypeScript estricto.
- Dependencias mínimas y con versión exacta. Hoy son 4: `playwright-core`,
  `google-auth-library`, `node-html-parser` y `smol-toml`.
- **Nunca subas al repositorio** `robot.toml`, credenciales, tokens, sesiones,
  bitácora, evidencias ni informes. Ya están en `.gitignore`.
- Ni usuarios ni contraseñas de la plataforma en el código: el operador inicia
  sesión a mano en cada ventana.

---

## 5. Cómo funciona por dentro

### El recorrido de un archivo

```
robot iniciar
  │
  ├─ preparar(): lee la hoja + lista los archivos + empareja por nombre + mira la bitácora
  │     (filas sin archivo, nombres repetidos o vacíos → no se suben: «no adivinar»)
  │
  ├─ abre 4 ventanas de Edge → el operador inicia sesión → Enter
  │
  └─ Orquestador (src/orquestador.ts), tres corrientes a la vez:
       1. Descargas por adelantado (Drive o carpeta) a la caché, con MD5
       2. Carriles que suben (una ventana = 1 carril · una sesión directa = varios)
            auditor.revisarArchivo()  → tamaño, MD5, límite, extensión
            carril.subir()            → llena / arma el envío
              auditor.autorizarEnvio()  → cada campo igual a la hoja; si no, ATAJADO
              bitácora: SUBIENDO        ← antes de enviar
              clic en enviar / POST
            auditor.revisarResultado() → formato del ID, ID no repetido, nombre registrado
            bitácora: SUBIDO(id)
       3. Escritura en la hoja por lotes (cada 20 resultados o cada 5 s)
     + regulador (cuántos carriles), auditoría continua (cuadre + verificación
       en la plataforma → VALIDADO), alarmas y tablero
```

### Estados de un archivo (bitácora SQLite)

```
PENDIENTE → DESCARGADO → SUBIENDO → SUBIDO(id) → VALIDADO
                    └─────────┴──────────┴──→ REVISAR (con motivo) · ERROR (con motivo)
```

### Mapa de archivos

| Archivo | Qué es |
| --- | --- |
| `src/cli.ts` | Los comandos (`robot …`) |
| `src/arranque.ts` | Carga la receta, conecta la hoja y el origen, rutas de datos, elige el modo |
| `src/config.ts` | Lee y valida `robot.toml`, con mensajes en español |
| `src/orquestador.ts` | Descargar → auditor → subir → auditor → escribir |
| `src/carril.ts` | Interfaz `Carril` y los errores clasificados por «¿pudo llegar?» |
| `src/navegador.ts` | Edge, ventanas, reconocer pantallas y el carril del modo ventanas (clics) |
| `src/directo.ts` | El carril del modo directo (HTTP con la sesión de las ventanas) |
| `src/sesiones.ts` | Interfaz `GrupoDeSesiones` y sesiones automáticas para pruebas |
| `src/receta.ts` | Tipos de la receta y `definirPlataforma()` |
| `src/plataformas/` | Las recetas: `falsa.ts`, `falsa-clasica.ts` y **la real (falta)** |
| `src/auditor.ts`, `src/margen.ts` | El auditor y el margen de error (Wilson al 95 %) |
| `src/bitacora.ts` | Estado de cada archivo, conteo e ID único (SQLite de Node 24) |
| `src/emparejar.ts` | Cruza filas con archivos (normaliza mayúsculas, tildes y extensión) |
| `src/hoja-comun.ts` | Lógica común de hojas: ubicar columnas y filas por llave, confirmar |
| `src/google/` | Autorización, cliente, Drive (origen) y Sheets (hoja) |
| `src/fuentes/` | Carpeta local (origen) y CSV (hoja). **Aquí va `hoja-excel.ts`** |
| `src/regulador.ts`, `src/recursos.ts` | Cuántos carriles trabajan, según ritmo, CPU y RAM |
| `src/conteo.ts`, `src/tablero.ts`, `src/informe.ts` | Dinero, cortes, hora de Bogotá, tablero e informes CSV |
| `src/aprender.ts` | `robot aprender`: graba el envío real y propone el borrador de receta |
| `src/teclado.ts`, `src/reintentos.ts` | Teclas en vivo; reintentos con espera creciente |
| `src/demo/plataforma-falsa.ts` | Plataforma de prueba («moderna» y «clásica») con fallas provocadas |
| `src/web/`, `web/` | **Por crear (Tarea 3):** servidor local y la interfaz en React |
| `tests/` | Pruebas (`node:test`); `tests/dobles/` tiene el Sheets falso y el montaje |

---

## 6. Cómo se escribe una receta

Ejemplo comentado del modo ventanas. Los dos modelos completos están en `src/plataformas/`.

```ts
import { definirPlataforma } from '../receta.ts';

export default () =>
  definirPlataforma({
    nombre: 'mi-plataforma',
    urlBase: 'https://plataforma.ejemplo.gov.co',
    urlInicial: 'https://plataforma.ejemplo.gov.co/documentos/nuevo', // donde empieza cada subida
    formatoId: /^\d{6}$/,          // formato exacto del ID
    limiteMB: 20,
    extensiones: ['pdf'],

    // Cómo se reconoce cada pantalla: dirección y/o selectores visibles o no visibles.
    // «inicial» es obligatoria. Nombres especiales: confirmacion, sesionVencida,
    // captcha, errorValidacion, yaExiste, mantenimiento.
    pantallas: {
      inicial: { url: /\/documentos\/nuevo/, ve: ['#formulario'], noVe: ['#aviso'] },
      aviso: { ve: ['#aviso'] },
      confirmacion: { ve: ['#confirmacion'] },
      errorValidacion: { ve: ['.alert-danger'] },
      sesionVencida: { url: /\/login/ },
    },
    avisos: [{ pantalla: 'aviso', cerrar: '#cerrar-aviso' }], // se cierran solos

    // Los pasos, como los haría una persona. Valores: «col:COLUMNA» (de la fila),
    // «archivo:nombre», «archivo:llave», «archivo:ruta», o un texto fijo.
    pasos: [
      { en: 'inicial', llenar: { '#asunto': 'col:ASUNTO' } },
      { en: 'inicial', elegir: { '#tipo': 'col:TIPO DOCUMENTO' } },
      { en: 'inicial', archivo: 'input[type=file]' },
      { en: 'inicial', enviar: '#guardar' },          // exactamente uno
    ],
    // De dónde sale el ID: de la página…
    id: { de: 'pagina', selector: '#radicado', selectorNombre: '#nombre-archivo' },
    // …o de la respuesta que recibe la página: { de: 'respuesta', url: /\/api\/documentos$/, campo: 'data.id' }
    mensajeError: '.alert-danger',

    // Para el auditor (GET con la sesión de la ventana):
    consultar: { get: (id) => `/documento/${id}`, nombre: { de: 'html', selector: '#nombre-archivo' } },
    buscar: {
      get: ({ nombre }) => `/documentos/buscar?nombre=${encodeURIComponent(nombre)}`,
      id: { de: 'html', selector: '#radicado' },
    },

    // Opcional, el modo rápido: ver «directo» en src/plataformas/falsa*.ts y en src/receta.ts.
    // directo: { ficha: {...}, envio: { post, archivo, campos }, id: {...}, yaExiste, rechazo, ... },
  });
```

Herramientas para escribirla:

| Comando | Para qué |
| --- | --- |
| `robot grabar` | Abre la grabadora de Playwright: cada clic queda escrito con su selector |
| `robot aprender` | Subes un archivo a mano y graba el envío: dirección, campos, ficha CSRF, dónde viene el ID y si hay captcha. Deja un borrador de receta en `%LOCALAPPDATA%\RobotSubidas\aprendido\` |
| `robot ensayar` | Hace todo en una ventana **sin el envío final**, con el auditor activo |
| `robot simular` | Muestra qué subiría y cuánto vale, sin tocar nada |

---

## 7. Manual del operador

### 7.1 Lo que necesita el PC

- Windows 10 u 11 con **Microsoft Edge** (ya viene instalado).
- **Node.js 24** o más nuevo: <https://nodejs.org> (versión LTS).

En la carpeta del robot:

```
npm install
```

Para escribir solo `robot`, agrega la carpeta del robot al `PATH` de Windows. Si
no, usa `.\robot.cmd`.

### 7.2 Permiso de Google (solo si se usa Drive o Google Sheets)

El robot usa tu propia cuenta de Google. En Drive solo puede **leer**: no puede
borrar ni mover nada. En la hoja sí puede escribir.

1. Entra a <https://console.cloud.google.com> y crea un proyecto.
2. En **APIs y servicios → Biblioteca**, habilita **Google Drive API** y **Google Sheets API**.
3. Configura la **pantalla de consentimiento de OAuth**: **Interno** si es un correo
   de la empresa (Workspace); **Externo** si es Gmail, agregando tu correo como
   usuario de prueba. Si es Externo y está «en pruebas», Google pide volver a
   autorizar cada 7 días con `robot google`.
4. En **Credenciales → Crear credenciales → ID de cliente de OAuth**, elige **App de
   escritorio** y descarga el JSON.
5. Guárdalo como `%LOCALAPPDATA%\RobotSubidas\credenciales.json`, o pon su ruta en `robot.toml`.
6. Corre `robot google`. Al terminar, dice cuántos archivos ve y qué columnas tiene la hoja.

Si la empresa no deja crear credenciales OAuth, usa una **cuenta de servicio**:
comparte la carpeta y la hoja con su correo y pon la ruta de su JSON en
`[google] cuenta_de_servicio`.

### 7.3 Configurar

Copia `robot.toml.ejemplo` como `robot.toml` y llena: la carpeta de los archivos, la
hoja y su pestaña, la columna con el nombre del archivo, la receta, las ventanas, el
margen de error, la tarifa y el corte. Si algo está mal escrito, el robot dice qué y
dónde.

### 7.4 Trabajo diario

1. En la consola, dentro de la carpeta del robot: `robot abrir 4`
2. Se abren 4 ventanas de Edge en mosaico, tituladas `[V1]`…`[V4]`. Mientras tanto,
   el robot lee la hoja y los archivos, y muestra cuánto va a subir y cuánto vale.
3. **Inicia sesión en cada ventana** y déjala en la pantalla donde empieza el proceso.
   La consola muestra, por ejemplo, `V1 lista ✓ · V2 falta iniciar sesión…`.
4. Pulsa **Enter**. Las ventanas que todavía no estén listas se suman solas cuando lo estén.
5. **No toques las ventanas.** Puedes minimizarlas y siguen trabajando.
6. Mira el tablero:

   ```
    ROBOT DE SUBIDAS · MODO VENTANAS · plataforma … · en marcha 02:14:37 · 4 ventanas (2–8)
   ┌──────────────┬────────────┬────────────┬──────────────────┬──────────────┐
   │              │  CORRIDA   │    HOY     │  CORTE 1–15 dic  │    TOTAL     │
   ├──────────────┼────────────┼────────────┼──────────────────┼──────────────┤
   │ Subidos      │        412 │        612 │            2.445 │       10.875 │
   │ Bloques      │   2 + 52   │   3 + 72   │     13 + 105     │   60 + 75    │
   │ Valor        │   $114.444 │   $170.000 │         $679.167 │   $3.020.833 │
   └──────────────┴────────────┴────────────┴──────────────────┴──────────────┘
    Bloque del corte ██████████████░░░░░░░░░░ 105/180 · faltan 75 para +$50.000 (~11:42)
    Ritmo            6,4 archivos/min · $106.667/hora
    AUDITOR          0 críticos · 2 atajados antes de enviar · cuadre hoja/bitácora ✓
   ```

7. Para parar, pulsa **q**. Cada ventana termina el archivo que tiene en la mano. Si
   se va la luz, corre el mismo comando y el robot retoma **sin subir nada dos veces**.

**Si la hoja es un Excel local, no lo tengas abierto mientras el robot trabaja.**
Windows no deja escribir en un libro abierto. El robot espera y reintenta, pero los
IDs no llegan al Excel hasta que lo cierres. Para ver el avance, usa el tablero o
`robot estado`.

| Tecla | Qué hace |
| --- | --- |
| `+` / `−` | una ventana o un envío simultáneo más o menos (dentro del rango) |
| `p` | pausar o seguir; también da por atendida una alarma |
| `c` | seguir después de revisar un error crítico |
| `q` | terminar con calma |
| `Ctrl+C` dos veces | salir ya (lo que estaba a medio subir se verifica al retomar) |

### 7.5 Qué hacer si…

| Ves | Qué pasó | Qué hacer |
| --- | --- | --- |
| Franja roja **DETENIDO POR EL AUDITOR** | Un ID que es de otro archivo, uno repetido, o uno que no aparece en la plataforma | Revisa el aviso. Ningún ID equivocado llegó a la hoja. `c` para seguir, `q` para terminar |
| Franja amarilla **ALARMA** | Fallan muchos archivos seguidos: cambió la plataforma, la sesión o la hoja | Revisa los avisos, arregla y pulsa `p` |
| `sesión vencida → inicia sesión en V2` | Se venció la sesión de esa ventana | Inicia sesión en esa ventana. Sigue sola |
| `en pausa: … → déjala en la pantalla inicial` | Pantalla desconocida o captcha | Resuélvelo en esa ventana y déjala en la pantalla inicial |
| Fila `REVISAR: atajado antes de enviar…` | Un dato no coincidía con la hoja | Corrige la hoja y corre con `--reintentar` |
| Fila `REVISAR: envío incierto…` | Se envió, se cortó la conexión y no se pudo confirmar | Búscalo en la plataforma. Si está, escribe su ID; si no, `--reintentar` |
| Fila `ERROR: …` | La plataforma lo rechazó o el archivo está dañado | Lee el motivo y corrige. `--reintentar` lo intenta de nuevo |
| `VALIDADO (ya estaba en la plataforma…)` | Otra persona ya lo había subido | Nada. Se escribió su ID, pero **no se cobra** |
| `No se puede escribir …: está abierto en otro programa` | El Excel o el CSV está abierto | Ciérralo. El robot escribe solo lo pendiente |

### 7.6 Todos los comandos

| Comando | Qué hace |
| --- | --- |
| `robot abrir 4` / `robot iniciar` | Abre las ventanas, espera a que inicies sesión y sube |
| `  --limite 5` | Piloto con las primeras 5 filas pendientes |
| `  --ventanas 3-10` | Mínimo y máximo para esta corrida |
| `  --modo ventanas` / `--modo directo` | Forzar un modo |
| `  --reintentar` | Devolver a la cola lo atajado y los errores (nunca lo que pudo llegar) |
| `robot simular` | Qué subiría y cuánto vale. No toca nada |
| `robot estado` | Conteo, dinero, margen de error y lo pendiente por revisar |
| `robot cuenta --desde 2026-12-01 --hasta 2026-12-15` | Liquidación del periodo y CSV de soporte (`--desde-hoja`: contar desde la hoja) |
| `robot auditar` | Cuadre de la hoja contra la bitácora y verificación en la plataforma |
| `robot aprender` | Aprender el envío de una plataforma |
| `robot grabar` | Grabadora de clics y selectores |
| `robot ensayar` | Todo armado en una ventana, sin el envío final |
| `robot google` | Autorizar, o volver a autorizar, la cuenta de Google |
| `robot demo` | Demostración con la plataforma de prueba (`--ventanas` para verla con clics) |

Opción común: `-c ruta\robot.toml`. Por omisión se usa el `robot.toml` de la carpeta
actual. Con `ROBOT_DEPURAR=1` los errores muestran la traza completa.

### 7.7 Dónde guarda las cosas

En `%LOCALAPPDATA%\RobotSubidas\` (o en `[robot] datos`):

| Carpeta / archivo | Qué hay |
| --- | --- |
| `bitacora.sqlite` | El estado de cada archivo y el conteo. **No borrar**: es el soporte para cobrar |
| `sesiones\` | La sesión de cada ventana, para no iniciar sesión cada día |
| `credenciales.json`, `token.json` | Permiso de Google |
| `cache\` | Archivos descargados mientras se suben |
| `evidencias\` | Capturas de pantalla cuando algo sale mal |
| `informes\` | CSV de cada corrida y de cada `robot cuenta` |
| `aprendido\` | Lo que graba `robot aprender` y el borrador de receta |

---

## 8. Cómo se asegura de no equivocarse

- **Bitácora.** `SUBIENDO` se guarda antes del envío: si algo se corta, primero se
  busca en la plataforma y no se sube a ciegas. Un ID no puede quedar en dos
  filas. Una fila que ya tiene ID nunca se vuelve a subir.
- **Hoja.** Cada fila se ubica por el nombre del archivo, no por su número: si alguien
  ordena la hoja mientras el robot trabaja, el ID igual cae en su fila. Nunca se pisa
  una celda con otro ID y todo lo escrito se relee.
- **Auditor.** Antes de enviar revisa el archivo (tamaño y MD5) y que cada campo sea
  igual al de la hoja, leído de vuelta desde la página. Después de enviar revisa el
  formato del ID, que no lo tenga otro archivo y el nombre registrado. Además, cuadra
  la hoja contra la bitácora y verifica en la plataforma.
- **Margen de error.** Con lo verificado calcula, con Wilson al 95 % de confianza,
  hasta cuánto puede estar mal lo subido. Con 0 errores hacen falta 189
  verificaciones para certificar menos del 2 %.
