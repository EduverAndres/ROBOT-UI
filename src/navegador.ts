/**
 * Las ventanas de Edge que abre el robot y donde el operador inicia sesión.
 *
 * - Un solo Edge para todas las ventanas; cada ventana es un contexto aislado
 *   (su propia sesión, no se pisan). La sesión se guarda para el día siguiente.
 * - Edge austero: sin extensiones ni sincronización, y las ventanas tapadas o
 *   minimizadas NO se frenan.
 * - En mosaico, tituladas [V1], [V2]…
 * - Un vigilante mira cada ventana que no está trabajando: cuando el operador
 *   la deja en la pantalla inicial, queda lista y se suma sola.
 *
 * Sirve a los dos modos: en modo ventanas cada ventana es un carril que hace
 * los clics; en modo directo las ventanas solo dan la sesión (cookies).
 */

import { existsSync, mkdirSync } from 'node:fs';
import { freemem } from 'node:os';
import { join } from 'node:path';
import { chromium, type Browser, type BrowserContext, type Page, type Response as RespuestaPw } from 'playwright-core';
import {
  CaptchaError, EnvioInciertoError, FallaAntesDeEnviarError, FrenoError, PantallaDesconocidaError, RechazoError,
  SesionVencidaError, YaExisteError, type Autorizar, type Carril, type ResultadoConsulta, type ResultadoSubida,
} from './carril.ts';
import { CarrilDirecto, ClienteDirecto, ClienteHttp, SesionHttp } from './directo.ts';
import { leerCampo, resolverValor, type Receta } from './receta.ts';
import { leerRetryAfter } from './reintentos.ts';
import { fechaHora } from './conteo.ts';
import type { EstadoSesion, GrupoDeSesiones, InfoSesion } from './sesiones.ts';
import type { Tarea } from './tipos.ts';

export const ARGUMENTOS_AUSTEROS = [
  '--disable-extensions',
  '--disable-background-networking',
  '--disable-sync',
  '--no-first-run',
  '--no-default-browser-check',
  '--disable-features=Translate,MediaRouter,OptimizationHints,BackForwardCache,EdgeCollections,msEdgeShopping',
  '--disable-background-timer-throttling',
  '--disable-renderer-backgrounding',
  '--disable-backgrounding-occluded-windows',
  '--disable-component-update',
];

/** Fuentes, video y analítica: nunca hacen falta para subir un archivo. */
const BLOQUEO_SIEMPRE = [
  '*.woff', '*.woff2', '*.ttf', '*.otf', '*.eot', '*.mp4', '*.webm', '*.mp3', '*.ogg',
  '*google-analytics.com*', '*googletagmanager.com*', '*doubleclick.net*', '*facebook.net*',
  '*hotjar.com*', '*clarity.ms*', '*hubspot.com*', '*newrelic.com*', '*nr-data.net*',
];
/** Imágenes: solo mientras el robot trabaja (no durante el inicio de sesión: puede haber captcha). */
const BLOQUEO_IMAGENES = ['*.png', '*.jpg', '*.jpeg', '*.gif', '*.webp', '*.svg', '*.ico', '*.bmp'];

export async function abrirEdge(visible: boolean): Promise<Browser> {
  try {
    return await chromium.launch({ channel: 'msedge', headless: !visible, args: ARGUMENTOS_AUSTEROS });
  } catch (e) {
    try {
      return await chromium.launch({ channel: 'chrome', headless: !visible, args: ARGUMENTOS_AUSTEROS });
    } catch {
      throw new Error(`No se pudo abrir Microsoft Edge (${(e as Error).message.split('\n')[0]}). ¿Está instalado?`);
    }
  }
}

// ── Pantallas ───────────────────────────────────────────────────────────────

async function visible(page: Page, selector: string): Promise<boolean> {
  try {
    return await page.locator(selector).first().isVisible();
  } catch {
    return false;
  }
}

/**
 * ¿En qué pantalla está la ventana? Se prueban todas las huellas de la receta.
 * Si coinciden varias, mandan las de «evento» (sesión vencida, captcha, aviso,
 * error, confirmación) sobre la inicial. Ninguna = 'desconocida'.
 */
