/**
 * Reintentos con espera creciente para fallas pasajeras (red, 429, 5xx).
 * Lo que no es pasajero sale de inmediato: reintentar un rechazo no lo arregla.
 */

export class ErrorHttp extends Error {
  readonly estado: number;
  readonly cuerpo: string;
  readonly reintentarEnMs: number | null;
  constructor(estado: number, mensaje: string, cuerpo = '', reintentarEnMs: number | null = null) {
    super(mensaje);
    this.name = 'ErrorHttp';
    this.estado = estado;
    this.cuerpo = cuerpo;
    this.reintentarEnMs = reintentarEnMs;
  }
}

export function esPasajero(e: unknown): boolean {
  if (e instanceof ErrorHttp) return e.estado === 408 || e.estado === 429 || e.estado >= 500;
  if (e instanceof Error) {
    const codigo = (e as { code?: string }).code ?? (e.cause as { code?: string } | undefined)?.code ?? '';
    return (
      e.name === 'TypeError' && /fetch failed/i.test(e.message) ||
      e.name === 'AbortError' || e.name === 'TimeoutError' ||
      ['ECONNRESET', 'ETIMEDOUT', 'ECONNREFUSED', 'EAI_AGAIN', 'ENOTFOUND', 'EPIPE', 'UND_ERR_SOCKET',
        'UND_ERR_CONNECT_TIMEOUT', 'UND_ERR_HEADERS_TIMEOUT', 'UND_ERR_BODY_TIMEOUT'].includes(codigo)
    );
  }
  return false;
}

/** «Retry-After» en segundos o como fecha. */
export function leerRetryAfter(valor: string | null, ahora = Date.now()): number | null {
  if (!valor) return null;
  const s = Number(valor);
  if (Number.isFinite(s)) return Math.max(0, s * 1000);
  const fecha = Date.parse(valor);
  return Number.isFinite(fecha) ? Math.max(0, fecha - ahora) : null;
}

export const esperar = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

export interface OpcionesReintento {
  intentos?: number;
  baseMs?: number;
  maxMs?: number;
  alReintentar?: (intento: number, error: unknown, esperaMs: number) => void;
}

export async function conReintentos<T>(fn: () => Promise<T>, o: OpcionesReintento = {}): Promise<T> {
  const intentos = o.intentos ?? 5;
  const base = o.baseMs ?? 500;
  const max = o.maxMs ?? 30_000;
  let ultimo: unknown;
  for (let i = 1; i <= intentos; i++) {
    try {
      return await fn();
    } catch (e) {
      ultimo = e;
      if (!esPasajero(e) || i === intentos) throw e;
      const pedido = e instanceof ErrorHttp ? e.reintentarEnMs : null;
      const espera = pedido ?? Math.min(max, base * 2 ** (i - 1)) * (0.75 + Math.random() * 0.5);
      o.alReintentar?.(i, e, espera);
      await esperar(espera);
    }
  }
  throw ultimo;
}
