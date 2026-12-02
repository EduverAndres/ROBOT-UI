# Prompt para continuar el proyecto

Copia todo lo que está debajo de la línea y pégalo en OpenCode (o en otra IA)
abierta en la carpeta del proyecto.

---

Vas a continuar el proyecto **Robot de subidas**, que está en esta carpeta.
Responde y escribe todo en **español**: explicaciones, comentarios, nombres de
funciones y variables, mensajes al operador y commits.

## Contexto

El robot sube a **ControlDoc** (Universidad de Cartagena,
https://unicartagena.com.co/ControlDoc/Home/Login) los PDF que están en **Google
Drive**, uno por cada fila de un **Excel local**. Después de cada carga captura el
código único que muestra ControlDoc y lo escribe en la fila exacta del Excel,
conservando el formato del archivo. Trabaja con **4 ventanas de Edge a la vez**,
donde el operador inicia sesión. Si ControlDoc lo permite, usa el modo directo,
que es el más rápido; si no, da clics como una persona. Lo que importa es que
funcione y sea lo más rápido posible.

**Antes de tocar código, lee `README.md` completo (secciones 1 a 4).** Ahí están el
estado real, las reglas que no se pueden romper y el detalle de cada tarea.

## Decisiones ya tomadas (no las reabras)

- **Se sigue en Node.js 24 + TypeScript**, con el motor que ya existe. No se
  reescribe en Python. Equivalencias: OpenPyXL → `exceljs`; FastAPI → servidor HTTP
  local en Node; Playwright, Google Drive API y React se mantienen.
- **No asumas cómo funcionan los formularios de ControlDoc.** No escribas su receta
  ni entres a explorar la plataforma hasta que el dueño entregue las capturas y la
  explicación del procedimiento manual. Si te falta un dato, pregúntalo.

## Lo que falta, en orden

Mientras el dueño entrega las evidencias de ControlDoc, haz las tareas 0, 2, 3 y 6.

0. **Pruebas colgadas.** `tests/orquestador.test.ts` se queda colgado: más de 15
   minutos sin usar CPU, incluso corriéndolo solo con `--test-timeout=90000`. Las
   otras 54 pruebas que alcanzaron a correr pasan. Averigua la causa (¿un
   `setInterval`, un servidor o la bitácora quedan abiertos? ¿una espera que nunca
   se cumple?) y arréglala sin `--test-force-exit` ni saltarte pruebas.
   **Hecho cuando** `npm test` termine con las 78 pruebas en verde.
1. **Evidencias de ControlDoc** (las entrega el dueño): capturas de cada paso, qué
   columna del Excel va en cada campo, dónde están los PDF en Drive y cómo se
   llaman, el mensaje de confirmación y el formato exacto del código, la columna
   del Excel donde va el código, y si hay captcha, confirmaciones o avisos.
2. **Excel local `.xlsx`.** Crea `src/fuentes/hoja-excel.ts` (`HojaExcel implements
   Hoja`) con `exceljs`, tomando como modelo `src/fuentes/hoja-csv.ts` y
   `src/hoja-comun.ts`:
   - ubicar cada fila por su llave, nunca pisar otro ID y releer lo escrito;
   - leer el texto que se ve en cada celda, sin perder ceros a la izquierda;
   - escribir el código como texto y la fecha como `AAAA-MM-DD HH:MM`, hora de Bogotá;
   - guardar con temporal y renombrado, y hacer una copia `.bak` al empezar;
   - ante un archivo bloqueado por Excel, reintentar y luego dar un error claro;
   - conectarlo en `src/config.ts` (`tipo = "excel"`), en `src/arranque.ts` y en
     `robot.toml.ejemplo`, con pruebas en `tests/hojas.test.ts`.
3. **Interfaz web** sobre el mismo motor: comando `robot web`, servidor solo en
   `127.0.0.1`, React + Vite en `web/`. Debe permitir:
   - seleccionar el Excel (el robot trabaja sobre una copia en su carpeta de datos);
   - conectar Drive y pegar el enlace de la carpeta;
   - ver los registros pendientes, procesados y con error;
   - ver el estado de cada ventana;
   - iniciar, pausar, reanudar y terminar;
   - ver el progreso en vivo (`Orquestador.instantanea()` enviado por Server-Sent Events);
   - descargar el Excel actualizado;
   - **reprocesar una fila que ya tiene código, solo con autorización explícita y
     anotada en la bitácora**. Hoy esas filas siempre se saltan.

   Mueve la lógica de `abrirYTrabajar()` (`src/cli.ts`) a una función que usen la
   consola y la web.
4. **Receta de ControlDoc** en `src/plataformas/controldoc.ts`, **solo con las
   evidencias**. Usa como modelos `src/plataformas/falsa.ts` y `falsa-clasica.ts`.
   Siempre la parte de ventanas (`pantallas`, `pasos`, `id`); además `directo`, si
   `robot aprender` muestra que se puede. Pon el `formatoId` exacto y selectores
   estables. **Hecho cuando** `robot ensayar` diga «El auditor autorizó el envío» y
   `robot iniciar --limite 1` cargue un PDF y escriba su código en la fila correcta.
5. **Ampliar los pasos solo si ControlDoc lo necesita.** Lo más probable es tener
   que aceptar los diálogos `confirm()`: hoy Playwright los cancela y el envío no
   sale. Otros casos: esperar a una barra de progreso, casillas, listas que no son
   `<select>`, iframes. La tabla está en la Tarea 5 del README. Cada ampliación
   lleva su caso en la plataforma falsa y su prueba.
6. **Google Drive de verdad:** credencial OAuth de escritorio y `robot google`.
   Comprueba que lista la carpeta con sus subcarpetas, que descarga y que el MD5
   coincide.
7. **Piloto:** `robot simular` → `robot ensayar` → `--limite 5` (revisar en el Excel
   **y** en ControlDoc) → `--limite 50` con 2 ventanas → 4 ventanas sin límite.
8. **Velocidad:** prueba el modo directo (`--modo directo`) y ajusta `[directo]` y
   `[ventanas]` según el tablero.

## Reglas que no se pueden romper

- Nunca cargar un documento dos veces: `SUBIENDO` se guarda **antes** del envío final.
- El auditor autoriza cada envío (`autorizar(armado)`). Lo que no cuadra no sale.
- Un código pertenece a una sola fila. Las filas se ubican por llave, nunca por número.
- Solo se escribe en el Excel lo que ControlDoc confirmó.
- Todo lo propio de ControlDoc va en su receta, nunca en el motor.
- Node 24 ejecuta `.ts` directamente: nada de `enum`, `namespace` ni propiedades en
  el constructor; los imports llevan `.ts`.
- Antes de dar algo por terminado: `npm test` y `npm run tipos` en verde. Si una
  prueba de estas reglas falla, el código está mal: no cambies la prueba.
- Nunca subas al repositorio `robot.toml`, credenciales, tokens, sesiones,
  bitácora, Excel con datos reales ni PDF.
- Commits pequeños, con mensaje en español.
