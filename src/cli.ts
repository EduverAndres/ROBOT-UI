/**
 * La línea de comandos del robot. Todo en español.
 *
 *   robot abrir 4          abre 4 ventanas, esperas a que inicies sesión y sube
 *   robot iniciar          lo mismo, con las ventanas de robot.toml
 *   robot simular          qué subiría y cuánto vale; no toca nada
 *   robot estado           conteo, dinero y auditor, sin subir nada
 *   robot cuenta           liquidación de un periodo + CSV
 *   robot auditar          cuadre hoja ↔ bitácora + muestra en la plataforma
 *   robot aprender         subes 1 archivo a mano y el robot aprende el envío
 *   robot grabar           grabadora de selectores para la receta
 *   robot ensayar          todo armado en 1 ventana SIN el envío final
 *   robot google           autorizar (o volver a autorizar) la cuenta de Google
 *   robot demo             demostración completa con una plataforma de prueba
 */

import { parseArgs } from 'node:util';
import { existsSync, mkdirSync, rmSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawn } from 'node:child_process';
import { cargarConfig, type Config } from './config.ts';
import { cargarReceta, conectar, modoDe, rutas, trabajoDe, RAIZ } from './arranque.ts';
import { Bitacora } from './bitacora.ts';
import { Auditor } from './auditor.ts';
import { Orquestador, preparar, type Preparacion } from './orquestador.ts';
import { GrupoDeVentanas, abrirEdge } from './navegador.ts';
import { GrupoDirectoAuto, type GrupoDeSesiones } from './sesiones.ts';
import { MedidorPc } from './recursos.ts';
import { Tablero, dibujarResumen, C } from './tablero.ts';
import { escucharTeclado } from './teclado.ts';
import { escribirInforme, escribirCuenta } from './informe.ts';
import { emparejar } from './emparejar.ts';
import { dictaminar, nombreDelDictamen, porcentaje } from './margen.ts';
import {
  valorar, pesos, miles, inicioDelDia, rangoDelCorte, leerFecha, fechaHora, bogotaAMs, partesBogota,
} from './conteo.ts';
import { analizar, borradorDeReceta, grabarRed } from './aprender.ts';
import { PlataformaFalsa } from './demo/plataforma-falsa.ts';
import { FuenteCarpeta } from './fuentes/carpeta.ts';
import { HojaCsv } from './fuentes/hoja-csv.ts';
import { AtajadoError, FallaDeSubida, type EnvioArmado } from './carril.ts';
import type { Receta } from './receta.ts';
import type { FuenteDeArchivos, Hoja, Tarea } from './tipos.ts';

const decir = (t = '') => process.stdout.write(`${t}\n`);
const titulo = (t: string) => decir(`\n${C.negrita}${t}${C.reset}`);

class Cancelado extends Error {}

interface Opciones {
  config: string;
  abrir?: number;
  rango?: [number, number];
  limite?: number;
  modo?: string;
  reintentar: boolean;
  desde?: string;
  hasta?: string;
  desdeHoja: boolean;
  archivos: number;
  sesiones: number;
  ventanas: boolean;
}

function leerOpciones(entrada: string[]): { comando: string; o: Opciones } {
  // «--ventanas 3-10» es un rango; «--ventanas» solo (en la demostración) es «con clics».
  const argv = entrada.flatMap((a, i) =>
    a === '--ventanas' && !/^\d+-\d+$/.test(entrada[i + 1] ?? '') ? ['--con-ventanas'] : [a]);
  const { values: v, positionals } = parseArgs({
    args: argv,
    allowPositionals: true,
    options: {
      config: { type: 'string', short: 'c' },
      abrir: { type: 'string' },
      ventanas: { type: 'string' },
      'con-ventanas': { type: 'boolean', default: false },
      rango: { type: 'string' },
      limite: { type: 'string' },
      modo: { type: 'string' },
      reintentar: { type: 'boolean', default: false },
      desde: { type: 'string' },
      hasta: { type: 'string' },
      'desde-hoja': { type: 'boolean', default: false },
      archivos: { type: 'string' },
      sesiones: { type: 'string' },
      ayuda: { type: 'boolean', short: 'h', default: false },
    },
  });
  const comando = v.ayuda ? 'ayuda' : positionals[0] ?? 'ayuda';
  const entero = (s: string | undefined, nombre: string): number | undefined => {
    if (s === undefined) return undefined;
    const n = Number(s);
    if (!Number.isInteger(n) || n < 1) throw new Error(`--${nombre} debe ser un número entero mayor que 0.`);
    return n;
  };
  let rango: [number, number] | undefined;
  const textoRango = v.rango ?? v.ventanas;
  if (textoRango) {
    const m = /^(\d+)-(\d+)$/.exec(textoRango);
    if (!m || Number(m[1]) > Number(m[2]) || Number(m[1]) < 1) throw new Error('El rango va como mínimo-máximo, por ejemplo --ventanas 3-10.');
    rango = [Number(m[1]), Number(m[2])];
  }
  const abrirPos = comando === 'abrir' ? positionals[1] : undefined;
  return {
    comando,
    o: {
      config: v.config ?? join(process.cwd(), 'robot.toml'),
      abrir: entero(v.abrir ?? abrirPos, 'abrir'),
      rango,
      limite: entero(v.limite, 'limite'),
      modo: v.modo,
      reintentar: v.reintentar ?? false,
      desde: v.desde,
      hasta: v.hasta,
      desdeHoja: v['desde-hoja'] ?? false,
      archivos: entero(v.archivos, 'archivos') ?? 360,
      sesiones: entero(v.sesiones, 'sesiones') ?? 3,
      ventanas: v['con-ventanas'] ?? false,
    },
  };
}