export async function reconocerPantalla(page: Page, receta: Receta): Promise<string> {
  const url = page.url();
  const avisos = new Set((receta.avisos ?? []).map((a) => a.pantalla));
  const candidatas = await Promise.all(Object.entries(receta.pantallas).map(async ([nombre, h]) => {
    if (!h.url && !(h.ve && h.ve.length)) return null;
    if (h.url && !h.url.test(url)) return null;
    for (const s of h.ve ?? []) if (!(await visible(page, s))) return null;
    for (const s of h.noVe ?? []) if (await visible(page, s)) return null;
    return nombre;
  }));
  const nombres = candidatas.filter((x): x is string => x !== null);
  if (nombres.length === 0) return 'desconocida';
  if (nombres.length === 1) return nombres[0]!;
  const rango = (n: string) =>
    n === 'sesionVencida' ? 0 : n === 'captcha' ? 1 : n === 'mantenimiento' ? 2 : avisos.has(n) ? 3
      : n === 'errorValidacion' ? 4 : n === 'yaExiste' ? 5 : n === 'confirmacion' ? 6 : n === 'inicial' ? 99 : 50;
  nombres.sort((a, b) => rango(a) - rango(b));
  return rango(nombres[0]!) === rango(nombres[1]!) ? 'ambigua' : nombres[0]!;
}

async function esperarPantalla(page: Page, receta: Receta, buscadas: Set<string>, tiempoMs: number): Promise<string> {
  const fin = Date.now() + tiempoMs;
  let ultima = 'desconocida';
  while (Date.now() < fin) {
    try {
      await page.waitForLoadState('domcontentloaded', { timeout: 5_000 });
    } catch {
      /* sigue intentando */
    }
    ultima = await reconocerPantalla(page, receta);
    if (buscadas.has(ultima)) return ultima;
    await page.waitForTimeout(150);
  }
  return ultima;
}

// ── Una ventana ─────────────────────────────────────────────────────────────

export class Ventana {
  readonly nombre: string;
  readonly contexto: BrowserContext;
  readonly page: Page;
  estado: EstadoSesion = 'esperando';
  detalle = 'inicia sesión y déjala en la pantalla inicial';
  userAgent = '';
  /** Vio la pantalla de ingreso desde que venció (para no darla por lista con la sesión vieja). */
  vioIngreso = false;
  huellaVencida: string | null = null;
  ocupada = false;
  ultimaNavegacion = 0;
  carriles: Carril[] = [];
  http: SesionHttp | null = null;

  constructor(nombre: string, contexto: BrowserContext, page: Page) {
    this.nombre = nombre;
    this.contexto = contexto;
    this.page = page;
  }

  async cookies(urlBase: string): Promise<Record<string, string>> {
    const lista = await this.contexto.cookies(urlBase);
    return Object.fromEntries(lista.map((c) => [c.name, c.value]));
  }

  async bloquear(imagenes: boolean, extra: string[] = []): Promise<void> {
    try {
      const cdp = await this.contexto.newCDPSession(this.page);
      await cdp.send('Network.enable');
      await cdp.send('Network.setBlockedURLs', { urls: [...BLOQUEO_SIEMPRE, ...(imagenes ? BLOQUEO_IMAGENES : []), ...extra] });
    } catch {
      /* si no se puede bloquear, solo carga más lento */
    }
  }
}

function huella(cookies: Record<string, string>): string {
  return Object.entries(cookies).sort().map(([k, v]) => `${k}=${v}`).join(';');
}

// ── El carril del modo ventanas ─────────────────────────────────────────────

const limpio = (v: string) => v.replace(/\s+/g, ' ').trim();

export class CarrilVentana implements Carril {
  readonly nombre: string;
  readonly sesion: string;
  readonly consultar?: (id: string) => Promise<ResultadoConsulta>;
  readonly buscar?: (t: Tarea) => Promise<string | null>;
  private readonly v: Ventana;
  private readonly r: Receta;
  private readonly evidencias: string;

