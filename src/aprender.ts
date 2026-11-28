/**
 * `robot aprender`: el operador sube UN archivo a mano y el robot graba lo que
 * la página mandó al servidor. De esa grabación sale:
 * - a qué dirección va el archivo y con qué campos,
 * - qué campos ocultos o ficha CSRF hay que copiar antes de cada envío,
 * - dónde viene el ID en la respuesta (JSON, HTML o redirección),
 * - si hay captcha por envío (entonces: modo ventanas),
 * y un borrador de la receta para revisar. No guarda el contenido del archivo
 * ni las cookies.
 */

import { parse as parsearHtml } from 'node-html-parser';
import type { Page, Request } from 'playwright-core';

export interface Captura {
  metodo: string;
  url: string;
  tipo: string;
  cabeceras: Record<string, string>;
  cuerpo: Buffer | null;
  respuesta: { estado: number; cabeceras: Record<string, string>; cuerpo: string } | null;
}

/** Un envío visto desde dentro de la página (Edge no entrega el cuerpo de un envío con archivos). */
export interface EnvioVisto {
  via: 'formulario' | 'fetch' | 'xhr';
  metodo: string;
  url: string;
  campos: Record<string, string>;
  archivos: { campo: string; nombre: string; tipo: string; tamano: number }[];
  t: number;
}

export interface Grabacion {
  capturas: Captura[];
  envios: EnvioVisto[];
}

export interface Parte {
  nombre: string;
  archivo: string | null;
  tipo: string | null;
  valor: string;
}

export interface Propuesta {
  modo: 'directo' | 'ventanas';
  motivos: string[];
  envio: { url: string; archivo: string; nombreArchivo: string; campos: Record<string, string> } | null;
  ficha: { get: string; ocultos: string[]; cabecera: { nombre: string; selector: string; atributo: string } | null } | null;
  id:
    | { de: 'json'; campo: string; campoNombre: string | null; ejemplo: string }
    | { de: 'html'; selector: string | null; patron: string | null; ejemplo: string }
    | { de: 'redireccion'; patron: string; ejemplo: string }
    | null;
  respuesta: { estado: number; tipo: string; extracto: string } | null;
}

const CAMPOS_CAPTCHA = /^(g-recaptcha-response|h-captcha-response|cf-turnstile-response|captcha.*)$/i;
const CAMPOS_FICHA = /^(__VIEWSTATE.*|__EVENTVALIDATION|__EVENTTARGET|__EVENTARGUMENT|__RequestVerificationToken|_token|csrf.*|.*csrf.*|authenticity_token|_csrf)$/i;
const CLAVES_ID = /^(id|_id|radicado|numero|número|codigo|código|consecutivo|documentid|docid|documento_id|id_documento|idradicado|numeroradicado)$/i;

/** Lee las partes de un cuerpo multipart/form-data. */
export function partesMultipart(cuerpo: Buffer, tipoContenido: string): Parte[] {
  const m = /boundary=(?:"([^"]+)"|([^;]+))/i.exec(tipoContenido);
  if (!m) return [];
  const limite = Buffer.from(`--${m[1] ?? m[2]}`);
  const partes: Parte[] = [];
  let i = cuerpo.indexOf(limite);
  while (i >= 0) {
    const inicio = i + limite.length;
    if (cuerpo.slice(inicio, inicio + 2).toString() === '--') break;
    const siguiente = cuerpo.indexOf(limite, inicio);
    if (siguiente < 0) break;
    const bloque = cuerpo.slice(inicio + 2, siguiente - 2);
    const sep = bloque.indexOf('\r\n\r\n');
    const cab = bloque.slice(0, sep).toString('utf8');
    const contenido = bloque.slice(sep + 4);
    const nombre = /name="([^"]*)"/i.exec(cab)?.[1] ?? '';
    const archivo = /filename="([^"]*)"/i.exec(cab)?.[1] ?? null;
    const tipo = /content-type:\s*([^\r\n]+)/i.exec(cab)?.[1]?.trim() ?? null;
    partes.push({ nombre, archivo, tipo, valor: archivo === null ? contenido.toString('utf8') : '' });
    i = siguiente;
  }
  return partes;
}

