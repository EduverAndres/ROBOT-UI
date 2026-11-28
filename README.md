# Robot de subidas

Sube a una plataforma web los archivos que están en una carpeta de **Google Drive**,
según lo que dice una **hoja de Google Sheets** (una fila = un archivo). Por cada
archivo, la plataforma devuelve un ID, y el robot lo escribe en la fila del archivo.

- **Rápido.** Trabaja con varias ventanas o envíos a la vez y no hace esperas fijas.
  Si la plataforma lo permite, ni siquiera hace clics: repite el mismo envío que
  hace la página (no hace falta que la plataforma tenga API).
- **No se equivoca en silencio.** Un auditor revisa cada archivo antes y después de
  enviarlo, cuadra la hoja contra la bitácora y mide el margen de error. Lo que
  no cuadra se ataja antes de enviar o detiene todo hasta que alguien lo revise.
- **Cuenta la plata.** Lleva en vivo cuántos archivos se subieron y cuánto valen
  (180 archivos = $50.000): en la corrida, hoy, en el periodo de corte y en total.

---

## Lo que necesita el PC

- Windows 10 u 11 con **Microsoft Edge** (ya viene instalado).
- **Node.js 24** o más nuevo: <https://nodejs.org> (versión LTS).

## Puesta en marcha (una sola vez)

### 1. Instalar

En una consola, dentro de la carpeta del robot:

```
npm install
```

Para escribir solo `robot` en vez de la ruta completa, agrega la carpeta del
robot a la variable `PATH` de Windows. Si no, usa `.\robot.cmd`.

### 2. Permiso de Google (Drive y Sheets)

El robot usa tu propia cuenta de Google. En Drive solo puede **leer**: no puede
borrar ni mover nada, ni por error. En la hoja puede escribir.

1. Entra a <https://console.cloud.google.com> y crea un proyecto (por ejemplo «Robot subidas»).
2. En **APIs y servicios → Biblioteca**, habilita **Google Drive API** y **Google Sheets API**.
3. Configura la **pantalla de consentimiento de OAuth**:
   - Si tu correo es de Google Workspace (de la empresa), elige **Interno**.
   - Si es una cuenta normal de Gmail, elige **Externo** y agrega tu correo como
     usuario de prueba. Mientras la app esté «en pruebas», Google pide volver a
     autorizar cada 7 días: se hace con `robot google`.
4. En **Credenciales → Crear credenciales → ID de cliente de OAuth**, elige el
   tipo **App de escritorio** y descarga el JSON.
5. Guárdalo como `%LOCALAPPDATA%\RobotSubidas\credenciales.json` (o pon su ruta en `robot.toml`).
6. Corre `robot google`. Se abre el navegador para autorizar y, al terminar, el
   robot dice cuántos archivos ve en la carpeta y qué columnas tiene la hoja.

Si tu empresa no deja crear credenciales OAuth, usa una **cuenta de servicio**:
comparte la carpeta y la hoja con el correo de esa cuenta y pon la ruta de su
JSON en `[google] cuenta_de_servicio`.

### 3. Configurar

Copia `robot.toml.ejemplo` como `robot.toml` y llena:

- el **enlace de la carpeta** de Drive y el **enlace de la hoja**, con su pestaña;
- la **columna** que trae el nombre del archivo (por ejemplo `NOMBRE ARCHIVO`);
- la **receta** de la plataforma;
- las **ventanas**, el **margen de error**, la **tarifa** y el **corte**.

Si algo está mal escrito, el robot dice exactamente qué y dónde.

---

## Trabajo diario

1. Abre la consola en la carpeta del robot y escribe:

   ```
   robot abrir 4
   ```

2. Se abren 4 ventanas de Edge en mosaico, tituladas `[V1]`…`[V4]`. Mientras
   tanto, el robot lee la hoja y la carpeta, y te muestra cuánto va a subir y
   cuánto vale.
3. **Inicia sesión en cada ventana** y déjala en la pantalla donde empieza el
   proceso. La consola te va diciendo `V1 lista ✓ · V2 falta iniciar sesión…`.
4. Pulsa **Enter**. El robot empieza; las ventanas que todavía no estén listas
   se suman solas cuando lo estén.
5. **No toques las ventanas.** Puedes minimizarlas: siguen trabajando igual.
6. Mira el tablero:

   ```
    ROBOT DE SUBIDAS · MODO DIRECTO · plataforma … · en marcha 02:14:37 · 9 envíos a la vez (2–12)
   ┌──────────────┬────────────┬────────────┬──────────────────┬──────────────┐
   │              │  CORRIDA   │    HOY     │  CORTE 1–15 dic  │    TOTAL     │
   ├──────────────┼────────────┼────────────┼──────────────────┼──────────────┤
   │ Subidos      │        412 │        612 │            2.445 │       10.875 │
   │ Bloques      │   2 + 52   │   3 + 72   │     13 + 105     │   60 + 75    │
   │ Valor        │   $114.444 │   $170.000 │         $679.167 │   $3.020.833 │
   └──────────────┴────────────┴────────────┴──────────────────┴──────────────┘
    Bloque del corte ██████████████░░░░░░░░░░ 105/180 · faltan 75 para +$50.000 (~11:42)
    Ritmo            6,4 archivos/min · $106.667/hora
    Proyección       4.120 por subir → $1.144.444 · termina ~22:14
    AUDITOR          0 críticos · 2 atajados antes de enviar · cuadre hoja/bitácora ✓
   ```