  constructor(v: Ventana, receta: Receta, evidencias: string) {
    this.v = v;
    this.r = receta;
    this.nombre = v.nombre;
    this.sesion = v.nombre;
    this.evidencias = evidencias;
    const http = new ClienteHttp(receta);
    const sesion = async () => new SesionHttp(v.nombre, v.userAgent, await v.cookies(receta.urlBase));
    if (receta.consultar) this.consultar = async (id) => http.consultar(await sesion(), id);
    if (receta.buscar) this.buscar = async (t) => http.buscar(await sesion(), t);
  }

  private async captura(motivo: string): Promise<string | null> {
    try {
      const dir = join(this.evidencias, fechaHora(Date.now()).slice(0, 10));
      mkdirSync(dir, { recursive: true });
      const ruta = join(dir, `${this.nombre}-${Date.now()}-${motivo.replace(/[^\w]+/g, '_').slice(0, 40)}.png`);
      await this.v.page.screenshot({ path: ruta });
      return ruta;
    } catch {
      return null;
    }
  }

  /** Lleva la ventana a la pantalla inicial: cierra avisos conocidos o navega a la dirección inicial. */
  private async asegurarInicial(): Promise<void> {
    const page = this.v.page;
    for (let i = 0; i < 4; i++) {
      const p = await reconocerPantalla(page, this.r);
      if (p === 'inicial') return;
      if (p === 'sesionVencida') throw new SesionVencidaError();
      if (p === 'captcha') throw new CaptchaError('no');
      const aviso = (this.r.avisos ?? []).find((a) => a.pantalla === p);
      if (aviso) {
        await page.locator(aviso.cerrar).first().click({ timeout: 10_000 }).catch(() => undefined);
        continue;
      }
      try {
        await page.goto(this.r.urlInicial, { waitUntil: 'domcontentloaded', timeout: 60_000 });
      } catch (e) {
        throw new FallaAntesDeEnviarError(`no cargó la pantalla inicial: ${(e as Error).message.split('\n')[0]}`);
      }
    }
    const p = await reconocerPantalla(page, this.r);
    if (p === 'inicial') return;
    throw new PantallaDesconocidaError(`la ventana está en una pantalla que no conozco (${p})`, 'no', await this.captura('pantalla desconocida'));
  }

  private async exigirPantalla(esperada: string): Promise<void> {
    const p = await reconocerPantalla(this.v.page, this.r);
    if (p === esperada) return;
    if (p === 'sesionVencida') throw new SesionVencidaError();
    if (p === 'captcha') throw new CaptchaError('no');
    const aviso = (this.r.avisos ?? []).find((a) => a.pantalla === p);
    if (aviso) {
      await this.v.page.locator(aviso.cerrar).first().click({ timeout: 10_000 }).catch(() => undefined);
      if ((await reconocerPantalla(this.v.page, this.r)) === esperada) return;
    }
    throw new PantallaDesconocidaError(`se esperaba la pantalla «${esperada}» y se ve «${p}»`, 'no', await this.captura(`no es ${esperada}`));
  }

  async subir(t: Tarea, rutaLocal: string, autorizar: Autorizar): Promise<ResultadoSubida> {
    const page = this.v.page;
    this.v.ocupada = true;
    try {
      await this.asegurarInicial();
      const esperados: Record<string, string> = {};
      const selectoresLlenos: string[] = [];
      let selectorArchivo = '';
      for (const paso of this.r.pasos) {
        if ('enviar' in paso) {
          await this.exigirPantalla(paso.en);
          return await this.enviar(paso.enviar, t, rutaLocal, esperados, selectoresLlenos, selectorArchivo, autorizar);
        }
        await this.exigirPantalla(paso.en);
        try {
          if ('llenar' in paso) {
            for (const [sel, valor] of Object.entries(paso.llenar)) {
              const v = resolverValor(valor, t);
              await page.locator(sel).first().fill(v, { timeout: 15_000 });
              esperados[sel] = v;
              selectoresLlenos.push(sel);
            }
          } else if ('elegir' in paso) {
            for (const [sel, valor] of Object.entries(paso.elegir)) {
              const v = resolverValor(valor, t);
              await page.locator(sel).first().selectOption(v, { timeout: 15_000 });
              esperados[sel] = v;
              selectoresLlenos.push(sel);
            }
          } else if ('archivo' in paso) {
            await page.locator(paso.archivo).first().setInputFiles(rutaLocal, { timeout: 15_000 });
            selectorArchivo = paso.archivo;
          } else if ('clic' in paso) {
            await page.locator(paso.clic).first().click({ timeout: 15_000 });
            await page.waitForLoadState('domcontentloaded', { timeout: 30_000 }).catch(() => undefined);
          }
        } catch (e) {
          if (e instanceof Error && e.name === 'TimeoutError') {
            throw new PantallaDesconocidaError(`no se encontró un elemento del paso en «${paso.en}»: ${e.message.split('\n')[0]}`, 'no', await this.captura('paso'));
          }
          throw new FallaAntesDeEnviarError((e as Error).message.split('\n')[0]!);
        }
      }
      throw new Error('la receta no tiene un paso «enviar»');
    } finally {
      this.v.ocupada = false;
    }
  }

