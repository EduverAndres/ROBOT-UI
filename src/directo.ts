/**
 * Modo directo: el robot hace el MISMO envío que hace la página al pulsar
 * «subir», con la sesión que el operador abrió en su ventana. Sin pantallas.
 * No necesita que la plataforma tenga API: toda página que recibe archivos hace
 * un envío a su servidor; aquí se repite ese envío.
 *
 * - El archivo va por flujo desde el disco (`openAsBlob`), nunca entero en memoria.
 * - Las cookies de la sesión se mantienen al día con lo que conteste el servidor.
 * - Cada respuesta se clasifica según si el archivo pudo llegar o no (carril.ts).
 */

import { openAsBlob } from 'node:fs';
import { parse as parsearHtml, type HTMLElement } from 'node-html-parser';
import {
  EnvioInciertoError, FallaAntesDeEnviarError, FrenoError, RechazoError, SesionVencidaError, YaExisteError,
  type Autorizar, type Carril, type ResultadoConsulta, type ResultadoSubida,
} from './carril.ts';
import { leerCampo, resolverValor, type IdDirecto, type NombreConsultado, type Receta, type RecetaDirecta } from './receta.ts';
import { leerRetryAfter } from './reintentos.ts';
import type { Tarea } from './tipos.ts';

// ── Sesión: cookies + identidad del navegador ───────────────────────────────

export class SesionHttp {
  readonly nombre: string;
  readonly cookies = new Map<string, string>();
  userAgent: string;
  /** Se llama cuando el servidor cambia cookies (para devolverlas a la ventana). */
  alCambiar: ((cookies: Map<string, string>) => void) | null = null;

  constructor(nombre: string, userAgent: string, cookies: Record<string, string> = {}) {
    this.nombre = nombre;
    this.userAgent = userAgent;
    for (const [k, v] of Object.entries(cookies)) this.cookies.set(k, v);
  }

  reemplazar(cookies: Record<string, string>): void {
    this.cookies.clear();
    for (const [k, v] of Object.entries(cookies)) this.cookies.set(k, v);
  }

  cabecera(): string {
    return [...this.cookies].map(([k, v]) => `${k}=${v}`).join('; ');
  }

  /** Aplica los `Set-Cookie` de una respuesta. */
  absorber(res: Response): void {
    const nuevas = res.headers.getSetCookie();
    if (nuevas.length === 0) return;
    for (const linea of nuevas) {
      const [par, ...atributos] = linea.split(';');
      const i = par!.indexOf('=');
      if (i <= 0) continue;
      const nombre = par!.slice(0, i).trim();
      const valor = par!.slice(i + 1).trim();
      const borrar = atributos.some((a) => {
        const [k, v] = a.split('=').map((x) => x.trim().toLowerCase());
        return (k === 'max-age' && Number(v) <= 0) || (k === 'expires' && Date.parse(v ?? '') < Date.now());
      });
      if (borrar || valor === '') this.cookies.delete(nombre);
      else this.cookies.set(nombre, valor);
    }
    this.alCambiar?.(this.cookies);
  }
}

// ── Lectura de respuestas ───────────────────────────────────────────────────

const RECORTE = 2000;

function texto(el: HTMLElement | null): string | null {
  return el ? el.text.trim() : null;
}

/** Saca el ID (y el nombre registrado) de una respuesta según la receta. */
export function extraerId(fuente: IdDirecto, cuerpo: string, ubicacion: string | null): { id: string | null; nombre: string | null } {
  switch (fuente.de) {
    case 'json': {
      let datos: unknown;
      try {
        datos = JSON.parse(cuerpo);
      } catch {
        return { id: null, nombre: null };
      }
      const id = leerCampo(datos, fuente.campo);
      const nombre = fuente.campoNombre ? leerCampo(datos, fuente.campoNombre) : null;
      return {
        id: id === undefined || id === null || id === '' ? null : String(id),
        nombre: nombre === undefined || nombre === null ? null : String(nombre),
      };
    }
    case 'html': {
      const dom = parsearHtml(cuerpo);
      let id: string | null = null;
      if (fuente.selector) id = texto(dom.querySelector(fuente.selector));
      if (fuente.patron) {
        const base = id ?? dom.text;
        const m = fuente.patron.exec(base);
        id = m ? (m[1] ?? m[0]) : null;
      }
      let nombre: string | null = null;
      if (fuente.selectorNombre) nombre = texto(dom.querySelector(fuente.selectorNombre));
      if (fuente.patronNombre) {
        const m = fuente.patronNombre.exec(dom.text);
        nombre = m ? (m[1] ?? m[0]).trim() : nombre;
      }
      return { id: id ? id.trim() : null, nombre };
    }
    case 'redireccion': {
      if (!ubicacion) return { id: null, nombre: null };
      const m = fuente.patron.exec(ubicacion);
      return { id: m ? (m[1] ?? m[0]) : null, nombre: null };
    }
  }
}

