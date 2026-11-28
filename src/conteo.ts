/**
 * Conteo y dinero. Funciones puras: las cantidades vienen de la bitácora.
 *
 * Tarifa: cada `archivosPorBloque` archivos subidos valen `valorPorBloque` pesos.
 * Se muestran los bloques cerrados, lo que va del bloque en curso y cuánto falta.
 *
 * Hora de Colombia: UTC−5 fijo (Colombia no usa horario de verano desde 1993),
 * así «hoy» y los cortes no dependen de la zona horaria del PC.
 */

export interface Tarifa {
  archivosPorBloque: number;
  valorPorBloque: number;
}

export interface Valor {
  archivos: number;
  bloques: number;
  /** Archivos del bloque en curso. */
  resto: number;
  /** Archivos que faltan para cerrar el bloque en curso. */
  faltan: number;
  valorCerrado: number;
  valorEnCurso: number;
  valor: number;
}

export function valorar(archivos: number, t: Tarifa): Valor {
  const n = Math.max(0, Math.floor(archivos));
  const bloques = Math.floor(n / t.archivosPorBloque);
  const resto = n % t.archivosPorBloque;
  const valorCerrado = bloques * t.valorPorBloque;
  const valorEnCurso = Math.round((resto * t.valorPorBloque) / t.archivosPorBloque);
  return {
    archivos: n,
    bloques,
    resto,
    faltan: t.archivosPorBloque - resto,
    valorCerrado,
    valorEnCurso,
    valor: valorCerrado + valorEnCurso,
  };
}

/** 10875 → «10.875». */
export function miles(n: number): string {
  const entero = Math.round(Math.abs(n)).toString();
  const conPuntos = entero.replace(/\B(?=(\d{3})+(?!\d))/g, '.');
  return n < 0 ? `-${conPuntos}` : conPuntos;
}

/** 1250000 → «$1.250.000». */
export function pesos(n: number): string {
  return n < 0 ? `-$${miles(-n)}` : `$${miles(n)}`;
}

// ── Hora de Colombia ────────────────────────────────────────────────────────

const DESFASE_MS = -5 * 60 * 60 * 1000;
const MESES = ['ene', 'feb', 'mar', 'abr', 'may', 'jun', 'jul', 'ago', 'sep', 'oct', 'nov', 'dic'];
const MESES_LARGOS = [
  'enero', 'febrero', 'marzo', 'abril', 'mayo', 'junio',
  'julio', 'agosto', 'septiembre', 'octubre', 'noviembre', 'diciembre',
];

export interface PartesFecha {
  anio: number;
  /** 1–12 */
  mes: number;
  dia: number;
  hora: number;
  minuto: number;
  segundo: number;
}

export function partesBogota(ms: number): PartesFecha {
  const d = new Date(ms + DESFASE_MS);
  return {
    anio: d.getUTCFullYear(),
    mes: d.getUTCMonth() + 1,
    dia: d.getUTCDate(),
    hora: d.getUTCHours(),
    minuto: d.getUTCMinutes(),
    segundo: d.getUTCSeconds(),
  };
}

/** Instante (ms UTC) de una fecha y hora de Bogotá. Mes 1–12; acepta desbordes (mes 13 = enero siguiente). */
export function bogotaAMs(anio: number, mes: number, dia: number, hora = 0, minuto = 0, segundo = 0): number {
  return Date.UTC(anio, mes - 1, dia, hora, minuto, segundo) - DESFASE_MS;
}

export function inicioDelDia(ms: number): number {
  const p = partesBogota(ms);
  return bogotaAMs(p.anio, p.mes, p.dia);
}

/** «22:10» en hora de Bogotá. */
export function hhmm(ms: number): string {
  const p = partesBogota(ms);
  return `${String(p.hora).padStart(2, '0')}:${String(p.minuto).padStart(2, '0')}`;
}