7. Para parar, pulsa **q**. Cada ventana termina el archivo que tiene en la mano
   y el robot cierra ordenadamente. Si se va la luz, al día siguiente corres el
   mismo comando y el robot retoma donde iba, **sin subir nada dos veces**.

### Teclas mientras trabaja

| Tecla | Qué hace |
| --- | --- |
| `+` | una ventana o un envío simultáneo más (dentro del máximo) |
| `−` | uno menos (dentro del mínimo) |
| `p` | pausar o seguir; también da por atendida una alarma de fallas |
| `c` | seguir después de revisar un error crítico |
| `q` | terminar con calma |
| `Ctrl+C` dos veces | salir ya (lo que estaba a medio subir se verifica al retomar) |

### Para cobrar

```
robot cuenta --desde 2026-12-01 --hasta 2026-12-15
```

Muestra los archivos, los bloques y el valor del periodo, y deja un CSV con cada
archivo, su ID y la hora en que se subió. Si se perdiera la bitácora, agrega
`--desde-hoja` y cuenta desde la columna `FECHA SUBIDA` de la hoja.

---

## Qué hacer si…

| Ves | Qué pasó | Qué hacer |
| --- | --- | --- |
| Franja roja **DETENIDO POR EL AUDITOR** | Algo que ya pasó no cuadra: un ID que es de otro archivo, uno repetido, o un ID que no aparece en la plataforma | Revisa lo que dice. Ningún ID equivocado llegó a la hoja. Pulsa `c` para seguir o `q` para terminar |
| Franja amarilla **ALARMA** | Están fallando muchos archivos seguidos: algo cambió (la plataforma, la sesión o la hoja) | Mira los avisos. Arréglalo y pulsa `p` |
| `sesión vencida → inicia sesión en V2` | Se venció la sesión de esa ventana | Inicia sesión en esa ventana y déjala en la pantalla inicial. Sigue sola |
| `en pausa: … → déjala en la pantalla inicial` | La ventana vio una pantalla que no conoce, o un captcha | Resuélvelo en esa ventana y déjala en la pantalla inicial |
| Fila `REVISAR: atajado antes de enviar…` | El auditor no dejó enviar: algún dato no coincidía con la hoja | Corrige la hoja y corre con `--reintentar` |
| Fila `REVISAR: envío incierto…` | Se envió, la conexión se cortó y no se pudo confirmar | Busca el archivo en la plataforma. Si está, escribe su ID en la fila; si no, corre con `--reintentar` |
| Fila `ERROR: …` | La plataforma lo rechazó o el archivo de Drive está dañado | Lee el motivo y corrige. `--reintentar` lo vuelve a intentar |
| `VALIDADO (ya estaba en la plataforma…)` | Otra persona ya lo había subido | Nada. El robot escribió su ID, pero **no lo cobra** |

`robot estado` muestra en cualquier momento el conteo, el dinero, el margen de
error y lo que está por revisar.

---

## Enseñarle una plataforma nueva

1. **Capturas.** Toma una captura de cada paso del proceso, señalando dónde se hace
   clic, qué se llena, y dónde aparece el ID. Si existe, incluye también la
   pantalla donde se consulta un documento ya subido.
2. `robot aprender`. Abre una ventana; inicias sesión y subes **un** archivo a
   mano, como siempre. El robot graba el envío y te dice:
   - a dónde va el archivo y con qué campos;
   - qué campos ocultos o ficha de seguridad hay que copiar antes de cada envío;
   - dónde viene el ID (datos, página o redirección);
   - si hay captcha, en cuyo caso recomienda el modo ventanas.

   Deja además un borrador de la receta.
3. `robot grabar` abre la grabadora: cada clic queda escrito con su selector.
4. Con eso se escribe la receta en `src/plataformas/<nombre>.ts`. Mira
   `src/plataformas/falsa.ts` (moderna) y `falsa-clasica.ts` (formulario clásico,
   sin API) como modelo.
5. `robot ensayar` hace todo el proceso en una ventana **hasta antes del envío
   final**, con el auditor activo. No sube nada.
6. `robot simular` muestra qué subiría y cuánto vale.
7. Piloto: `robot iniciar --limite 5`. Revisa esas 5 filas en la hoja y en la plataforma.
8. Sube el rango poco a poco (`--ventanas 2-4`, luego más) mirando el tablero.

