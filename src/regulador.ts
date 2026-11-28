/**
 * Cuántas ventanas (o envíos simultáneos) trabajan a la vez. Funciones puras:
 * reciben la medición del último intervalo y devuelven la decisión.
 *
 * - Modo ventanas: arranca con todas las listas (hasta el máximo). Si se suma
 *   una y el ritmo no sube, vuelve a reposo; baja si el PC se sobrecarga o
 *   saltan las fallas.
 * - Modo directo: arranca con el mínimo y sube de uno en uno mientras el ritmo
 *   crezca; ante un 429, un 5xx o lentitud, baja a la mitad (como TCP).
 * Nunca baja del mínimo ni sube del máximo ni de lo disponible.
 */

export type ModoRegulador = 'ventanas' | 'directo';

export interface LimitesRegulador {
  minimo: number;
  maximo: number;
  /** Ventanas listas (con sesión y en la pantalla inicial), o sesiones × por_sesion. */
  disponibles: number;
}

export interface OpcionesRegulador {
  modo: ModoRegulador;
  cpuMaxima: number;
  memoriaMinimaMb: number;
  alarmaDeFallas: number;
  /** Cada cuántos intervalos se vuelve a probar subir después de topar. */
  reintentarTechoCada: number;
}

export interface Medicion {
  /** Archivos por minuto en el último intervalo. */
  ritmo: number;
  /** Proporción de fallas pasajeras en el intervalo (0–1). */
  fallas: number;
  /** Respuestas 429 o 5xx en el intervalo (modo directo). */
  frenazos: number;
  /** Mediana del tiempo de respuesta de la plataforma, ms (modo directo). */
  latenciaMediana: number | null;
  /** 0–100 */
  cpu: number;
  memoriaLibreMb: number;
  /** Lo que gasta una ventana más (0 en modo directo). */
  memoriaPorUnidadMb: number;
}

export interface EstadoRegulador {
  objetivo: number;
  ultimoCambio: 'sube' | 'baja' | 'ninguno';
  ritmoAntes: number | null;
  techo: number | null;
  intervalosDesdeTecho: number;
  latenciaBase: number | null;
  /** Intervalos que se respeta un cambio hecho a mano con + o −. */
  esperaManual: number;
}

export interface Decision {
  estado: EstadoRegulador;
  cambio: number;
  motivo: string;
}

function tope(l: LimitesRegulador): number {
  return Math.max(0, Math.min(l.maximo, l.disponibles));
}

function acotar(n: number, l: LimitesRegulador): number {
  const t = tope(l);
  return Math.max(Math.min(l.minimo, t), Math.min(n, t));
}

export function iniciarRegulador(l: LimitesRegulador, modo: ModoRegulador): EstadoRegulador {
  const objetivo = modo === 'ventanas' ? tope(l) : acotar(l.minimo, l);
  return {
    objetivo,
    ultimoCambio: 'ninguno',
    ritmoAntes: null,
    techo: null,
    intervalosDesdeTecho: 0,
    latenciaBase: null,
    esperaManual: 0,
  };
}

export function decidir(
  e: EstadoRegulador,
  m: Medicion,
  l: LimitesRegulador,
  o: OpcionesRegulador,
): Decision {
  const antes = e.objetivo;
  const s: EstadoRegulador = { ...e, intervalosDesdeTecho: e.intervalosDesdeTecho + 1 };
  if (m.latenciaMediana !== null) {
    s.latenciaBase = s.latenciaBase === null ? m.latenciaMediana : Math.min(s.latenciaBase, m.latenciaMediana);
  }
  const reducir = (n: number) => (o.modo === 'directo' ? Math.floor(n / 2) : n - 1);
  const resultado = (objetivo: number, cambio: Decision['estado']['ultimoCambio'], motivo: string): Decision => {
    s.objetivo = acotar(objetivo, l);
    s.ultimoCambio = s.objetivo === antes ? 'ninguno' : cambio;
    return { estado: s, cambio: s.objetivo - antes, motivo };
  };

  // 1. Lo disponible pudo bajar (una ventana se cerró o perdió la sesión).
  if (antes > tope(l)) return resultado(tope(l), 'baja', 'hay menos disponibles');

  // 2. El PC no da más.
  if (m.cpu > o.cpuMaxima) {
    return resultado(reducir(antes), 'baja', `CPU ${Math.round(m.cpu)} % > ${o.cpuMaxima} %`);
  }
  if (m.memoriaLibreMb < o.memoriaMinimaMb) {
    return resultado(reducir(antes), 'baja', `memoria libre ${Math.round(m.memoriaLibreMb)} MB < ${o.memoriaMinimaMb} MB`);
  }

  // 3. La plataforma pide calma.
  if (m.frenazos > 0) {
    s.techo = reducir(antes);
    s.intervalosDesdeTecho = 0;
    return resultado(reducir(antes), 'baja', `la plataforma pidió calma (${m.frenazos} respuestas 429/5xx)`);
  }
  if (m.fallas > o.alarmaDeFallas) {
    return resultado(reducir(antes), 'baja', `fallas pasajeras ${Math.round(m.fallas * 100)} %`);
  }
  if (o.modo === 'directo' && m.latenciaMediana !== null && s.latenciaBase !== null && s.latenciaBase > 0 &&
      m.latenciaMediana > 2 * s.latenciaBase && antes > l.minimo) {
    s.techo = reducir(antes);
    s.intervalosDesdeTecho = 0;
    return resultado(reducir(antes), 'baja', 'la plataforma se puso lenta');
  }

  // 4. Un cambio hecho a mano se respeta un rato.
  if (s.esperaManual > 0) {
    s.esperaManual -= 1;
    s.ritmoAntes = m.ritmo;
    return resultado(antes, 'ninguno', 'ajuste a mano');
  }

  // 5. La última subida no sirvió: se vuelve atrás y se anota el techo.
  if (e.ultimoCambio === 'sube' && e.ritmoAntes !== null && m.ritmo <= e.ritmoAntes * 1.05) {
    s.techo = antes - 1;
    s.intervalosDesdeTecho = 0;
    s.ritmoAntes = e.ritmoAntes;
    return resultado(antes - 1, 'baja', `con ${antes} no subió el ritmo`);
  }

  // 6. ¿Hay espacio para probar una más?
  const enTecho = s.techo !== null && antes >= s.techo && s.intervalosDesdeTecho < o.reintentarTechoCada;
  const cabeEnMemoria = m.memoriaLibreMb - m.memoriaPorUnidadMb >= o.memoriaMinimaMb;
  if (antes < tope(l) && !enTecho && cabeEnMemoria) {
    s.ritmoAntes = m.ritmo;
    if (s.techo !== null && s.intervalosDesdeTecho >= o.reintentarTechoCada) s.techo = null;
    return resultado(antes + 1, 'sube', 'hay espacio: se prueba una más');
  }

  s.ritmoAntes = m.ritmo;
  const motivo = antes >= tope(l) ? 'en el tope' : enTecho ? 'en el mejor punto medido' : 'sin memoria para otra';
  return resultado(antes, 'ninguno', motivo);
}

/** + o − desde el teclado: respeta mínimo, máximo y disponibles. */
export function ajustarAMano(e: EstadoRegulador, delta: number, l: LimitesRegulador): EstadoRegulador {
  return { ...e, objetivo: acotar(e.objetivo + delta, l), ultimoCambio: 'ninguno', esperaManual: 2, techo: null };
}