// ── Piezas comunes ──────────────────────────────────────────────────────────

function mostrarPreparacion(prep: Preparacion, cfg: Config, auditor: Auditor, modo: string, limite?: number): void {
  const e = prep.emparejado;
  const aSubir = limite ? Math.min(limite, prep.aSubir.length) : prep.aSubir.length;
  const v = valorar(aSubir, cfg.tarifa);
  titulo('RESUMEN ANTES DE EMPEZAR');
  decir(`  Se van a subir ${C.negrita}${miles(aSubir)} archivos${C.reset} → ${C.verde}${C.negrita}${pesos(v.valor)}${C.reset}${limite ? ` (piloto: primeras ${limite})` : ''} · modo ${modo}`);
  decir(`  ${e.yaSubidas.length} filas ya tienen ID · ${prep.yaTrabajadas} ya trabajadas por el robot · ${prep.dudosas.length} a mitad de subida en la corrida anterior (se verifican primero)`);
  decir(`  ${e.sinArchivo.length} sin archivo en Drive · ${e.duplicadasEnFuente.length} nombres repetidos en Drive · ${e.repetidasEnHoja.length} nombres repetidos en la hoja · ${e.sobrantes.length} archivos de Drive que ninguna fila nombra`);
  const chequeo = auditor.chequeoDeArranque(e);
  for (const a of chequeo.avisos) decir(`  ${C.amarillo}• ${a}${C.reset}`);
  for (const b of chequeo.bloqueantes) decir(`  ${C.rojo}✗ ${b}${C.reset}`);
  if (chequeo.bloqueantes.length) throw new Error('El chequeo de arranque encontró problemas que impiden empezar.');
}

/** Muestra el estado de cada ventana hasta que el operador pulse Enter. */
async function esperarVentanas(grupo: GrupoDeVentanas): Promise<void> {
  decir('');
  decir(`  ${C.negrita}Inicia sesión en cada ventana y déjala en la pantalla donde empieza el proceso.${C.reset}`);
  decir('  Pulsa Enter para empezar (las que todavía no estén listas se suman solas) · q para salir.');
  if (!process.stdin.isTTY) return;
  const entrada = process.stdin;
  return new Promise((resolver, rechazar) => {
    const pintar = async () => {
      const d = await grupo.describir().catch(() => []);
      process.stdout.write(`\r\x1b[K  ${d.join('  ·  ')}`);
    };
    const reloj = setInterval(() => void pintar(), 1_000);
    void pintar();
    entrada.setRawMode(true);
    entrada.resume();
    entrada.setEncoding('utf8');
    const alPulsar = (t: string) => {
      const fin = () => {
        clearInterval(reloj);
        entrada.off('data', alPulsar);
        entrada.setRawMode(false);
        entrada.pause();
        decir('');
      };
      if (t === '\r' || t === '\n') {
        fin();
        resolver();
      } else if (t === 'q' || t === 'Q' || t === '\u0003') {
        fin();
        rechazar(new Cancelado('Cancelado por el operador.'));
      }
    };
    entrada.on('data', alPulsar);
  });
}

interface Trabajo {
  cfg: Config;
  receta: Receta;
  modo: 'directo' | 'ventanas';
  bitacora: Bitacora;
  hoja: Hoja;
  fuente: FuenteDeArchivos;
  prep: Preparacion;
  grupo: GrupoDeSesiones;
  limite?: number;
  carpetas: ReturnType<typeof rutas>;
  intervaloReguladorMs?: number;
}