export function extraerNombre(fuente: NombreConsultado, cuerpo: string): string | null {
  if (fuente.de === 'json') {
    try {
      const v = leerCampo(JSON.parse(cuerpo), fuente.campo);
      return v === undefined || v === null ? null : String(v);
    } catch {
      return null;
    }
  }
  const dom = parsearHtml(cuerpo);
  let t = fuente.selector ? texto(dom.querySelector(fuente.selector)) : dom.text;
  if (t && fuente.patron) {
    const m = fuente.patron.exec(t);
    t = m ? (m[1] ?? m[0]) : null;
  }
  return t ? t.trim() : null;
}

/** Los `<input type=hidden>` de la ficha, y la cabecera CSRF si la receta la pide. */
export function leerFicha(html: string, ficha: NonNullable<RecetaDirecta['ficha']>): { campos: Record<string, string>; cabeceras: Record<string, string> } {
  const dom = parsearHtml(html);
  const campos: Record<string, string> = {};
  const cabeceras: Record<string, string> = {};
  if (ficha.ocultos) {
    const raiz = ficha.formulario ? dom.querySelector(ficha.formulario) ?? dom : dom;
    for (const input of raiz.querySelectorAll('input')) {
      if ((input.getAttribute('type') ?? '').toLowerCase() !== 'hidden') continue;
      const nombre = input.getAttribute('name');
      if (nombre) campos[nombre] = input.getAttribute('value') ?? '';
    }
  }
  if (ficha.cabecera) {
    const el = dom.querySelector(ficha.cabecera.selector);
    const valor = el?.getAttribute(ficha.cabecera.atributo);
    if (valor) cabeceras[ficha.cabecera.nombre] = valor;
  }
  return { campos, cabeceras };
}

// ── El cliente del modo directo ─────────────────────────────────────────────

export interface OpcionesDirecto {
  fetch?: typeof fetch;
  /** Tope de espera de una respuesta (los archivos grandes tardan más). */
  tiempoMs?: number;
}

/**
 * Peticiones con la sesión del operador: consultar un ID y buscar un archivo.
 * Lo usan los dos modos (en modo ventanas, con las cookies de la ventana).
 */
export class ClienteHttp {
  protected readonly r: Receta;
  protected readonly fetch: typeof fetch;

  constructor(receta: Receta, o: OpcionesDirecto = {}) {
    this.r = receta;
    this.fetch = o.fetch ?? fetch;
  }

  protected url(camino: string): string {
    return new URL(camino, this.r.urlBase).toString();
  }

  protected cabeceras(s: SesionHttp, extra: Record<string, string> = {}): Record<string, string> {
    return {
      'User-Agent': s.userAgent,
      Referer: this.r.urlInicial,
      Origin: new URL(this.r.urlBase).origin,
      'Accept-Language': 'es-CO,es;q=0.9',
      ...(s.cookies.size > 0 ? { Cookie: s.cabecera() } : {}),
      ...extra,
    };
  }

  protected esSesionVencida(res: Response, cuerpo: string): boolean {
    const sv = this.r.directo?.sesionVencida ?? {};
    const estados = sv.estados ?? [401];
    if (estados.includes(res.status)) return true;
    const ubicacion = res.headers.get('location') ?? '';
    const urlLogin = sv.url ?? /\/(login|ingreso|iniciar-sesion|signin)/i;
    if (res.status >= 300 && res.status < 400 && urlLogin.test(ubicacion)) return true;
    return !!sv.texto && sv.texto.test(cuerpo);
  }

  /** GET con la sesión, siguiendo redirecciones a mano para notar si mandan a /login. */
  protected async obtener(s: SesionHttp, camino: string): Promise<{ res: Response; cuerpo: string }> {
    let url = this.url(camino);
    for (let saltos = 0; saltos < 5; saltos++) {
      const res = await this.fetch(url, {
        method: 'GET',
        headers: this.cabeceras(s),
        redirect: 'manual',
        signal: AbortSignal.timeout(60_000),
      });
      s.absorber(res);
      const cuerpo = await res.text();
      if (this.esSesionVencida(res, cuerpo)) throw new SesionVencidaError(`la sesión ${s.nombre} venció`);
      if (res.status >= 300 && res.status < 400 && res.headers.get('location')) {
        url = new URL(res.headers.get('location')!, url).toString();
        continue;
      }
      return { res, cuerpo };
    }
    throw new FallaAntesDeEnviarError(`demasiadas redirecciones en ${camino}`);
  }