  private async leerFormulario(selectores: string[], selectorArchivo: string): Promise<{ campos: Record<string, string>; archivo: string }> {
    const page = this.v.page;
    const campos: Record<string, string> = {};
    for (const s of selectores) campos[s] = await page.locator(s).first().inputValue({ timeout: 5_000 }).catch(() => '');
    const archivo = selectorArchivo
      ? await page.locator(selectorArchivo).first()
        .evaluate((el) => (el as HTMLInputElement).files?.[0]?.name ?? '', undefined, { timeout: 5_000 })
        .catch(() => '')
      : '';
    return { campos, archivo };
  }

  private async enviar(
    selector: string,
    t: Tarea,
    rutaLocal: string,
    esperados: Record<string, string>,
    selectores: string[],
    selectorArchivo: string,
    autorizar: Autorizar,
  ): Promise<ResultadoSubida> {
    const page = this.v.page;
    // El auditor lee de vuelta lo que quedó en la página. Si algo no cuadra, se corrige UNA vez.
    let leido = await this.leerFormulario(selectores, selectorArchivo);
    const distintos = selectores.filter((s) => limpio(leido.campos[s] ?? '') !== limpio(esperados[s] ?? ''));
    if (distintos.length > 0) {
      for (const s of distintos) await page.locator(s).first().fill(esperados[s]!).catch(() => undefined);
      leido = await this.leerFormulario(selectores, selectorArchivo);
    }
    autorizar({ campos: leido.campos, esperados, archivoNombre: leido.archivo || t.archivo.nombre, rutaLocal });

    const idCfg = this.r.id;
    const inicio = performance.now();
    const esperaRespuesta = idCfg.de === 'respuesta'
      ? page.waitForResponse((r) => idCfg.url.test(r.url()) && r.request().method() !== 'GET', { timeout: 180_000 })
      : null;
    esperaRespuesta?.catch(() => undefined);
    try {
      await page.locator(selector).first().click({ timeout: 15_000 });
    } catch (e) {
      throw new FallaAntesDeEnviarError(`no se pudo pulsar enviar: ${(e as Error).message.split('\n')[0]}`);
    }

    if (esperaRespuesta) {
      let res: RespuestaPw;
      try {
        res = await esperaRespuesta;
      } catch {
        throw new EnvioInciertoError('la plataforma no respondió al envío');
      }
      return this.leerRespuesta(res, idCfg as Extract<Receta['id'], { de: 'respuesta' }>, inicio);
    }

    // El ID se lee en la página que aparece después del envío.
    const p = await esperarPantalla(page, this.r, new Set(['confirmacion', 'errorValidacion', 'yaExiste', 'sesionVencida', 'captcha']), 180_000);
    const latenciaMs = performance.now() - inicio;
    const texto = await page.locator('body').innerText().catch(() => '');
    if (this.r.directo?.yaExiste?.test(texto)) {
      const id = idCfg.de === 'pagina' ? await page.locator(idCfg.selector).first().innerText().catch(() => null) : null;
      throw new YaExisteError('la plataforma dice que el documento ya existe', id?.trim() || null);
    }
    if (p === 'confirmacion' && idCfg.de === 'pagina') {
      let id = (await page.locator(idCfg.selector).first().innerText({ timeout: 10_000 }).catch(() => '')).trim();
      if (idCfg.patron) {
        const m = idCfg.patron.exec(id);
        id = m ? (m[1] ?? m[0]) : '';
      }
      const nombre = idCfg.selectorNombre
        ? (await page.locator(idCfg.selectorNombre).first().innerText().catch(() => '')).trim() || null
        : null;
      if (!id) throw new EnvioInciertoError('la confirmación no muestra un ID', texto.slice(0, 2000));
      return { id, nombreRegistrado: nombre, latenciaMs, crudo: texto.slice(0, 2000) };
    }
    if (p === 'errorValidacion') {
      const msg = this.r.mensajeError ? await page.locator(this.r.mensajeError).first().innerText().catch(() => '') : '';
      throw new RechazoError(`la plataforma rechazó el archivo: ${limpio(msg) || 'error de validación'}`);
    }
    if (p === 'sesionVencida') throw new SesionVencidaError('la sesión venció al enviar');
    if (p === 'captcha') throw new CaptchaError('quizas');
    throw new EnvioInciertoError(`después de enviar, la ventana quedó en «${p}»`, texto.slice(0, 2000));
  }