async function trabajar(t: Trabajo): Promise<void> {
  const { cfg, modo } = t;
  const auditor = new Auditor(t.receta, t.bitacora, cfg.auditor);
  const prep = { ...t.prep, aSubir: t.limite ? t.prep.aSubir.slice(0, t.limite) : t.prep.aSubir };
  const tablero = new Tablero();
  const rango = modo === 'directo' ? cfg.directo : cfg.ventanas;
  const orq = new Orquestador(
    {
      hoja: t.hoja, fuente: t.fuente, bitacora: t.bitacora, auditor, receta: t.receta, grupo: t.grupo,
      medidor: new MedidorPc(),
      alAvisar: (a) => {
        if (a.nivel === 'critico' || a.nivel === 'bien') tablero.pitar();
      },
    },
    {
      minimo: rango.minimo,
      maximo: rango.maximo,
      descargasSimultaneas: cfg.pc.descargasSimultaneas,
      tarifa: cfg.tarifa,
      corte: cfg.corte,
      cpuMaxima: cfg.pc.cpuMaxima,
      memoriaMinimaMb: cfg.pc.memoriaMinimaMb,
      carpetaCache: t.carpetas.cache,
      carpetaEvidencias: t.carpetas.evidencias,
      ...(t.intervaloReguladorMs ? { intervaloReguladorMs: t.intervaloReguladorMs } : {}),
    },
  );
  const soltar = escucharTeclado({
    mas: () => void orq.mas(),
    menos: () => orq.menos(),
    pausa: () => orq.alternarPausa(),
    continuar: () => orq.continuarTrasCritico(),
    terminar: () => orq.terminarConCalma(),
    salirYa: () => {
      tablero.detener();
      decir('\nSalida inmediata. Lo que estaba a mitad de subida se verifica al retomar (no se sube doble).');
      process.exit(130);
    },
  });
  tablero.iniciar(() => orq.instantanea());
  let resumen;
  try {
    resumen = await orq.correr(prep);
  } finally {
    tablero.detener();
    soltar();
  }
  const informe = await escribirInforme(t.bitacora.todos(), t.carpetas.informes);
  decir(dibujarResumen(resumen, orq.instantanea(), informe));
}

async function abrirYTrabajar(o: Opciones): Promise<void> {
  const cfg = cargarConfig(o.config);
  const receta = await cargarReceta(cfg.plataforma.receta, cfg.plataforma.url);
  const modo = modoDe(cfg, receta, o.modo);
  // El rango de esta corrida: ventanas en modo ventanas, envíos a la vez en modo directo.
  if (o.rango) {
    const r = modo === 'directo' ? cfg.directo : cfg.ventanas;
    [r.minimo, r.maximo] = o.rango;
  }
  const carpetas = rutas(cfg);
  const bitacora = new Bitacora(carpetas.bitacora, trabajoDe(cfg), receta.nombre);
  let grupo: GrupoDeVentanas | null = null;
  try {
    if (o.reintentar) decir(`Se devolvieron a la cola ${bitacora.reintentarSeguros()} archivos con error o atajados.`);
    const cantidad = o.abrir ?? cfg.ventanas.abrir;
    decir(`Abriendo ${cantidad} ventanas de Edge y leyendo la hoja y la carpeta al mismo tiempo…`);
    const [g, conexion] = await Promise.all([
      GrupoDeVentanas.abrir(receta, modo, cantidad, {
        datos: cfg.datos, visibles: cfg.ventanas.visibles, porSesion: cfg.directo.porSesion, evidencias: carpetas.evidencias,
      }),
      (async () => {
        const { hoja, fuente } = await conectar(cfg, decir);
        return { hoja, fuente, prep: await preparar(hoja, fuente, bitacora, cfg.hoja.llave, cfg.origen.exportarGoogle) };
      })(),
    ]);
    grupo = g;
    const auditor = new Auditor(receta, bitacora, cfg.auditor);
    mostrarPreparacion(conexion.prep, cfg, auditor, modo, o.limite);
    if (conexion.prep.aSubir.length === 0 && conexion.prep.dudosas.length === 0) {
      decir(`\n${C.verde}No hay nada pendiente por subir.${C.reset}`);
    }
    await esperarVentanas(g);
    await trabajar({ cfg, receta, modo, bitacora, ...conexion, grupo: g, limite: o.limite, carpetas });
  } finally {
    await grupo?.cerrar();
    bitacora.cerrar();
  }
}

// ── Comandos ────────────────────────────────────────────────────────────────

