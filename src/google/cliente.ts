/**
 * Cliente mínimo para las API REST de Google (Drive v3 y Sheets v4) con `fetch`.
 * Solo necesita una función que entregue el token vigente; así funciona igual
 * con OAuth de escritorio, con cuenta de servicio o con un doble en las pruebas.
 */

import { Readable } from 'node:stream';
import { ErrorHttp, conReintentos, leerRetryAfter } from '../reintentos.ts';

export type ObtenerToken = () => Promise<string>;
export type Fetch = typeof fetch;

export class ClienteGoogle {
  private readonly token: ObtenerToken;
  private readonly fetch: Fetch;

  constructor(token: ObtenerToken, fetchImpl: Fetch = fetch) {
    this.token = token;
    this.fetch = fetchImpl;
  }

  private async pedir(metodo: string, url: string, cuerpo?: unknown): Promise<Response> {
    const res = await this.fetch(url, {
      method: metodo,
      headers: {
        Authorization: `Bearer ${await this.token()}`,
        ...(cuerpo === undefined ? {} : { 'Content-Type': 'application/json' }),
      },
      body: cuerpo === undefined ? undefined : JSON.stringify(cuerpo),
      signal: AbortSignal.timeout(120_000),
    });
    if (!res.ok) {
      const texto = await res.text().catch(() => '');
      throw new ErrorHttp(res.status, mensajeDeGoogle(res.status, texto, url), texto, leerRetryAfter(res.headers.get('retry-after')));
    }
    return res;
  }

  async json<T>(metodo: string, url: string, cuerpo?: unknown): Promise<T> {
    return conReintentos(async () => (await (await this.pedir(metodo, url, cuerpo)).json()) as T);
  }

  /** Respuesta como flujo (para descargar sin cargar el archivo en memoria). */
  async flujo(url: string): Promise<Readable> {
    const res = await conReintentos(() => this.pedir('GET', url));
    if (!res.body) throw new Error(`Google no devolvió contenido para ${url}`);
    return Readable.fromWeb(res.body as import('node:stream/web').ReadableStream);
  }
}

function mensajeDeGoogle(estado: number, cuerpo: string, url: string): string {
  let detalle = '';
  try {
    detalle = (JSON.parse(cuerpo) as { error?: { message?: string } }).error?.message ?? '';
  } catch {
    detalle = cuerpo.slice(0, 200);
  }
  const que = url.includes('sheets.googleapis') ? 'la hoja de Google' : 'Google Drive';
  switch (estado) {
    case 401:
      return `Google rechazó la sesión (401). Vuelve a autorizar con «robot google». ${detalle}`;
    case 403:
      return `Sin permiso sobre ${que} (403): ¿la cuenta autorizada tiene acceso? ${detalle}`;
    case 404:
      return `No se encontró ${que} (404): revisa el ID o el enlace en robot.toml. ${detalle}`;
    case 429:
      return `Google pidió esperar (429, cuota). ${detalle}`;
    default:
      return `Error ${estado} de ${que}. ${detalle}`;
  }
}