  private async leerRespuesta(res: RespuestaPw, idCfg: Extract<Receta['id'], { de: 'respuesta' }>, inicio: number): Promise<ResultadoSubida> {
    const estado = res.status();
    const cuerpo = await res.text().catch(() => '');
    const latenciaMs = performance.now() - inicio;
    const crudo = `${estado}\n${cuerpo.slice(0, 2000)}`;
    let datos: unknown = null;
    try {
      datos = JSON.parse(cuerpo);
    } catch {
      /* no es JSON */
    }
    const sv = this.r.directo?.sesionVencida?.estados ?? [401];
    if (sv.includes(estado)) throw new SesionVencidaError('la sesión venció al enviar');
    if (estado === 429) throw new FrenoError(leerRetryAfter(res.headers()['retry-after'] ?? null) ?? 5_000);
    if (estado >= 500) throw new EnvioInciertoError(`la plataforma respondió ${estado}`, crudo);
    if (this.r.directo?.yaExiste?.test(cuerpo)) {
      const id = leerCampo(datos, idCfg.campo);
      throw new YaExisteError('la plataforma dice que el documento ya existe', id ? String(id) : null);
    }
    if (estado >= 400) {
      const msg = datos && typeof datos === 'object'
        ? String((datos as Record<string, unknown>)['error'] ?? (datos as Record<string, unknown>)['message'] ?? '')
        : '';
      throw new RechazoError(`la plataforma rechazó el archivo (${estado})${msg ? `: ${msg}` : ''}`);
    }
    const id = leerCampo(datos, idCfg.campo);
    if (id === undefined || id === null || id === '') throw new EnvioInciertoError('la respuesta no trae el ID', crudo);
    const nombre = idCfg.campoNombre ? leerCampo(datos, idCfg.campoNombre) : null;
    return { id: String(id), nombreRegistrado: nombre ? String(nombre) : null, latenciaMs, crudo };
  }
}

// ── El grupo de ventanas ────────────────────────────────────────────────────

export interface OpcionesVentanas {
  datos: string;
  visibles: boolean;
  porSesion: number;
  evidencias: string;
}

export class GrupoDeVentanas implements GrupoDeSesiones {
  readonly modo: 'directo' | 'ventanas';
  private readonly r: Receta;
  private readonly o: OpcionesVentanas;
  private readonly navegador: Browser;
  private readonly ventanas: Ventana[] = [];
  private readonly cliente: ClienteDirecto | null;
  private readonly memorias: number[] = [];
  private vigilante: NodeJS.Timeout | null = null;
  private vigilando = false;

  private constructor(navegador: Browser, receta: Receta, modo: 'directo' | 'ventanas', o: OpcionesVentanas) {
    this.navegador = navegador;
    this.r = receta;
    this.modo = modo;
    this.o = o;
    this.cliente = modo === 'directo' ? new ClienteDirecto(receta) : null;
  }