/** «2026-11-28 14:05:09» en hora de Bogotá. */
export function fechaHora(ms: number): string {
  const p = partesBogota(ms);
  const d = (n: number) => String(n).padStart(2, '0');
  return `${p.anio}-${d(p.mes)}-${d(p.dia)} ${d(p.hora)}:${d(p.minuto)}:${d(p.segundo)}`;
}

/** 8077000 → «02:14:37». */
export function duracion(ms: number): string {
  const s = Math.max(0, Math.floor(ms / 1000));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const seg = s % 60;
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:${String(seg).padStart(2, '0')}`;
}

/** «2026-12-01» → ms del inicio de ese día en Bogotá. Lanza si la fecha no es válida. */
export function leerFecha(texto: string): number {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(texto.trim());
  if (!m) throw new Error(`La fecha «${texto}» no tiene la forma AAAA-MM-DD.`);
  const [anio, mes, dia] = [Number(m[1]), Number(m[2]), Number(m[3])];
  const ms = bogotaAMs(anio, mes, dia);
  const p = partesBogota(ms);
  if (p.anio !== anio || p.mes !== mes || p.dia !== dia) throw new Error(`La fecha «${texto}» no existe.`);
  return ms;
}

// ── Cortes ──────────────────────────────────────────────────────────────────

export interface Corte {
  tipo: 'quincena' | 'mes' | 'desde_fecha';
  /** AAAA-MM-DD, solo con «desde_fecha». */
  desde?: string;
}

/** Rango [desde, hasta) en ms y su nombre para el tablero. */
export interface Rango {
  desde: number;
  hasta: number;
  etiqueta: string;
}

function ultimoDia(anio: number, mes: number): number {
  return partesBogota(bogotaAMs(anio, mes + 1, 1) - 1).dia;
}

export function rangoDelCorte(ahora: number, corte: Corte): Rango {
  const p = partesBogota(ahora);
  const mes = MESES[p.mes - 1]!;
  switch (corte.tipo) {
    case 'quincena': {
      if (p.dia <= 15) {
        return { desde: bogotaAMs(p.anio, p.mes, 1), hasta: bogotaAMs(p.anio, p.mes, 16), etiqueta: `1–15 ${mes}` };
      }
      return {
        desde: bogotaAMs(p.anio, p.mes, 16),
        hasta: bogotaAMs(p.anio, p.mes + 1, 1),
        etiqueta: `16–${ultimoDia(p.anio, p.mes)} ${mes}`,
      };
    }
    case 'mes':
      return {
        desde: bogotaAMs(p.anio, p.mes, 1),
        hasta: bogotaAMs(p.anio, p.mes + 1, 1),
        etiqueta: `${MESES_LARGOS[p.mes - 1]} ${p.anio}`,
      };
    case 'desde_fecha': {
      if (!corte.desde) throw new Error('El corte «desde_fecha» necesita la fecha en «desde».');
      const desde = leerFecha(corte.desde);
      const d = partesBogota(desde);
      return { desde, hasta: Number.MAX_SAFE_INTEGER, etiqueta: `desde ${d.dia} ${MESES[d.mes - 1]}` };
    }
  }
}

// ── Ritmo y proyección ──────────────────────────────────────────────────────

/** Archivos por minuto: `cantidad` subidos en `msVentana` milisegundos. */
export function ritmoPorMinuto(cantidad: number, msVentana: number): number {
  if (msVentana <= 0) return 0;
  return (cantidad * 60_000) / msVentana;
}

export function pesosPorHora(ritmoMinuto: number, t: Tarifa): number {
  return (ritmoMinuto * 60 * t.valorPorBloque) / t.archivosPorBloque;
}

/** Cuándo se llega a `faltan` archivos más al ritmo actual (null si no hay ritmo). */
export function cuandoSeLlega(faltan: number, ritmoMinuto: number, ahora: number): number | null {
  if (ritmoMinuto <= 0) return null;
  return ahora + (faltan / ritmoMinuto) * 60_000;
}

/** 6.4 → «6,4». */
export function decimal(n: number, decimales = 1): string {
  return n.toFixed(decimales).replace('.', ',');
}