async function simular(o: Opciones): Promise<void> {
  const cfg = cargarConfig(o.config);
  const receta = await cargarReceta(cfg.plataforma.receta, cfg.plataforma.url);
  const { hoja, fuente } = await conectar(cfg, decir, { soloLectura: true });
  decir('Leyendo la hoja y la carpeta (sin tocar nada)…');
  const [tabla, archivos] = await Promise.all([hoja.leer(), fuente.listar()]);
  const e = emparejar(tabla.filas, archivos, cfg.hoja.llave, { exportarGoogle: cfg.origen.exportarGoogle });
  const bitacora = new Bitacora(rutas(cfg).bitacora, trabajoDe(cfg), receta.nombre);
  try {
    const yaHechas = e.listas.filter((x) => {
      const r = bitacora.obtener(x.llave);
      return r && r.estado !== 'PENDIENTE' && r.estado !== 'DESCARGADO';
    }).length;
    const pendientes = e.listas.length - yaHechas;
    const v = valorar(pendientes, cfg.tarifa);
    titulo('SIMULACIÓN (no se subió ni se escribió nada)');
    decir(`  ${miles(tabla.filas.length)} filas en la hoja · ${miles(archivos.length)} archivos en ${fuente.describir()}`);
    decir(`  Subiría ${C.negrita}${miles(pendientes)} archivos${C.reset} → ${C.verde}${C.negrita}${pesos(v.valor)}${C.reset} (${v.bloques} bloques de ${cfg.tarifa.archivosPorBloque} + ${v.resto})`);
    decir(`  Modo: ${modoDe(cfg, receta, o.modo)} · receta «${receta.nombre}»`);
    for (const a of new Auditor(receta, bitacora, cfg.auditor).chequeoDeArranque(e).avisos) decir(`  ${C.amarillo}• ${a}${C.reset}`);
    if (e.listas.length) {
      decir('  Primeras filas que subiría:');
      for (const x of e.listas.slice(0, 8)) decir(`    fila ${x.fila.numero}: ${x.fila.llaveOriginal} ← ${x.archivo.ruta}`);
    }
    if (e.sinArchivo.length) decir(`  Sin archivo (primeras): ${e.sinArchivo.slice(0, 5).map((f) => `fila ${f.numero} «${f.llaveOriginal}»`).join(', ')}`);
  } finally {
    bitacora.cerrar();
  }
}

async function estado(o: Opciones): Promise<void> {
  const cfg = cargarConfig(o.config);
  const receta = await cargarReceta(cfg.plataforma.receta, cfg.plataforma.url);
  const b = new Bitacora(rutas(cfg).bitacora, trabajoDe(cfg), receta.nombre);
  try {
    const ahora = Date.now();
    const fin = Number.MAX_SAFE_INTEGER;
    const rango = rangoDelCorte(ahora, cfg.corte);
    const fila = (nombre: string, n: number) => {
      const v = valorar(n, cfg.tarifa);
      decir(`  ${nombre.padEnd(22)} ${miles(n).padStart(8)} archivos · ${String(v.bloques).padStart(4)} bloques + ${String(v.resto).padStart(3)} · ${C.verde}${C.negrita}${pesos(v.valor)}${C.reset}`);
    };
    titulo('CONTEO Y DINERO');
    fila('Hoy', b.contarSubidos(inicioDelDia(ahora), fin));
    fila(`Corte ${rango.etiqueta}`, b.contarSubidos(rango.desde, rango.hasta));
    fila('Total', b.contarSubidos(0, fin));
    const corte = valorar(b.contarSubidos(rango.desde, rango.hasta), cfg.tarifa);
    decir(`  Faltan ${corte.faltan} archivos para el siguiente ${pesos(cfg.tarifa.valorPorBloque)}.`);
    const r = b.resumen();
    titulo(`ESTA HOJA (${trabajoDe(cfg)})`);
    decir(`  ${r.VALIDADO} validados · ${r.SUBIDO} subidos sin verificar · ${r.ERROR} errores · ${r.REVISAR} por revisar · ${r.PENDIENTE + r.DESCARGADO} pendientes · ${r.SUBIENDO} a mitad de subida`);
    const ok = b.contarEventos('verificacion_ok');
    const mal = b.contarEventos('verificacion_falla');
    const cert = dictaminar(mal, ok + mal, cfg.auditor.margenDeError);
    decir(`  Margen de error: ${ok + mal ? `${ok}/${ok + mal} verificados bien, error < ${porcentaje(cert.superior)} (95 %)` : 'sin verificaciones'} → ${nombreDelDictamen(cert.dictamen)} del ${porcentaje(cert.margen, 0)}`);
    const revisar = b.porEstado(['REVISAR', 'ERROR']).slice(0, 10);
    if (revisar.length) {
      decir('  Por revisar / con error (primeros):');
      for (const x of revisar) decir(`    fila ${x.fila} ${x.nombre}: ${x.estado} — ${x.motivo ?? ''}`);
    }
  } finally {
    b.cerrar();
  }
}