  static async abrir(receta: Receta, modo: 'directo' | 'ventanas', cantidad: number, o: OpcionesVentanas): Promise<GrupoDeVentanas> {
    mkdirSync(join(o.datos, 'sesiones'), { recursive: true });
    const g = new GrupoDeVentanas(await abrirEdge(o.visibles), receta, modo, o);
    await Promise.all(Array.from({ length: cantidad }, () => g.abrirVentana()));
    await g.acomodar();
    g.vigilante = setInterval(() => void g.vigilar(), 2_000);
    void g.vigilar();
    return g;
  }

  private rutaSesion(nombre: string): string {
    return join(this.o.datos, 'sesiones', `${nombre}.json`);
  }

  private async abrirVentana(): Promise<Ventana> {
    const nombre = `V${this.ventanas.length + 1}`;
    const placeholder = this.ventanas.length;
    this.ventanas.push(null as unknown as Ventana);
    const libreAntes = freemem();
    const ruta = this.rutaSesion(nombre);
    const contexto = await this.navegador.newContext({
      viewport: this.o.visibles ? null : { width: 1280, height: 900 },
      storageState: existsSync(ruta) ? ruta : undefined,
      locale: 'es-CO',
    });
    await contexto.addInitScript((n: string) => {
      const marca = `[${n}] `;
      const poner = () => {
        if (!document.title.startsWith(marca)) document.title = marca + document.title;
      };
      new MutationObserver(poner).observe(document, { subtree: true, childList: true, characterData: true });
      document.addEventListener('DOMContentLoaded', poner);
    }, nombre);
    const page = await contexto.newPage();
    const v = new Ventana(nombre, contexto, page);
    this.ventanas[placeholder] = v;
    v.userAgent = await page.evaluate(() => navigator.userAgent).catch(() => 'Mozilla/5.0');
    await v.bloquear(false, this.r.noBloquear ? [] : this.r.bloquear ?? []);
    await page.goto(this.r.urlInicial, { waitUntil: 'domcontentloaded', timeout: 60_000 }).catch(() => undefined);
    const gasto = (libreAntes - freemem()) / 1048576;
    if (gasto > 30 && gasto < 800) this.memorias.push(gasto);
    if (this.modo === 'ventanas') {
      v.carriles = [new CarrilVentana(v, this.r, this.o.evidencias)];
    } else {
      v.http = new SesionHttp(nombre, v.userAgent, {});
      v.carriles = Array.from({ length: this.o.porSesion }, (_, k) => new CarrilDirecto(`${nombre}·${k + 1}`, v.http!, this.cliente!, this.r));
    }
    return v;
  }

  /** Mosaico en la pantalla. */
  private async acomodar(): Promise<void> {
    if (!this.o.visibles || this.ventanas.length === 0) return;
    const primera = this.ventanas[0]!;
    const pantalla = await primera.page
      .evaluate(() => ({ w: screen.availWidth, h: screen.availHeight, x: (screen as unknown as { availLeft?: number }).availLeft ?? 0, y: (screen as unknown as { availTop?: number }).availTop ?? 0 }))
      .catch(() => ({ w: 1920, h: 1040, x: 0, y: 0 }));
    const n = this.ventanas.length;
    const columnas = Math.ceil(Math.sqrt(n));
    const filas = Math.ceil(n / columnas);
    const ancho = Math.floor(pantalla.w / columnas);
    const alto = Math.floor(pantalla.h / filas);
    await Promise.all(this.ventanas.map(async (v, i) => {
      try {
        const cdp = await v.contexto.newCDPSession(v.page);
        const { windowId } = (await cdp.send('Browser.getWindowForTarget')) as { windowId: number };
        await cdp.send('Browser.setWindowBounds', { windowId, bounds: { windowState: 'normal' } });
        await cdp.send('Browser.setWindowBounds', {
          windowId,
          bounds: { left: pantalla.x + (i % columnas) * ancho, top: pantalla.y + Math.floor(i / columnas) * alto, width: ancho, height: alto },
        });
        await cdp.detach();
      } catch {
        /* acomodar es una ayuda, no un requisito */
      }
    }));
  }