function caminosJson(x: unknown, base = ''): [string, unknown][] {
  if (x === null || typeof x !== 'object') return [[base, x]];
  const out: [string, unknown][] = [];
  for (const [k, v] of Object.entries(x as Record<string, unknown>)) {
    out.push(...caminosJson(v, base ? `${base}.${k}` : k));
  }
  return out;
}

function sinFragmento(u: string): string {
  return u.split('#')[0]!;
}

/** Las partes del envío: vistas desde la página (lo normal) o del cuerpo, si Edge lo entregó. */
function partesDe(envio: Captura, vistos: EnvioVisto[]): Parte[] | null {
  const mismo = vistos
    .filter((v) => v.archivos.length > 0 && v.metodo === envio.metodo && sinFragmento(v.url) === sinFragmento(envio.url))
    .sort((a, b) => (a.via === 'formulario' ? 1 : 0) - (b.via === 'formulario' ? 1 : 0));
  const v = mismo[0];
  if (v) {
    return [
      ...Object.entries(v.campos).map(([nombre, valor]) => ({ nombre, archivo: null, tipo: null, valor })),
      ...v.archivos.map((a) => ({ nombre: a.campo, archivo: a.nombre, tipo: a.tipo, valor: '' })),
    ];
  }
  const tipo = envio.cabeceras['content-type'] ?? '';
  if (envio.cuerpo && /multipart\/form-data/i.test(tipo)) {
    const partes = partesMultipart(envio.cuerpo, tipo);
    if (partes.some((x) => x.archivo)) return partes;
  }
  return null;
}