async function cuenta(o: Opciones): Promise<void> {
  const cfg = cargarConfig(o.config);
  const receta = await cargarReceta(cfg.plataforma.receta, cfg.plataforma.url);
  const ahora = partesBogota(Date.now());
  const desdeTxt = o.desde ?? `${ahora.anio}-${String(ahora.mes).padStart(2, '0')}-01`;
  const hastaTxt = o.hasta ?? fechaHora(Date.now()).slice(0, 10);
  const desde = leerFecha(desdeTxt);
  const hasta = leerFecha(hastaTxt) + 24 * 3600_000; // el día «hasta» cuenta completo
  if (o.desdeHoja) {
    const { hoja } = await conectar(cfg, decir, { soloLectura: true });
    const tabla = await hoja.leer();
    const col = (n: string) => Object.keys(tabla.filas[0]?.valores ?? {}).find((k) => k.toUpperCase() === n.toUpperCase()) ?? n;
    const n = tabla.filas.filter((f) => {
      if (!f.idExistente) return false;
      const estadoTxt = f.valores[col(cfg.hoja.columnas.estado)] ?? '';
      const fecha = f.valores[col(cfg.hoja.columnas.fecha)] ?? '';
      if (!/^(VALIDADO|SUBIDO)/.test(estadoTxt) || /no lo subió el robot/.test(estadoTxt)) return false;
      const m = /^(\d{4})-(\d{2})-(\d{2}) (\d{2}):(\d{2})/.exec(fecha);
      if (!m) return false;
      const t = bogotaAMs(Number(m[1]), Number(m[2]), Number(m[3]), Number(m[4]), Number(m[5]));
      return t >= desde && t < hasta;
    }).length;
    const v = valorar(n, cfg.tarifa);
    titulo(`CUENTA DESDE LA HOJA ${desdeTxt} a ${hastaTxt}`);
    decir(`  ${miles(n)} archivos · ${v.bloques} bloques + ${v.resto} · ${C.verde}${C.negrita}${pesos(v.valor)}${C.reset}`);
    return;
  }
  const b = new Bitacora(rutas(cfg).bitacora, trabajoDe(cfg), receta.nombre);
  try {
    const registros = b.periodo(desde, hasta);
    const v = valorar(registros.length, cfg.tarifa);
    const ruta = await escribirCuenta(registros, rutas(cfg).informes, desdeTxt, hastaTxt, cfg.tarifa);
    titulo(`CUENTA ${desdeTxt} a ${hastaTxt}`);
    decir(`  ${miles(v.archivos)} archivos subidos por el robot`);
    decir(`  ${v.bloques} bloques completos de ${cfg.tarifa.archivosPorBloque} + ${v.resto} en curso`);
    decir(`  Valor: ${C.verde}${C.negrita}${pesos(v.valor)}${C.reset}`);
    decir(`  Soporte (cada archivo con su ID y su hora): ${ruta}`);
  } finally {
    b.cerrar();
  }
}

async function auditar(o: Opciones): Promise<void> {
  const cfg = cargarConfig(o.config);
  const receta = await cargarReceta(cfg.plataforma.receta, cfg.plataforma.url);
  const modo = modoDe(cfg, receta, o.modo);
  const carpetas = rutas(cfg);
  const bitacora = new Bitacora(carpetas.bitacora, trabajoDe(cfg), receta.nombre);
  let grupo: GrupoDeVentanas | null = null;
  try {
    const { hoja, fuente } = await conectar(cfg, decir);
    decir('Se abre una ventana para consultar en la plataforma lo subido sin verificar.');
    grupo = await GrupoDeVentanas.abrir(receta, modo, 1, {
      datos: cfg.datos, visibles: cfg.ventanas.visibles, porSesion: 1, evidencias: carpetas.evidencias,
    });
    await esperarVentanas(grupo);
    const vacia: Preparacion = {
      emparejado: emparejar([], [], cfg.hoja.llave), aSubir: [], dudosas: [], yaTrabajadas: 0, columnasDeLaHoja: [],
    };
    await trabajar({ cfg, receta, modo, bitacora, hoja, fuente, prep: vacia, grupo, carpetas });
  } finally {
    await grupo?.cerrar();
    bitacora.cerrar();
  }
}