### Modo directo y modo ventanas

| | Modo directo | Modo ventanas |
| --- | --- | --- |
| Cómo sube | Repite el envío que hace la página, con la sesión de tus ventanas | Hace los clics en cada ventana |
| Velocidad | ~1–3 s por archivo, varios a la vez | ~10–30 s por archivo por ventana |
| Recursos | Casi nada (no dibuja páginas) | ~150 MB por ventana |
| Cuándo | Lo normal, si la receta lo trae | Si la plataforma pide captcha en cada envío o no deja repetir el envío |

En los dos modos, el auditor reconsulta en la plataforma **cada** archivo subido,
si la receta sabe consultar.

---

## Todos los comandos

| Comando | Qué hace |
| --- | --- |
| `robot abrir 4` / `robot iniciar` | Abre las ventanas, espera a que inicies sesión y sube |
| `  --limite 5` | Piloto con las primeras 5 filas pendientes |
| `  --ventanas 3-10` | Mínimo y máximo para esta corrida |
| `  --modo ventanas` | Forzar los clics |
| `  --reintentar` | Volver a la cola lo atajado y los errores (nunca lo que pudo llegar) |
| `robot simular` | Qué subiría y cuánto vale. No toca nada |
| `robot estado` | Conteo, dinero, margen de error y lo pendiente por revisar |
| `robot cuenta --desde … --hasta …` | Liquidación de un periodo, con CSV de soporte |
| `robot auditar` | Cuadre de la hoja contra la bitácora y verificación en la plataforma |
| `robot aprender` | Aprender el envío de una plataforma |
| `robot grabar` | Grabadora de clics y selectores |
| `robot ensayar` | Todo armado en una ventana, sin el envío final |
| `robot google` | Autorizar, o volver a autorizar, la cuenta de Google |
| `robot demo` | Demostración con una plataforma de prueba (`--ventanas` para verla con clics) |

---

## Cómo se asegura de no equivocarse

- **Bitácora (SQLite).** Cada archivo pasa por `PENDIENTE → DESCARGADO →
  SUBIENDO → SUBIDO(id) → VALIDADO`, o termina en `REVISAR` o `ERROR` con su motivo.
  - `SUBIENDO` se guarda **antes** del clic. Si algo se corta, no se vuelve a
    subir a ciegas: primero se busca en la plataforma.
  - Un ID no puede quedar en dos filas: lo impide la base de datos misma.
  - Una fila que ya tiene ID nunca se vuelve a subir.
- **Hoja.** Cada fila se ubica **por su nombre de archivo, no por su número**: si
  alguien ordena la hoja mientras el robot trabaja, el ID igual cae en su fila.
  El robot nunca pisa una celda que ya tiene otro ID, y relee todo lo que escribe.
- **Auditor.**
  - **Antes de enviar**: archivo correcto y entero (huella MD5 de Drive), y cada
    campo igual al de la hoja, leído de vuelta desde la página.
  - **Después de enviar**: formato del ID, que no lo tenga otro archivo, y que el
    nombre registrado sea el del archivo.
  - **Siempre**: verifica en la plataforma y cuadra la hoja contra la bitácora.
- **Margen de error.** El auditor calcula con Wilson, al 95 % de confianza, hasta
  cuánto puede estar mal lo subido, y lo compara con el margen fijado. Con 0
  errores, hacen falta 189 verificaciones para certificar menos del 2 %.

---

## Para quien mantenga el código

```
npm test          # todas las pruebas (incluye Edge sin mostrarse)
npm run tipos     # revisión de tipos de TypeScript
```

| Carpeta / archivo | Qué es |
| --- | --- |
| `src/cli.ts` | Los comandos |
| `src/orquestador.ts` | Descargar → auditor → subir → auditor → escribir, con el regulador y las pausas |
| `src/auditor.ts`, `src/margen.ts` | El auditor y el margen de error (Wilson) |
| `src/bitacora.ts` | El estado de cada archivo y el conteo |
| `src/conteo.ts`, `src/tablero.ts` | Dinero, cortes, ritmo y el tablero de la consola |
| `src/directo.ts` | El modo directo (envío HTTP con la sesión) |
| `src/navegador.ts` | Edge, las ventanas, el reconocedor de pantallas y el modo ventanas |
| `src/aprender.ts` | `robot aprender` |
| `src/receta.ts`, `src/plataformas/` | Las recetas de cada plataforma |
| `src/google/`, `src/fuentes/` | Drive, Sheets, carpeta local y CSV |
| `src/demo/plataforma-falsa.ts` | La plataforma de prueba, con todos los escenarios |

Node 24 ejecuta los `.ts` directamente, sin compilar. Por eso solo se usa sintaxis
de tipos que se puede borrar: nada de `enum`, `namespace` ni propiedades en el
constructor.