  async consultar(s: SesionHttp, id: string): Promise<ResultadoConsulta> {
    const c = this.r.consultar;
    if (!c) return { tipo: 'no_se_pudo', motivo: 'la receta no sabe consultar' };
    try {
      const res = await this.fetch(this.url(c.get(id)), {
        method: 'GET',
        headers: this.cabeceras(s),
        redirect: 'manual',
        signal: AbortSignal.timeout(60_000),
      });
      s.absorber(res);
      const cuerpo = await res.text();
      if (this.esSesionVencida(res, cuerpo)) return { tipo: 'no_se_pudo', motivo: 'sesión vencida' };
      if (res.status === 404) return { tipo: 'no_encontrado' };
      if (!res.ok) return { tipo: 'no_se_pudo', motivo: `respuesta ${res.status}` };
      return { tipo: 'encontrado', nombre: extraerNombre(c.nombre, cuerpo) };
    } catch (e) {
      return { tipo: 'no_se_pudo', motivo: (e as Error).message };
    }
  }

  async buscar(s: SesionHttp, t: Tarea): Promise<string | null> {
    const b = this.r.buscar;
    if (!b) throw new Error('la receta no sabe buscar');
    const { cuerpo, res } = await this.obtener(s, b.get({ nombre: t.archivo.nombre, llave: t.llave }));
    if (res.status === 404) return null;
    if (!res.ok) throw new Error(`la búsqueda respondió ${res.status}`);
    return extraerId(b.id, cuerpo, res.headers.get('location')).id;
  }
}

/** El envío del modo directo. */
export class ClienteDirecto extends ClienteHttp {
  private readonly d: RecetaDirecta;
  private readonly tiempoMs: number;

  constructor(receta: Receta, o: OpcionesDirecto = {}) {
    super(receta, o);
    if (!receta.directo) throw new Error(`La receta «${receta.nombre}» no trae modo directo.`);
    this.d = receta.directo;
    this.tiempoMs = o.tiempoMs ?? 180_000;
  }

  private esFichaVencida(res: Response, cuerpo: string): boolean {
    const fv = this.d.fichaVencida;
    if (!fv) return false;
    return (fv.estados ?? []).includes(res.status) || (!!fv.texto && fv.texto.test(cuerpo));
  }

  async subir(s: SesionHttp, t: Tarea, rutaLocal: string, autorizar: Autorizar): Promise<ResultadoSubida> {
    return this.subirIntento(s, t, rutaLocal, autorizar, false);
  }