async function aprender(o: Opciones): Promise<void> {
  const cfg = cargarConfig(o.config);
  const receta = await cargarReceta(cfg.plataforma.receta, cfg.plataforma.url);
  const navegador = await abrirEdge(true);
  try {
    const sesion = join(cfg.datos, 'sesiones', 'V1.json');
    const contexto = await navegador.newContext({ viewport: null, storageState: existsSync(sesion) ? sesion : undefined });
    const page = await contexto.newPage();
    await page.goto(receta.urlInicial, { waitUntil: 'domcontentloaded' }).catch(() => undefined);
    titulo('APRENDER EL ENVÍO');
    decir('  1. Inicia sesión en la ventana y déjala en la pantalla donde empieza el proceso.');
    await esperarTecla('     Cuando esté ahí, pulsa Enter aquí.');
    const grabacion = await grabarRed(page);
    decir('  2. Ahora sube UN archivo a mano, como siempre, hasta que la plataforma muestre el ID.');
    await esperarTecla('     Cuando veas el ID en pantalla, pulsa Enter aquí.');
    const g = await grabacion.detener();
    const p = analizar(g);
    mkdirSync(rutas(cfg).aprendido, { recursive: true });
    mkdirSync(join(cfg.datos, 'sesiones'), { recursive: true });
    await contexto.storageState({ path: sesion }).catch(() => undefined);
    const marca = fechaHora(Date.now()).replace(' ', '_').replace(/:/g, '');
    const rutaJson = join(rutas(cfg).aprendido, `aprendido-${marca}.json`);
    const rutaBorrador = join(rutas(cfg).aprendido, `borrador-${marca}.ts`);
    writeFileSync(rutaJson, JSON.stringify(p, null, 2), 'utf8');
    writeFileSync(rutaBorrador, borradorDeReceta(p, receta.urlBase, page.url()), 'utf8');
    titulo('LO QUE SE APRENDIÓ');
    decir(`  Modo sugerido: ${C.negrita}${p.modo}${C.reset}`);
    if (p.envio) {
      decir(`  El archivo va a: ${p.envio.url} (campo «${p.envio.archivo}»)`);
      decir(`  Campos: ${Object.entries(p.envio.campos).map(([k, v]) => `${k} = «${v.slice(0, 40)}»`).join(' · ') || '(ninguno)'}`);
    }
    if (p.ficha) decir(`  Antes de cada envío se copia del formulario: ${[...p.ficha.ocultos, ...(p.ficha.cabecera ? [`cabecera ${p.ficha.cabecera.nombre}`] : [])].join(', ')}`);
    if (p.id) decir(`  El ID viene en: ${p.id.de} (ejemplo: ${p.id.ejemplo})`);
    for (const m of p.motivos) decir(`  ${C.amarillo}• ${m}${C.reset}`);
    decir(`  Guardado: ${rutaJson}`);
    decir(`  Borrador de receta: ${rutaBorrador}`);
  } finally {
    await navegador.close();
  }
}

async function esperarTecla(mensaje: string): Promise<void> {
  const { createInterface } = await import('node:readline/promises');
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  try {
    await rl.question(`${mensaje} `);
  } finally {
    rl.close();
  }
}

async function grabar(o: Opciones): Promise<void> {
  const cfg = cargarConfig(o.config);
  const receta = await cargarReceta(cfg.plataforma.receta, cfg.plataforma.url);
  const sesion = join(cfg.datos, 'sesiones', 'V1.json');
  const args = [join(RAIZ, 'node_modules', 'playwright-core', 'cli.js'), 'codegen', '--channel', 'msedge', '--lang', 'es-CO'];
  if (existsSync(sesion)) args.push('--load-storage', sesion);
  args.push(receta.urlInicial);
  decir('Se abre la grabadora: cada clic que hagas queda escrito con su selector. Copia los selectores a la receta.');
  await new Promise<void>((r) => spawn(process.execPath, args, { stdio: 'inherit' }).on('exit', () => r()));
}

/** Se lanza desde el auditor durante el ensayo: corta justo antes del envío. */
class EnsayoCompleto extends FallaDeSubida {
  readonly armado: EnvioArmado;
  constructor(armado: EnvioArmado) {
    super('ensayo completo', 'no');
    this.armado = armado;
  }
}

async function ensayar(o: Opciones): Promise<void> {
  const cfg = cargarConfig(o.config);
  const receta = await cargarReceta(cfg.plataforma.receta, cfg.plataforma.url);
  const modo = modoDe(cfg, receta, o.modo);
  const carpetas = rutas(cfg);
  const bitacora = new Bitacora(carpetas.bitacora, trabajoDe(cfg), receta.nombre);
  let grupo: GrupoDeVentanas | null = null;
  try {
    const { hoja, fuente } = await conectar(cfg, decir);
    const [g, tabla, archivos] = await Promise.all([
      GrupoDeVentanas.abrir(receta, modo, 1, { datos: cfg.datos, visibles: true, porSesion: 1, evidencias: carpetas.evidencias }),
      hoja.leer(),
      fuente.listar(),
    ]);
    grupo = g;
    const e = emparejar(tabla.filas, archivos, cfg.hoja.llave, { exportarGoogle: cfg.origen.exportarGoogle });
    const t: Tarea | undefined = e.listas.find((x) => {
      const r = bitacora.obtener(x.llave);
      return !r || r.estado === 'PENDIENTE';
    });
    if (!t) throw new Error('No hay ninguna fila pendiente para ensayar.');
    decir(`Ensayo con la fila ${t.fila.numero}: «${t.fila.llaveOriginal}» ← ${t.archivo.ruta}`);
    await esperarVentanas(g);
    while (g.sesiones()[0]?.estado !== 'lista') await new Promise((r) => setTimeout(r, 500));
    const destino = join(carpetas.cache, 'ensayo', t.archivo.nombre);
    const d = await fuente.descargar(t.archivo, destino);
    const auditor = new Auditor(receta, bitacora, cfg.auditor);
    const problema = auditor.revisarArchivo(t, d);
    if (problema) throw new Error(`El auditor rechazaría el archivo: ${problema}`);
    const carril = g.carriles(g.sesiones()[0]!.nombre)[0]!;
    try {
      await carril.subir(t, destino, (armado) => {
        auditor.autorizarEnvio(t, armado);
        throw new EnsayoCompleto(armado);
      });
      decir(`${C.rojo}El ensayo no se detuvo antes del envío: revisa la receta.${C.reset}`);
    } catch (err) {
      if (err instanceof EnsayoCompleto) {
        titulo('ENSAYO COMPLETO (no se envió nada)');
        for (const [campo, valor] of Object.entries(err.armado.esperados)) {
          decir(`  ${campo}: «${err.armado.campos[campo]}» ${C.verde}✓ igual a la hoja${C.reset}`);
        }
        decir(`  Archivo: «${err.armado.archivoNombre}» ${C.verde}✓${C.reset}`);
        decir('  El auditor autorizó el envío. En una corrida real, aquí se pulsaría enviar.');
        if (modo === 'ventanas') await esperarTecla('  Mira la ventana con el formulario lleno y pulsa Enter para cerrar.');
      } else if (err instanceof AtajadoError) {
        decir(`${C.rojo}El auditor atajó el envío: ${err.message}${C.reset}`);
      } else throw err;
    } finally {
      rmSync(join(carpetas.cache, 'ensayo'), { recursive: true, force: true });
    }
  } finally {
    await grupo?.cerrar();
    bitacora.cerrar();
  }
}