export function analizar(g: Grabacion): Propuesta {
  const capturas = g.capturas;
  const p: Propuesta = { modo: 'directo', motivos: [], envio: null, ficha: null, id: null, respuesta: null };
  let envio: Captura | undefined;
  let partes: Parte[] | null = null;
  for (const c of [...capturas].reverse()) {
    if (c.metodo === 'GET') continue;
    partes = partesDe(c, g.envios);
    if (partes) {
      envio = c;
      break;
    }
  }
  if (!envio || !partes) {
    p.modo = 'ventanas';
    p.motivos.push('no se vio un envío de archivo estándar (formulario con archivo): la página usa otro mecanismo; se recomienda el modo ventanas');
    return p;
  }
  const archivo = partes.find((x) => x.archivo)!;
  const url = new URL(envio.url);
  const campos: Record<string, string> = {};
  const ocultos: string[] = [];
  for (const x of partes) {
    if (x.archivo !== null) continue;
    if (CAMPOS_CAPTCHA.test(x.nombre)) {
      p.modo = 'ventanas';
      p.motivos.push(`el envío lleva un captcha («${x.nombre}»): cada subida necesita una persona o el modo ventanas con pausa`);
      continue;
    }
    if (CAMPOS_FICHA.test(x.nombre)) ocultos.push(x.nombre);
    else campos[x.nombre] = x.valor;
  }
  p.envio = { url: url.pathname + url.search, archivo: archivo.nombre, nombreArchivo: archivo.archivo ?? '', campos };

  // La página del formulario: el último documento HTML pedido antes del envío.
  const indice = capturas.indexOf(envio);
  const pagina = capturas.slice(0, indice).reverse().find((c) => c.metodo === 'GET' && c.tipo === 'document' && c.respuesta?.cuerpo);
  let cabecera: NonNullable<Propuesta['ficha']>['cabecera'] = null;
  if (pagina?.respuesta) {
    const dom = parsearHtml(pagina.respuesta.cuerpo);
    // Ocultos que salieron del formulario aunque no tengan nombre «conocido».
    for (const input of dom.querySelectorAll('input')) {
      const n = input.getAttribute('name');
      if ((input.getAttribute('type') ?? '').toLowerCase() === 'hidden' && n && n in campos && !ocultos.includes(n)) {
        ocultos.push(n);
        delete campos[n];
      }
    }
    // Ficha en una cabecera (X-CSRF-Token…) cuyo valor está en un <meta>.
    for (const [nombre, valor] of Object.entries(envio.cabeceras)) {
      if (!/csrf|xsrf|token|verification/i.test(nombre) || !valor) continue;
      const meta = dom.querySelectorAll('meta').find((m) => m.getAttribute('content') === valor);
      if (meta) {
        cabecera = { nombre: nombre.replace(/(^|-)\w/g, (s) => s.toUpperCase()), selector: `meta[name=${meta.getAttribute('name')}]`, atributo: 'content' };
      } else {
        p.motivos.push(`la cabecera «${nombre}» lleva una ficha que no está en la página (quizás en una cookie): revisar a mano`);
      }
    }
    const urlPagina = new URL(pagina.url);
    if (ocultos.length > 0 || cabecera) p.ficha = { get: urlPagina.pathname + urlPagina.search, ocultos, cabecera };
  } else if (ocultos.length > 0) {
    p.motivos.push('el envío lleva campos ocultos pero no se vio la página del formulario: revisar a mano');
  }
  if (ocultos.some((n) => /^__VIEWSTATE/i.test(n))) p.motivos.push('es una página ASP.NET clásica (__VIEWSTATE): se copia el formulario antes de cada envío');

  // Dónde viene el ID.
  const r = envio.respuesta;
  if (r) {
    const tipo = r.cabeceras['content-type'] ?? '';
    p.respuesta = { estado: r.estado, tipo, extracto: r.cuerpo.slice(0, 400) };
    const ubicacion = r.cabeceras['location'];
    if (r.estado >= 300 && r.estado < 400 && ubicacion) {
      const m = /(\d{3,})/.exec(ubicacion);
      if (m) p.id = { de: 'redireccion', patron: ubicacion.replace(m[1]!, '(\\d+)').replace(/[.?]/g, '\\$&'), ejemplo: m[1]! };
      else {
        // La redirección no trae el número: se busca en la página de llegada.
        const llegada = capturas.slice(indice + 1).find((c) => c.metodo === 'GET' && c.tipo === 'document' && c.respuesta?.cuerpo);
        if (llegada?.respuesta) p.id = idEnHtml(llegada.respuesta.cuerpo);
      }
    } else if (/json/i.test(tipo)) {
      try {
        const datos = JSON.parse(r.cuerpo) as unknown;
        const pares = caminosJson(datos);
        const candidato = pares.find(([k, v]) => CLAVES_ID.test(k.split('.').pop() ?? '') && v !== null && v !== '' && typeof v !== 'object');
        const nombre = pares.find(([, v]) => typeof v === 'string' && v === archivo.archivo);
        if (candidato) p.id = { de: 'json', campo: candidato[0], campoNombre: nombre?.[0] ?? null, ejemplo: String(candidato[1]) };
      } catch {
        /* no era JSON */
      }
    } else if (/html/i.test(tipo)) {
      p.id = idEnHtml(r.cuerpo);
    }
  }
  if (!p.id) p.motivos.push('no se encontró el ID en la respuesta: hay que señalarlo a mano en la captura de la pantalla de confirmación');
  return p;
}

function idEnHtml(html: string): Propuesta['id'] {
  const dom = parsearHtml(html);
  for (const el of dom.querySelectorAll('[id]')) {
    const id = el.getAttribute('id') ?? '';
    const texto = el.text.trim();
    if (/radicad|numero|número|consecutivo|^id$|codigo|código/i.test(id) && /^\S{3,30}$/.test(texto)) {
      return { de: 'html', selector: `#${id}`, patron: null, ejemplo: texto };
    }
  }
  const m = /(radicado|n[úu]mero|consecutivo|c[óo]digo)[^0-9]{0,30}([A-Z0-9-]{4,30})/i.exec(dom.text);
  return m ? { de: 'html', selector: null, patron: `${m[1]}[^0-9]{0,30}([A-Z0-9-]{4,30})`, ejemplo: m[2]! } : null;
}

