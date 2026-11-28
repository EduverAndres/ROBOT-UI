/**
 * El tablero en vivo en la consola, en español. Dibujo propio con códigos ANSI:
 * sin librerías, se redibuja dos veces por segundo en la pantalla alterna y, al
 * terminar, deja el resumen en la consola normal.
 */

import { valorar, pesos, miles, duracion, hhmm, decimal, pesosPorHora, cuandoSeLlega, type Tarifa } from './conteo.ts';
import { porcentaje, nombreDelDictamen } from './margen.ts';
import type { Instantanea, Resumen, Aviso } from './orquestador.ts';

const E = '\x1b[';
export const C = {
  reset: `${E}0m`,
  negrita: `${E}1m`,
  tenue: `${E}2m`,
  rojo: `${E}31m`,
  verde: `${E}32m`,
  amarillo: `${E}33m`,
  azul: `${E}34m`,
  cian: `${E}36m`,
  fondoRojo: `${E}41m${E}97m`,
  fondoAmarillo: `${E}43m${E}30m`,
  fondoVerde: `${E}42m${E}30m`,
};

/** Largo visible (sin códigos de color). */
function largo(s: string): number {
  return s.replace(/\x1b\[[0-9;]*m/g, '').length;
}

function derecha(s: string, n: number): string {
  return ' '.repeat(Math.max(0, n - largo(s))) + s;
}

function centro(s: string, n: number): string {
  const f = Math.max(0, n - largo(s));
  return ' '.repeat(Math.floor(f / 2)) + s + ' '.repeat(Math.ceil(f / 2));
}

function izquierda(s: string, n: number): string {
  return s + ' '.repeat(Math.max(0, n - largo(s)));
}

function recortar(s: string, n: number): string {
  if (largo(s) <= n) return s;
  // Recorta respetando los códigos de color.
  let visibles = 0;
  let out = '';
  for (let i = 0; i < s.length; i++) {
    if (s[i] === '\x1b') {
      const fin = s.indexOf('m', i);
      out += s.slice(i, fin + 1);
      i = fin;
      continue;
    }
    if (visibles >= n - 1) break;
    out += s[i];
    visibles++;
  }
  return `${out}…${C.reset}`;
}

function barra(fraccion: number, ancho: number): string {
  const llenos = Math.round(Math.max(0, Math.min(1, fraccion)) * ancho);
  return `${C.verde}${'█'.repeat(llenos)}${C.tenue}${'░'.repeat(ancho - llenos)}${C.reset}`;
}

function colorAviso(a: Aviso): string {
  switch (a.nivel) {
    case 'critico':
      return C.rojo;
    case 'aviso':
      return C.amarillo;
    case 'bien':
      return C.verde;
    default:
      return C.tenue;
  }
}

function segundos(ms: number | null): string {
  if (ms === null) return '—';
  return ms < 10_000 ? `${decimal(ms / 1000)} s` : `${Math.round(ms / 1000)} s`;
}

/** Las líneas del tablero para una instantánea. */
export function dibujar(f: Instantanea, ancho = 110): string[] {
  const t = f.tarifa;
  const L: string[] = [];
  const modo = f.modo === 'directo' ? 'MODO DIRECTO' : 'MODO VENTANAS';
  const unidad = f.modo === 'directo' ? 'envíos a la vez' : 'ventanas';
  L.push(`${C.negrita} ROBOT DE SUBIDAS${C.reset} · ${C.cian}${modo}${C.reset} · plataforma ${f.plataforma} · en marcha ${duracion(f.ahora - f.inicio)} · ${C.negrita}${f.objetivo}${C.reset} ${unidad} (${f.minimo}–${f.maximo})`);

  // Franja de estado
  switch (f.estado) {
    case 'critico':
      L.push(`${C.fondoRojo} ⛔ DETENIDO POR EL AUDITOR: ${f.motivoParada} — revisa y pulsa [c] para seguir o [q] para terminar ${C.reset}`);
      break;
    case 'alarma':
      L.push(`${C.fondoAmarillo} ⚠ ALARMA: ${f.motivoParada} — pulsa [p] para seguir ${C.reset}`);
      break;
    case 'pausado':
      L.push(`${C.fondoAmarillo} ⏸ EN PAUSA — pulsa [p] para seguir ${C.reset}`);
      break;
    case 'sin_sesiones':
      L.push(`${C.fondoAmarillo} ⏳ Esperando: ${f.motivoParada}. Inicia sesión y deja la ventana en la pantalla inicial. ${C.reset}`);
      break;
    case 'terminando':
      L.push(`${C.fondoAmarillo} Terminando con calma… ${C.reset}`);
      break;
    case 'terminado':
      L.push(`${C.fondoVerde} Terminado ${C.reset}`);
      break;
    default:
      L.push('');
  }

  // Tabla de conteo y dinero
  const cols = [
    { titulo: 'CORRIDA', n: f.conteo.corrida },
    { titulo: 'HOY', n: f.conteo.hoy },
    { titulo: `CORTE ${f.conteo.etiquetaCorte}`, n: f.conteo.corte },
    { titulo: 'TOTAL', n: f.conteo.total },
  ];
  const w = [14, 12, 12, 18, 14];
  const linea = (a: string, b: string, c: string) =>
    `${a}${w.map((x) => '─'.repeat(x)).join(b)}${c}`;
  L.push(linea('┌', '┬', '┐'));
  L.push(`│${' '.repeat(w[0]!)}│${cols.map((c, i) => `${C.negrita}${centro(c.titulo, w[i + 1]!)}${C.reset}`).join('│')}│`);
  L.push(linea('├', '┼', '┤'));
  const vals = cols.map((c) => valorar(c.n, t));
  L.push(`│${izquierda(' Subidos', w[0]!)}│${vals.map((v, i) => derecha(`${miles(v.archivos)} `, w[i + 1]!)).join('│')}│`);
  L.push(`│${izquierda(' Bloques', w[0]!)}│${vals.map((v, i) => centro(`${v.bloques} + ${v.resto}`, w[i + 1]!)).join('│')}│`);
  L.push(`│${izquierda(' Valor', w[0]!)}│${vals.map((v, i) => derecha(`${C.verde}${C.negrita}${pesos(v.valor)}${C.reset} `, w[i + 1]!)).join('│')}│`);
  L.push(linea('└', '┴', '┘'));

  // Bloque, ritmo, proyección
  const corte = vals[2]!;
  const eta = cuandoSeLlega(corte.faltan, f.ritmo, f.ahora);
  L.push(` Bloque del corte ${barra(corte.resto / t.archivosPorBloque, 24)} ${corte.resto}/${t.archivosPorBloque} · faltan ${corte.faltan} para +${pesos(t.valorPorBloque)}${eta ? ` (~${hhmm(eta)})` : ''}`);
  L.push(` Ritmo            ${decimal(f.ritmo)} archivos/min · ${pesos(Math.round(pesosPorHora(f.ritmo, t)))}/hora`);
  const fin = cuandoSeLlega(f.porSubir, f.ritmo, f.ahora);
  L.push(` Proyección       ${miles(f.porSubir)} por subir → ${pesos(Math.round((f.porSubir * t.valorPorBloque) / t.archivosPorBloque))}${fin && f.porSubir > 0 ? ` · termina ~${hhmm(fin)}` : ''}`);

  // Auditor
  const a = f.auditor;
  const cert = a.certificacion;
  const colorCrit = a.criticos > 0 ? C.rojo : C.verde;
  const cuadre = a.cuadre ? (a.cuadre.ok ? `${C.verde}✓${C.reset} (${hhmm(a.cuadre.t)})` : `${C.rojo}✗ ${a.cuadre.problemas.length} problemas${C.reset}`) : 'pendiente';
  L.push(` ${C.negrita}AUDITOR${C.reset}          ${colorCrit}${a.criticos} críticos${C.reset} · ${a.atajados} atajados antes de enviar · cuadre hoja/bitácora ${cuadre}`);
  const verificados = cert.verificados;
  const colorCert = cert.dictamen === 'dentro' ? C.verde : cert.dictamen === 'fuera' ? C.rojo : C.amarillo;
  let lineaMargen = `                  verificados en la plataforma ${verificados - cert.errores}/${verificados} bien`;
  if (verificados > 0) lineaMargen += ` · error < ${porcentaje(cert.superior)} (95 %)`;
  lineaMargen += ` · ${colorCert}${nombreDelDictamen(cert.dictamen)}${C.reset} (margen ${porcentaje(cert.margen, 0)})`;
  if (cert.dictamen !== 'dentro' && cert.dictamen !== 'fuera' && Number.isFinite(cert.faltan)) lineaMargen += ` · faltan ~${cert.faltan}`;
  L.push(lineaMargen);

  const e = f.estados;
  L.push(` Estados          ${C.verde}${miles(e.VALIDADO)} validados${C.reset} · ${miles(e.SUBIDO)} subidos sin verificar · ${e.ERROR ? C.rojo : ''}${e.ERROR} errores${C.reset} · ${e.REVISAR ? C.amarillo : ''}${e.REVISAR} por revisar${C.reset} · ${f.yaTenianId} ya tenían ID`);
  if (f.ultimos.length) L.push(` Últimos          ${f.ultimos.map((u) => `${u.nombre} → ${C.cian}${u.id}${C.reset}`).join(' · ')}`);

  // Sesiones
  let primera = true;
  for (const s of f.sesiones) {
    const etiqueta = primera ? ' Sesiones         ' : '                  ';
    primera = false;
    const hechos = s.carriles.reduce((x, c) => x + c.hechos, 0);
    const conProm = s.carriles.filter((c) => c.promedioMs !== null);
    const prom = conProm.length ? conProm.reduce((x, c) => x + c.promedioMs!, 0) / conProm.length : null;
    let estado: string;
    if (s.estado === 'lista') {
      const activos = s.carriles.filter((c) => c.activo).length;
      const subiendo = s.carriles.filter((c) => c.archivo).map((c) => c.archivo!);
      estado = activos === 0
        ? `${C.tenue}en reposo${C.reset}`
        : subiendo.length
          ? `subiendo ${subiendo.join(', ')}`
          : `${C.verde}lista${C.reset}`;
      if (f.modo === 'directo') estado = `${activos}/${s.carriles.length} envíos · ${estado}`;
    } else if (s.estado === 'vencida') {
      estado = `${C.amarillo}sesión vencida → inicia sesión en ${s.nombre}${C.reset}`;
    } else if (s.estado === 'pausada') {
      estado = `${C.amarillo}en pausa: ${s.detalle} → déjala en la pantalla inicial${C.reset}`;
    } else if (s.estado === 'esperando') {
      estado = `${C.amarillo}${s.detalle || 'esperando a que inicies sesión'}${C.reset}`;
    } else {
      estado = `${C.tenue}cerrada${C.reset}`;
    }
    L.push(`${etiqueta}${C.negrita}${s.nombre}${C.reset} ${estado} · ${hechos} hechos · ${segundos(prom)}/archivo`);
  }
  if (f.sesiones.length === 0) L.push(' Sesiones         ninguna todavía');

  const pc = f.pc;
  L.push(` PC               CPU ${Math.round(pc.cpu)} % · RAM libre ${decimal(pc.memoriaLibreMb / 1024)} GB${pc.memoriaPorUnidadMb ? ` · ~${Math.round(pc.memoriaPorUnidadMb)} MB por ventana` : ''} · regulador: ${f.regulador}`);
  if (f.avisos.length) {
    L.push(' Avisos');
    for (const av of f.avisos.slice(-5)) L.push(`   ${C.tenue}${hhmm(av.t)}${C.reset} ${colorAviso(av)}${av.texto}${C.reset}`);
  }
  L.push(` ${C.tenue}Teclas: [+] más  [−] menos  [p] pausar/seguir  [c] seguir tras un crítico  [q] terminar con calma${C.reset}`);
  return L.map((l) => recortar(l, ancho));
}

/** Pinta el tablero en la pantalla alterna de la consola. */
export class Tablero {
  private reloj: NodeJS.Timeout | null = null;
  private readonly tty = !!process.stdout.isTTY;
  private ultimaLinea = 0;

  iniciar(foto: () => Instantanea): void {
    if (this.tty) {
      process.stdout.write(`${E}?1049h${E}?25l`);
      this.reloj = setInterval(() => this.pintar(foto()), 500);
      this.pintar(foto());
    } else {
      this.reloj = setInterval(() => this.lineaSimple(foto()), 10_000);
    }
  }

  private pintar(f: Instantanea): void {
    const ancho = Math.max(60, (process.stdout.columns ?? 110) - 1);
    const lineas = dibujar(f, ancho);
    process.stdout.write(`${E}H${lineas.map((l) => `${l}${E}K`).join('\n')}${E}J`);
  }

  private lineaSimple(f: Instantanea): void {
    if (f.ahora - this.ultimaLinea < 9_000) return;
    this.ultimaLinea = f.ahora;
    const v = valorar(f.conteo.corte, f.tarifa);
    process.stdout.write(`[${hhmm(f.ahora)}] corrida ${f.conteo.corrida} · corte ${f.conteo.corte} (${pesos(v.valor)}) · ${decimal(f.ritmo)}/min · ${f.estado}\n`);
  }

  detener(): void {
    if (this.reloj) clearInterval(this.reloj);
    this.reloj = null;
    if (this.tty) process.stdout.write(`${E}?25h${E}?1049l`);
  }

  pitar(): void {
    if (this.tty) process.stdout.write('\x07');
  }
}

/** El resumen final, en la consola normal. */
export function dibujarResumen(r: Resumen, f: Instantanea, rutaInforme: string | null): string {
  const t = f.tarifa;
  const v = (n: number) => `${miles(n)} archivos = ${C.verde}${C.negrita}${pesos(valorar(n, t).valor)}${C.reset}`;
  const e = r.estados;
  const cert = r.certificacion;
  const lineas = [
    '',
    `${C.negrita}RESUMEN DE LA CORRIDA${C.reset} (${duracion(r.duracionMs)}${r.interrumpida ? ', terminada a mano' : ''})`,
    `  Subidos en esta corrida: ${v(r.subidosEnLaCorrida)}`,
    `  Hoy: ${v(f.conteo.hoy)} · Corte ${f.conteo.etiquetaCorte}: ${v(f.conteo.corte)} · Total: ${v(f.conteo.total)}`,
    `  Estados: ${e.VALIDADO} validados · ${e.SUBIDO} subidos sin verificar · ${e.ERROR} errores · ${e.REVISAR} por revisar · ${e.PENDIENTE} pendientes`,
    `  Auditor: ${r.criticos} críticos · ${r.atajados} atajados · cuadre ${r.cuadre ? (r.cuadre.ok ? 'sin diferencias' : `${r.cuadre.problemas.length} problemas`) : 'no se hizo'}`,
    `  Margen de error: ${cert.verificados ? `${cert.verificados - cert.errores}/${cert.verificados} verificados bien, error < ${porcentaje(cert.superior)} (95 %)` : 'sin verificaciones'} → ${nombreDelDictamen(cert.dictamen)} del ${porcentaje(cert.margen, 0)}`,
  ];
  if (r.noUbicadas.length) lineas.push(`  ${C.amarillo}${r.noUbicadas.length} filas no se pudieron escribir en la hoja (están en el informe).${C.reset}`);
  if (rutaInforme) lineas.push(`  Informe: ${rutaInforme}`);
  lineas.push('');
  return lineas.join('\n');
}