async function google(o: Opciones): Promise<void> {
  const cfg = cargarConfig(o.config);
  if (existsSync(cfg.google.token)) unlinkSync(cfg.google.token);
  const { hoja, fuente } = await conectar(cfg, decir, { soloLectura: true });
  const [tabla, archivos] = await Promise.all([hoja.leer(), fuente.listar()]);
  decir(`${C.verde}Google quedó autorizado.${C.reset} ${miles(archivos.length)} archivos en ${fuente.describir()} · ${miles(tabla.filas.length)} filas en ${hoja.describir()}.`);
  decir(`Columnas de la hoja: ${tabla.encabezados.filter(Boolean).join(' · ')}`);
}

async function demo(o: Opciones): Promise<void> {
  const dir = join(tmpdir(), 'robot-subidas-demo');
  rmSync(dir, { recursive: true, force: true });
  mkdirSync(join(dir, 'drive'), { recursive: true });
  const n = o.archivos;
  const conVentanas = o.ventanas;
  const plataforma = new PlataformaFalsa({
    latenciaMs: conVentanas ? [100, 400] : [250, 1200],
    fallo500Antes: 0.02,
    fallo500Despues: 0.01,
    cortarDespues: 0.005,
    maxSimultaneas: 10,
    aviso: conVentanas ? 0.1 : 0,
  });
  await plataforma.iniciar();
  const filas = ['NOMBRE ARCHIVO;ASUNTO'];
  for (let i = 1; i <= n; i++) {
    const caja = join(dir, 'drive', `CAJA ${Math.ceil(i / 100)}`);
    mkdirSync(caja, { recursive: true });
    const nombre = `DOCUMENTO_${String(i).padStart(4, '0')}.pdf`;
    writeFileSync(join(caja, nombre), `%PDF-1.4 documento de demostración ${i}\n${'.'.repeat(i % 200)}`);
    filas.push(`${nombre};Radicación de prueba ${i}`);
  }
  const rutaHoja = join(dir, 'tabla.csv');
  writeFileSync(rutaHoja, `﻿${filas.join('\r\n')}\r\n`, 'utf8');
  const cfg = cargarConfigDemo(dir);
  const receta = await cargarReceta('falsa', plataforma.url);
  const modo = conVentanas ? 'ventanas' : 'directo';
  const carpetas = rutas(cfg);
  const bitacora = new Bitacora(carpetas.bitacora, 'demo', receta.nombre);
  const hoja = new HojaCsv(rutaHoja, { filaEncabezado: 1, columnas: cfg.hoja.columnas, llave: cfg.hoja.llave });
  const fuente = new FuenteCarpeta(join(dir, 'drive'));
  let grupo: GrupoDeSesiones;
  titulo('DEMOSTRACIÓN');
  decir(`  Plataforma de prueba en ${plataforma.url} (falla a propósito de vez en cuando: 500, cortes de conexión).`);
  decir(`  ${n} archivos en ${join(dir, 'drive')} · hoja ${rutaHoja}`);
  decir('  La bitácora de la demostración es aparte: no suma a tu conteo real.');
  if (conVentanas) {
    const g = await GrupoDeVentanas.abrir(receta, 'ventanas', o.sesiones, {
      datos: join(dir, 'datos'), visibles: true, porSesion: 1, evidencias: carpetas.evidencias,
    });
    grupo = g;
    decir('  En cada ventana escribe cualquier usuario y clave y pulsa Entrar.');
    const prep = await preparar(hoja, fuente, bitacora, cfg.hoja.llave, false);
    mostrarPreparacion(prep, cfg, new Auditor(receta, bitacora, cfg.auditor), modo);
    await esperarVentanas(g);
    try {
      await trabajar({ cfg, receta, modo, bitacora, hoja, fuente, prep, grupo, carpetas, intervaloReguladorMs: 15_000 });
    } finally {
      await g.cerrar();
    }
  } else {
    const g = new GrupoDirectoAuto(receta, 3, async () => ({ sid: plataforma.iniciarSesion() }));
    await g.abrir(o.sesiones);
    grupo = g;
    const prep = await preparar(hoja, fuente, bitacora, cfg.hoja.llave, false);
    mostrarPreparacion(prep, cfg, new Auditor(receta, bitacora, cfg.auditor), modo);
    decir(`  ${o.sesiones} sesiones de prueba ya iniciadas. Empieza en 3 segundos…`);
    await new Promise((r) => setTimeout(r, 3_000));
    await trabajar({ cfg, receta, modo, bitacora, hoja, fuente, prep, grupo, carpetas, intervaloReguladorMs: 6_000 });
  }
  bitacora.cerrar();
  await plataforma.detener();
  decir(`  Revisa la hoja con los ID: ${rutaHoja}`);
}