/**
 * Se inyecta en la página: anota cada envío con FormData (formulario clásico,
 * fetch o XMLHttpRequest) con los nombres y valores de los campos y el NOMBRE
 * del archivo, nunca su contenido.
 */
function guionEspia(): void {
  const w = window as unknown as { __robotAprender?: (d: unknown) => void };
  const avisar = (d: unknown) => {
    try {
      w.__robotAprender?.(d);
    } catch {
      /* nada */
    }
  };
  const describir = (fd: FormData) => {
    const campos: Record<string, string> = {};
    const archivos: { campo: string; nombre: string; tipo: string; tamano: number }[] = [];
    fd.forEach((v, k) => {
      if (v instanceof File) archivos.push({ campo: k, nombre: v.name, tipo: v.type, tamano: v.size });
      else campos[k] = String(v);
    });
    return { campos, archivos };
  };
  document.addEventListener('submit', (e) => {
    const f = e.target;
    if (!(f instanceof HTMLFormElement)) return;
    const quien = (e as SubmitEvent).submitter ?? undefined;
    const fd = quien ? new FormData(f, quien) : new FormData(f);
    avisar({ via: 'formulario', metodo: (f.method || 'GET').toUpperCase(), url: f.action || location.href, ...describir(fd), t: Date.now() });
  }, true);
  const fetchOriginal = window.fetch;
  window.fetch = function (this: unknown, entrada: RequestInfo | URL, init?: RequestInit) {
    try {
      if (init?.body instanceof FormData) {
        const u = typeof entrada === 'string' ? entrada : entrada instanceof URL ? entrada.href : entrada.url;
        avisar({ via: 'fetch', metodo: (init.method || 'POST').toUpperCase(), url: new URL(u, location.href).href, ...describir(init.body), t: Date.now() });
      }
    } catch {
      /* nada */
    }
    return fetchOriginal.call(globalThis, entrada, init);
  } as typeof fetch;
  const abrir = XMLHttpRequest.prototype.open as (...a: unknown[]) => void;
  const enviar = XMLHttpRequest.prototype.send;
  XMLHttpRequest.prototype.open = function (this: XMLHttpRequest & { __ra?: unknown }, ...a: unknown[]) {
    this.__ra = { metodo: String(a[0]).toUpperCase(), url: new URL(String(a[1]), location.href).href };
    return abrir.apply(this, a);
  } as typeof XMLHttpRequest.prototype.open;
  XMLHttpRequest.prototype.send = function (this: XMLHttpRequest & { __ra?: Record<string, string> }, cuerpo?: Document | XMLHttpRequestBodyInit | null) {
    try {
      if (cuerpo instanceof FormData && this.__ra) avisar({ via: 'xhr', ...this.__ra, ...describir(cuerpo), t: Date.now() });
    } catch {
      /* nada */
    }
    return enviar.call(this, cuerpo);
  };
}

/**
 * Graba lo que pasa en una ventana mientras el operador sube un archivo a mano.
 * Recarga la página para que el espía quede activo desde el formulario.
 */
