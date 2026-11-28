/**
 * Margen de error medido, no prometido.
 *
 * Con lo que el auditor verificó en la plataforma (n verificaciones, e errores),
 * el intervalo de Wilson al 95 % dice hasta cuánto puede estar mal lo subido.
 * El dictamen compara ese tope con el margen fijado por el operador.
 */

/** z de una cola al 95 % bilateral. */
export const Z95 = 1.959963984540054;

export function wilson(errores: number, n: number, z = Z95): { inferior: number; superior: number } {
  if (n <= 0) return { inferior: 0, superior: 1 };
  const p = errores / n;
  const z2 = z * z;
  const centro = p + z2 / (2 * n);
  const radio = z * Math.sqrt((p * (1 - p)) / n + z2 / (4 * n * n));
  const denominador = 1 + z2 / n;
  return {
    inferior: Math.max(0, (centro - radio) / denominador),
    superior: Math.min(1, (centro + radio) / denominador),
  };
}

export type Dictamen = 'dentro' | 'fuera' | 'sin_certeza' | 'sin_muestra';

export interface Certificacion {
  dictamen: Dictamen;
  errores: number;
  verificados: number;
  /** Hasta cuánto puede estar mal (95 % de confianza). */
  superior: number;
  inferior: number;
  margen: number;
  /** Verificaciones sin error que faltan para certificar (0 si ya está dentro). */
  faltan: number;
}

export function dictaminar(errores: number, verificados: number, margen: number): Certificacion {
  if (verificados === 0) {
    return {
      dictamen: 'sin_muestra',
      errores,
      verificados,
      superior: 1,
      inferior: 0,
      margen,
      faltan: muestraNecesaria(margen, errores),
    };
  }
  const { inferior, superior } = wilson(errores, verificados);
  let dictamen: Dictamen = 'sin_certeza';
  if (superior < margen) dictamen = 'dentro';
  else if (inferior > margen) dictamen = 'fuera';
  const necesaria = dictamen === 'fuera' ? 0 : muestraNecesaria(margen, errores);
  return {
    dictamen,
    errores,
    verificados,
    superior,
    inferior,
    margen,
    faltan: dictamen === 'dentro' ? 0 : Math.max(0, necesaria - verificados),
  };
}

/**
 * Cuántas verificaciones hacen falta, con `errores` errores, para certificar
 * que el error está por debajo de `margen`. Con 0 errores y 2 % son 189.
 */
export function muestraNecesaria(margen: number, errores = 0): number {
  if (margen <= 0 || margen >= 1) return Infinity;
  let bajo = Math.max(1, errores);
  let alto = bajo;
  while (wilson(errores, alto).superior >= margen) {
    alto *= 2;
    if (alto > 10_000_000) return Infinity;
  }
  while (bajo < alto) {
    const medio = Math.floor((bajo + alto) / 2);
    if (wilson(errores, medio).superior < margen) alto = medio;
    else bajo = medio + 1;
  }
  return alto;
}

/** 0.2153 → «21,5 %». */
export function porcentaje(fraccion: number, decimales = 1): string {
  return `${(fraccion * 100).toFixed(decimales).replace('.', ',')} %`;
}

export function nombreDelDictamen(d: Dictamen): string {
  switch (d) {
    case 'dentro':
      return 'DENTRO del margen';
    case 'fuera':
      return 'FUERA del margen';
    case 'sin_certeza':
      return 'sin certeza todavía';
    case 'sin_muestra':
      return 'sin verificaciones todavía';
  }
}