function cargarConfigDemo(dir: string): Config {
  const ruta = join(dir, 'robot.toml');
  writeFileSync(ruta, `[robot]
datos = "datos"
[origen]
tipo = "carpeta"
carpeta = "drive"
[hoja]
tipo = "csv"
hoja = "tabla.csv"
[plataforma]
receta = "falsa"
[directo]
minimo = 2
maximo = 9
por_sesion = 3
[ventanas]
minimo = 1
maximo = 8
[auditor]
muestra_por_bloque = 5
[pc]
memoria_minima_mb = 256
`, 'utf8');
  return cargarConfig(ruta);
}

function ayuda(): void {
  decir(`
${C.negrita}ROBOT DE SUBIDAS${C.reset} — sube archivos de Google Drive a una plataforma y escribe el ID en la hoja.

${C.negrita}Trabajo diario${C.reset}
  robot abrir 4                 abre 4 ventanas; inicias sesión en cada una, Enter, y el robot trabaja
  robot iniciar                 lo mismo con las ventanas de robot.toml
      --limite 5                piloto con las primeras 5 filas
      --ventanas 3-10           mínimo y máximo para esta corrida
      --modo ventanas           forzar los clics (por omisión: directo si la receta lo trae)
      --reintentar              devolver a la cola lo atajado y los errores
  robot simular                 qué subiría y cuánto vale; no toca nada
  robot estado                  conteo, dinero, margen de error y lo pendiente por revisar
  robot cuenta --desde 2026-12-01 --hasta 2026-12-15
                                liquidación del periodo + CSV de soporte (--desde-hoja: contar desde la hoja)
  robot auditar                 cuadre hoja ↔ bitácora + verificación en la plataforma

${C.negrita}Enseñarle una plataforma${C.reset}
  robot aprender                subes 1 archivo a mano y el robot aprende el envío
  robot grabar                  grabadora de clics y selectores
  robot ensayar                 todo armado en 1 ventana SIN el envío final

${C.negrita}Otros${C.reset}
  robot google                  autorizar (o volver a autorizar) la cuenta de Google
  robot demo                    demostración con una plataforma de prueba (--ventanas para verla con clics)

Opción común: -c ruta\\robot.toml (por omisión, el robot.toml de la carpeta actual).
Teclas mientras trabaja: [+] más  [−] menos  [p] pausa  [c] seguir tras un crítico  [q] terminar con calma
`);
}

async function main(): Promise<void> {
  const { comando, o } = leerOpciones(process.argv.slice(2));
  const comandos: Record<string, (o: Opciones) => Promise<void>> = {
    abrir: abrirYTrabajar,
    iniciar: abrirYTrabajar,
    simular,
    estado,
    cuenta,
    auditar,
    aprender,
    grabar,
    ensayar,
    google,
    demo,
  };
  if (comando === 'ayuda') return ayuda();
  const f = comandos[comando];
  if (!f) {
    ayuda();
    throw new Error(`No conozco el comando «${comando}».`);
  }
  await f(o);
}

main().then(
  () => process.exit(0),
  (e: unknown) => {
    if (e instanceof Cancelado) {
      decir(`\n${e.message}`);
      process.exit(0);
    }
    process.stderr.write(`\n${C.rojo}✗ ${(e as Error).message}${C.reset}\n`);
    if (process.env['ROBOT_DEPURAR']) process.stderr.write(`${(e as Error).stack}\n`);
    process.exit(1);
  },
);