export async function grabarRed(page: Page): Promise<{ detener(): Promise<Grabacion> }> {
  const envios: EnvioVisto[] = [];
  const capturas: Promise<Captura | null>[] = [];
  const alTerminar = (req: Request) => {
    capturas.push((async () => {
      const tipo = req.resourceType();
      const esUtil = req.method() !== 'GET' || tipo === 'document' || tipo === 'xhr' || tipo === 'fetch';
      if (!esUtil) return null;
      const res = await req.response().catch(() => null);
      let cuerpo = '';
      if (res && (tipo === 'document' || tipo === 'xhr' || tipo === 'fetch' || req.method() !== 'GET')) {
        cuerpo = (await res.text().catch(() => '')).slice(0, 300_000);
      }
      const cabeceras = await req.allHeaders().catch(() => req.headers());
      delete cabeceras['cookie'];
      return {
        metodo: req.method(),
        url: req.url(),
        tipo,
        cabeceras,
        cuerpo: req.postDataBuffer(),
        respuesta: res ? { estado: res.status(), cabeceras: await res.allHeaders().catch(() => res.headers()), cuerpo } : null,
      };
    })());
  };
  page.on('requestfinished', alTerminar);
  await page.exposeBinding('__robotAprender', (_origen, datos: EnvioVisto) => {
    envios.push(datos);
  });
  await page.addInitScript(guionEspia);
  await page.reload({ waitUntil: 'domcontentloaded' });
  return {
    async detener() {
      page.off('requestfinished', alTerminar);
      return { capturas: (await Promise.all(capturas)).filter((c): c is Captura => c !== null), envios };
    },
  };
}

/** El borrador de receta, listo para revisar y completar. */
export function borradorDeReceta(p: Propuesta, urlBase: string, urlInicial: string): string {
  const campos = Object.entries(p.envio?.campos ?? {})
    .map(([k, v]) => `        ${JSON.stringify(k)}: 'col:¿COLUMNA?', // se vio: ${JSON.stringify(v.slice(0, 60))}`)
    .join('\n');
  const ficha = p.ficha
    ? `      ficha: { get: ${JSON.stringify(p.ficha.get)}${p.ficha.ocultos.length ? ', ocultos: true' : ''}${p.ficha.cabecera ? `, cabecera: ${JSON.stringify(p.ficha.cabecera)}` : ''} },\n`
    : '';
  let id = "      id: { de: 'json', campo: '¿?' }, // NO se encontró: señalarlo en la captura\n";
  if (p.id?.de === 'json') id = `      id: { de: 'json', campo: ${JSON.stringify(p.id.campo)}${p.id.campoNombre ? `, campoNombre: ${JSON.stringify(p.id.campoNombre)}` : ''} }, // ejemplo: ${p.id.ejemplo}\n`;
  if (p.id?.de === 'html') id = `      id: { de: 'html'${p.id.selector ? `, selector: ${JSON.stringify(p.id.selector)}` : ''}${p.id.patron ? `, patron: /${p.id.patron}/` : ''} }, // ejemplo: ${p.id.ejemplo}\n`;
  if (p.id?.de === 'redireccion') id = `      id: { de: 'redireccion', patron: /${p.id.patron}/ }, // ejemplo: ${p.id.ejemplo}\n`;
  return `// Borrador generado por «robot aprender». Revisar cada «¿?» antes de usarlo.
// Modo sugerido: ${p.modo}${p.motivos.length ? `\n// Observaciones:\n${p.motivos.map((m) => `//  - ${m}`).join('\n')}` : ''}
import { definirPlataforma } from '../receta.ts';

export default () =>
  definirPlataforma({
    nombre: '¿nombre?',
    urlBase: ${JSON.stringify(urlBase)},
    urlInicial: ${JSON.stringify(urlInicial)},
    formatoId: /^\\S+$/, // ajustar al formato real del ID
    pantallas: {
      inicial: { url: /¿?/, ve: ['¿selector del formulario?'] },
      confirmacion: { ve: ['¿selector de la confirmación?'] },
      sesionVencida: { url: /login/i },
    },
    pasos: [
      // { en: 'inicial', llenar: { '#campo': 'col:COLUMNA' } },
      // { en: 'inicial', archivo: 'input[type=file]' },
      { en: 'inicial', enviar: '¿botón de enviar?' },
    ],
    id: { de: 'respuesta', url: /${(p.envio?.url ?? '').replace(/[/.?]/g, '\\$&')}/, campo: '¿?' },
    directo: {
${ficha}      envio: {
        post: ${JSON.stringify(p.envio?.url ?? '¿?')},
        archivo: ${JSON.stringify(p.envio?.archivo ?? '¿?')},
        campos: {
${campos}
        },
      },
${id}    },
  });
`;
}