  private async subirIntento(s: SesionHttp, t: Tarea, rutaLocal: string, autorizar: Autorizar, repetido: boolean): Promise<ResultadoSubida> {
    // 1. La ficha (campos ocultos / CSRF). Si falla, no salió nada: se puede reintentar.
    let ocultos: Record<string, string> = {};
    let cabecerasFicha: Record<string, string> = {};
    if (this.d.ficha) {
      let pagina: { res: Response; cuerpo: string };
      try {
        pagina = await this.obtener(s, this.d.ficha.get);
      } catch (e) {
        if (e instanceof SesionVencidaError || e instanceof FallaAntesDeEnviarError) throw e;
        throw new FallaAntesDeEnviarError(`no se pudo abrir el formulario: ${(e as Error).message}`);
      }
      if (pagina.res.status === 429) throw new FrenoError(leerRetryAfter(pagina.res.headers.get('retry-after')) ?? 5_000);
      if (!pagina.res.ok) throw new FallaAntesDeEnviarError(`el formulario respondió ${pagina.res.status}`);
      ({ campos: ocultos, cabeceras: cabecerasFicha } = leerFicha(pagina.cuerpo, this.d.ficha));
    }

    // 2. Armar el envío y pasarlo al auditor ANTES de mandar nada.
    const esperados: Record<string, string> = {};
    for (const [campo, valor] of Object.entries(this.d.envio.campos)) esperados[campo] = resolverValor(valor, t);
    const campos = { ...esperados };
    const formulario = new FormData();
    for (const [k, v] of Object.entries(ocultos)) if (!(k in campos)) formulario.append(k, v);
    for (const [k, v] of Object.entries(campos)) formulario.append(k, v);
    const blob = await openAsBlob(rutaLocal, { type: t.archivo.mimeType || 'application/octet-stream' });
    formulario.append(this.d.envio.archivo, blob, t.archivo.nombre);
    autorizar({ campos, esperados, archivoNombre: t.archivo.nombre, rutaLocal });

    // 3. El envío. Desde aquí, una falla de red es incierta: pudo llegar.
    const inicio = performance.now();
    let res: Response;
    let cuerpo: string;
    try {
      res = await this.fetch(this.url(this.d.envio.post), {
        method: 'POST',
        headers: this.cabeceras(s, { ...cabecerasFicha, ...(this.d.envio.cabeceras ?? {}) }),
        body: formulario,
        redirect: 'manual',
        signal: AbortSignal.timeout(this.tiempoMs),
      });
      s.absorber(res);
      cuerpo = await res.text();
    } catch (e) {
      throw new EnvioInciertoError(`se cortó la conexión después de enviar (${(e as Error).message})`);
    }
    const latenciaMs = performance.now() - inicio;
    const ubicacion = res.headers.get('location');
    let crudo = `${res.status} ${ubicacion ?? ''}\n${cuerpo.slice(0, RECORTE)}`;

    // 4. Clasificar la respuesta.
    if (this.esSesionVencida(res, cuerpo)) throw new SesionVencidaError(`la sesión ${s.nombre} venció`);
    if (res.status >= 300 && res.status < 400 && ubicacion && this.d.id.de !== 'redireccion') {
      // Como un navegador: seguir la redirección y leer el ID en la página de llegada.
      // Ya se envió: si esto falla, el resultado es incierto, no un error para reintentar.
      try {
        const llegada = await this.obtener(s, new URL(ubicacion, this.url(this.d.envio.post)).toString());
        cuerpo = llegada.cuerpo;
        crudo += `\n→ ${llegada.res.status}\n${cuerpo.slice(0, RECORTE)}`;
      } catch (e) {
        if (e instanceof SesionVencidaError) throw new EnvioInciertoError('la sesión venció justo después de enviar', crudo);
        throw new EnvioInciertoError(`no se pudo leer la página de llegada (${(e as Error).message})`, crudo);
      }
      const { id, nombre } = extraerId(this.d.id, cuerpo, ubicacion);
      if (!id) throw new EnvioInciertoError('la página de llegada no muestra un ID reconocible', crudo);
      return { id, nombreRegistrado: nombre, latenciaMs, crudo };
    }
    if (this.esFichaVencida(res, cuerpo)) {
      if (repetido) throw new RechazoError('la plataforma rechazó la ficha de seguridad dos veces seguidas');
      return this.subirIntento(s, t, rutaLocal, () => undefined, true);
    }
    if (res.status === 429) throw new FrenoError(leerRetryAfter(res.headers.get('retry-after')) ?? 5_000);
    if (res.status >= 500) throw new EnvioInciertoError(`la plataforma respondió ${res.status}`, crudo);
    const textoPlano = cuerpo.length < 200_000 ? cuerpo : cuerpo.slice(0, 200_000);
    if (this.d.yaExiste?.test(textoPlano)) {
      const posible = extraerId(this.d.id, cuerpo, res.headers.get('location'));
      throw new YaExisteError('la plataforma dice que el documento ya existe', posible.id);
    }
    if (res.status >= 400) throw new RechazoError(`la plataforma rechazó el archivo (${res.status}): ${resumirError(cuerpo)}`);
    if (this.d.rechazo) {
      const m = this.d.rechazo.exec(textoPlano);
      if (m) throw new RechazoError(`la plataforma rechazó el archivo: ${(m[1] ?? m[0]).trim()}`);
    }
    const { id, nombre } = extraerId(this.d.id, cuerpo, res.headers.get('location'));
    if (!id) throw new EnvioInciertoError('la plataforma respondió sin un ID reconocible', crudo);
    return { id, nombreRegistrado: nombre, latenciaMs, crudo };
  }
}

function resumirError(cuerpo: string): string {
  try {
    const j = JSON.parse(cuerpo) as Record<string, unknown>;
    const m = j['error'] ?? j['message'] ?? j['mensaje'] ?? j['detail'];
    if (typeof m === 'string') return m;
    if (m && typeof m === 'object' && 'message' in m) return String((m as { message: unknown }).message);
  } catch {
    /* no es JSON */
  }
  return parsearHtml(cuerpo).text.replace(/\s+/g, ' ').trim().slice(0, 160);
}

/** Un carril del modo directo: un envío simultáneo dentro de una sesión. */
export class CarrilDirecto implements Carril {
  readonly nombre: string;
  readonly sesion: string;
  readonly consultar?: (id: string) => Promise<ResultadoConsulta>;
  readonly buscar?: (t: Tarea) => Promise<string | null>;
  private readonly cliente: ClienteDirecto;
  private readonly http: SesionHttp;

  constructor(nombre: string, http: SesionHttp, cliente: ClienteDirecto, receta: Receta) {
    this.nombre = nombre;
    this.sesion = http.nombre;
    this.http = http;
    this.cliente = cliente;
    if (receta.consultar) this.consultar = (id) => cliente.consultar(http, id);
    if (receta.buscar) this.buscar = (t) => cliente.buscar(http, t);
  }

  subir(t: Tarea, rutaLocal: string, autorizar: Autorizar): Promise<ResultadoSubida> {
    return this.cliente.subir(this.http, t, rutaLocal, autorizar);
  }
}