  /** Mira las ventanas que no están trabajando y las da por listas cuando están en la pantalla inicial. */
  private async vigilar(): Promise<void> {
    if (this.vigilando) return;
    this.vigilando = true;
    try {
      for (const v of this.ventanas) {
        if (!v || v.ocupada || v.estado === 'cerrada' || v.estado === 'lista') continue;
        if (v.page.isClosed()) {
          v.estado = 'cerrada';
          v.detalle = 'la ventana se cerró';
          continue;
        }
        const p = await reconocerPantalla(v.page, this.r).catch(() => 'desconocida');
        if (p === 'sesionVencida') {
          v.vioIngreso = true;
          v.detalle = v.estado === 'vencida' ? 'sesión vencida: inicia sesión de nuevo' : 'inicia sesión y déjala en la pantalla inicial';
          continue;
        }
        if (p === 'inicial') {
          const cookies = await v.cookies(this.r.urlBase);
          const sesionNueva = v.huellaVencida === null || v.vioIngreso || huella(cookies) !== v.huellaVencida;
          if (!sesionNueva) continue;
          v.http?.reemplazar(cookies);
          v.estado = 'lista';
          v.detalle = '';
          v.vioIngreso = false;
          v.huellaVencida = null;
          if (this.modo === 'ventanas') await v.bloquear(!this.r.noBloquear, this.r.noBloquear ? [] : this.r.bloquear ?? []);
          await v.contexto.storageState({ path: this.rutaSesion(v.nombre) }).catch(() => undefined);
          continue;
        }
        // En otra pantalla (p. ej. el inicio de la plataforma después de entrar): se lleva a la inicial.
        if (Date.now() - v.ultimaNavegacion > 10_000 && p !== 'captcha') {
          v.ultimaNavegacion = Date.now();
          await v.page.goto(this.r.urlInicial, { waitUntil: 'domcontentloaded', timeout: 30_000 }).catch(() => undefined);
        }
      }
    } finally {
      this.vigilando = false;
    }
  }

  sesiones(): InfoSesion[] {
    return this.ventanas.filter(Boolean).map((v) => ({ nombre: v.nombre, estado: v.estado, detalle: v.detalle }));
  }

  carriles(sesion: string): Carril[] {
    return this.ventanas.find((v) => v?.nombre === sesion)?.carriles ?? [];
  }

  avisarVencida(sesion: string): void {
    const v = this.ventanas.find((x) => x?.nombre === sesion);
    if (!v || v.estado !== 'lista') return;
    v.estado = 'vencida';
    v.detalle = 'sesión vencida: inicia sesión de nuevo';
    v.vioIngreso = false;
    void v.cookies(this.r.urlBase).then((c) => {
      v.huellaVencida = huella(c);
    });
    if (!v.ocupada) void v.page.goto(this.r.urlInicial, { waitUntil: 'domcontentloaded' }).catch(() => undefined);
  }

  pausar(sesion: string, motivo: string): void {
    const v = this.ventanas.find((x) => x?.nombre === sesion);
    if (!v) return;
    v.estado = 'pausada';
    v.detalle = motivo;
    v.huellaVencida = null;
  }

  async abrirOtra(): Promise<void> {
    await this.abrirVentana();
    await this.acomodar();
  }

  memoriaPorUnidadMb(): number {
    if (this.modo === 'directo') return 0;
    if (this.memorias.length === 0) return 150;
    return this.memorias.reduce((a, b) => a + b, 0) / this.memorias.length;
  }

  /** Pantalla en que está cada ventana (para mostrarla mientras el operador inicia sesión). */
  async describir(): Promise<string[]> {
    return Promise.all(this.ventanas.filter(Boolean).map(async (v) => {
      if (v.estado === 'lista') return `${v.nombre} lista ✓`;
      const p = await reconocerPantalla(v.page, this.r).catch(() => '¿?');
      if (p === 'sesionVencida') return `${v.nombre} falta iniciar sesión`;
      return `${v.nombre} en otra pantalla (${p})`;
    }));
  }

  async cerrar(): Promise<void> {
    if (this.vigilante) clearInterval(this.vigilante);
    for (const v of this.ventanas) {
      if (!v || v.page.isClosed()) continue;
      await v.contexto.storageState({ path: this.rutaSesion(v.nombre) }).catch(() => undefined);
    }
    await this.navegador.close().catch(() => undefined);
  }
}

export function asegurarCarpetaSesiones(datos: string): void {
  mkdirSync(join(datos, 'sesiones'), { recursive: true });
}
