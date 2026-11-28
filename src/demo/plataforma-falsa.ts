/**
 * Plataforma falsa para pruebas y demostración. Se comporta como una real en
 * sus dos formas más comunes y deja provocar cada escenario del plan.
 *
 * - «moderna»: la página sube en segundo plano (fetch) a /api/documentos con
 *   una ficha CSRF en cabecera, y el ID vuelve en JSON.
 * - «clasica»: formulario de página completa (multipart) con campos ocultos
 *   tipo ASP.NET (__VIEWSTATE); el ID vuelve en el HTML o en una redirección.
 *
 * Lleva el registro de todo lo creado, para comprobar que nada se subió dos veces.
 */

import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { Readable } from 'node:stream';
import { createHash, randomBytes } from 'node:crypto';
import { esperar } from '../reintentos.ts';

export interface OpcionesFalsa {
  variante: 'moderna' | 'clasica';
  latenciaMs: [number, number];
  limiteMB: number;
  /** Probabilidad de un 500 SIN crear el documento. */
  fallo500Antes: number;
  /** Probabilidad de crear el documento y responder 500. */
  fallo500Despues: number;
  /** Probabilidad de crear el documento y cortar la conexión sin responder. */
  cortarDespues: number;
  /** Más subidas simultáneas que esto → 429 con Retry-After. */
  maxSimultaneas: number;
  /** La sesión vence tras N subidas (0 = nunca). */
  venceTrasSubidas: number;
  captcha: boolean;
  /** Probabilidad de devolver el ID de OTRO documento. */
  idCruzado: number;
  /** El campo asunto pierde la última letra al escribir (modo ventanas). */
  comerseLetra: 'nunca' | 'una_vez' | 'siempre';
  /** Probabilidad de mostrar el aviso de novedades al cargar el formulario. */
  aviso: number;
  /** Clásica: redirigir a /documento/ID en vez de mostrar el radicado. */
  redireccion: boolean;
  /** Clásica: un solo __VIEWSTATE vivo por sesión (dos ventanas con la misma sesión se pisan). */
  unaSubidaPorSesion: boolean;
}

export const OPCIONES_POR_OMISION: OpcionesFalsa = {
  variante: 'moderna',
  latenciaMs: [5, 20],
  limiteMB: 20,
  fallo500Antes: 0,
  fallo500Despues: 0,
  cortarDespues: 0,
  maxSimultaneas: 1000,
  venceTrasSubidas: 0,
  captcha: false,
  idCruzado: 0,
  comerseLetra: 'nunca',
  aviso: 0,
  redireccion: false,
  unaSubidaPorSesion: false,
};

export interface Documento {
  id: string;
  nombre: string;
  asunto: string;
  md5: string;
  tamano: number;
  sesion: string;
  t: number;
}

interface SesionFalsa {
  sid: string;
  csrf: string;
  viewstates: Set<string>;
  subidas: number;
}

export class PlataformaFalsa {
  opciones: OpcionesFalsa;
  readonly documentos: Documento[] = [];
  /** Envíos que llegaron al servidor (creen o no un documento). */
  enviosRecibidos = 0;
  private readonly sesiones = new Map<string, SesionFalsa>();
  private siguienteId = 100001;
  private enCurso = 0;
  private servidor: Server | null = null;
  url = '';

  constructor(opciones: Partial<OpcionesFalsa> = {}) {
    this.opciones = { ...OPCIONES_POR_OMISION, ...opciones };
  }

  async iniciar(puerto = 0): Promise<string> {
    this.servidor = createServer((req, res) => {
      this.atender(req, res).catch((e) => {
        if (!res.headersSent) res.writeHead(500).end(String(e));
      });
    });
    await new Promise<void>((r) => this.servidor!.listen(puerto, '127.0.0.1', r));
    this.url = `http://127.0.0.1:${(this.servidor.address() as { port: number }).port}`;
    return this.url;
  }

  async detener(): Promise<void> {
    if (!this.servidor) return;
    this.servidor.closeAllConnections();
    await new Promise<void>((r) => this.servidor!.close(() => r()));
    this.servidor = null;
  }

  /** Abre una sesión como si alguien hubiera iniciado sesión; devuelve la cookie. */
  iniciarSesion(): string {
    const sid = randomBytes(12).toString('hex');
    this.sesiones.set(sid, { sid, csrf: randomBytes(12).toString('hex'), viewstates: new Set(), subidas: 0 });
    return sid;
  }

  vencerSesiones(): void {
    this.sesiones.clear();
  }

  /** IDs repetidos o archivos subidos más de una vez (debe ser vacío). */
  duplicados(): string[] {
    const vistos = new Map<string, number>();
    for (const d of this.documentos) vistos.set(d.nombre, (vistos.get(d.nombre) ?? 0) + 1);
    return [...vistos].filter(([, n]) => n > 1).map(([nombre]) => nombre);
  }

  private sesionDe(req: IncomingMessage): SesionFalsa | null {
    const m = /(?:^|;\s*)sid=([a-f0-9]+)/.exec(req.headers.cookie ?? '');
    return m ? this.sesiones.get(m[1]!) ?? null : null;
  }

  private async latencia(): Promise<void> {
    const [a, b] = this.opciones.latenciaMs;
    await esperar(a + Math.random() * (b - a));
  }

  private crear(nombre: string, asunto: string, datos: Buffer, s: SesionFalsa): Documento {
    const doc: Documento = {
      id: String(this.siguienteId++),
      nombre,
      asunto,
      md5: createHash('md5').update(datos).digest('hex'),
      tamano: datos.length,
      sesion: s.sid,
      t: Date.now(),
    };
    this.documentos.push(doc);
    s.subidas++;
    if (this.opciones.venceTrasSubidas > 0 && s.subidas >= this.opciones.venceTrasSubidas) this.sesiones.delete(s.sid);
    return doc;
  }

  private idParaResponder(doc: Documento): string {
    if (Math.random() < this.opciones.idCruzado && this.documentos.length > 1) {
      return this.documentos[0]!.id === doc.id ? this.documentos[1]!.id : this.documentos[0]!.id;
    }
    return doc.id;
  }

  private async atender(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const url = new URL(req.url ?? '/', this.url);
    const ruta = url.pathname;
    const metodo = req.method ?? 'GET';
    const html = (codigo: number, cuerpo: string, extra: Record<string, string> = {}): void => {
      res.writeHead(codigo, { 'Content-Type': 'text/html; charset=utf-8', ...extra }).end(pagina(cuerpo));
    };
    const json = (codigo: number, cuerpo: unknown, extra: Record<string, string> = {}): void => {
      res.writeHead(codigo, { 'Content-Type': 'application/json', ...extra }).end(JSON.stringify(cuerpo));
    };

    // ── Comunes ──
    if (ruta === '/login' && metodo === 'GET') {
      return html(200, `<h1>Ingreso</h1><form method="post" action="/login">
        <input id="usuario" name="usuario"><input id="clave" name="clave" type="password">
        <button id="entrar" type="submit">Entrar</button></form>`);
    }
    if (ruta === '/login' && metodo === 'POST') {
      const sid = this.iniciarSesion();
      res.writeHead(302, { 'Set-Cookie': `sid=${sid}; Path=/; HttpOnly`, Location: '/documentos/nuevo' }).end();
      return;
    }
    if (ruta === '/__registro') return json(200, this.documentos);

    const s = this.sesionDe(req);
    const v = this.opciones.variante;

    // ── Formulario ──
    if (ruta === '/documentos/nuevo' && metodo === 'GET') {
      if (!s) return void res.writeHead(302, { Location: '/login' }).end();
      await this.latencia();
      return v === 'moderna' ? html(200, this.formularioModerno(s)) : html(200, this.formularioClasico(s));
    }

    // ── Moderna: API ──
    if (v === 'moderna' && ruta === '/api/documentos' && metodo === 'POST') {
      this.enviosRecibidos++;
      if (!s) return json(401, { error: 'Sesión vencida' });
      if (req.headers['x-csrf-token'] !== s.csrf) return json(419, { error: 'CSRF token mismatch' });
      if (this.enCurso >= this.opciones.maxSimultaneas) return json(429, { error: 'Demasiadas solicitudes' }, { 'Retry-After': '1' });
      this.enCurso++;
      try {
        await this.latencia();
        if (Math.random() < this.opciones.fallo500Antes) return json(500, { error: 'Error interno' });
        const form = await leerFormulario(req);
        const archivo = form.get('archivo');
        const asunto = String(form.get('asunto') ?? '').trim();
        if (this.opciones.captcha && !form.get('g-recaptcha-response')) return json(400, { error: 'Debe resolver el captcha' });
        if (!(archivo instanceof File)) return json(422, { error: 'Debe adjuntar un archivo' });
        if (!asunto) return json(422, { error: 'El asunto es obligatorio' });
        if (archivo.size > this.opciones.limiteMB * 1024 * 1024) return json(413, { error: 'El archivo supera el tamaño permitido' });
        const existente = this.documentos.find((d) => d.nombre === archivo.name);
        if (existente) return json(409, { error: 'Ya existe un documento con ese nombre', data: { id: existente.id } });
        const doc = this.crear(archivo.name, asunto, Buffer.from(await archivo.arrayBuffer()), s);
        if (Math.random() < this.opciones.cortarDespues) return void req.socket.destroy();
        if (Math.random() < this.opciones.fallo500Despues) return json(500, { error: 'Error interno' });
        return json(201, { data: { id: this.idParaResponder(doc), filename: doc.nombre } });
      } finally {
        this.enCurso--;
      }
    }
    if (v === 'moderna' && ruta.startsWith('/api/documentos/') && metodo === 'GET') {
      if (!s) return json(401, { error: 'Sesión vencida' });
      const doc = this.documentos.find((d) => d.id === ruta.split('/').pop());
      return doc ? json(200, { data: { id: doc.id, filename: doc.nombre, asunto: doc.asunto } }) : json(404, { error: 'No existe' });
    }
    if (v === 'moderna' && ruta === '/api/documentos' && metodo === 'GET') {
      if (!s) return json(401, { error: 'Sesión vencida' });
      const nombre = url.searchParams.get('nombre') ?? '';
      return json(200, { data: this.documentos.filter((d) => d.nombre === nombre).map((d) => ({ id: d.id, filename: d.nombre })) });
    }

    // ── Clásica: formulario de página completa ──
    if (v === 'clasica' && ruta === '/documentos/nuevo' && metodo === 'POST') {
      this.enviosRecibidos++;
      if (!s) return void res.writeHead(302, { Location: '/login' }).end();
      if (this.enCurso >= this.opciones.maxSimultaneas) return html(429, '<p>Demasiadas solicitudes</p>', { 'Retry-After': '1' });
      this.enCurso++;
      try {
        await this.latencia();
        if (Math.random() < this.opciones.fallo500Antes) return html(500, '<h1>Error en el servidor</h1>');
        const form = await leerFormulario(req);
        const vs = String(form.get('__VIEWSTATE') ?? '');
        if (!s.viewstates.has(vs)) {
          return html(200, '<h1>La página expiró</h1><p id="lblError">La página expiró. Vuelva a cargar el formulario.</p>');
        }
        s.viewstates.delete(vs);
        const archivo = form.get('fuArchivo');
        const asunto = String(form.get('txtAsunto') ?? '').trim();
        if (!(archivo instanceof File) || archivo.size === 0) return html(200, this.formularioClasico(s, 'Debe adjuntar un archivo'));
        if (!asunto) return html(200, this.formularioClasico(s, 'El asunto es obligatorio'));
        const existente = this.documentos.find((d) => d.nombre === archivo.name);
        if (existente) {
          return html(200, `<span id="lblError">Ya existe un documento con ese nombre (radicado <b id="radicado">${existente.id}</b>)</span>`);
        }
        const doc = this.crear(archivo.name, asunto, Buffer.from(await archivo.arrayBuffer()), s);
        if (Math.random() < this.opciones.cortarDespues) return void req.socket.destroy();
        if (Math.random() < this.opciones.fallo500Despues) return html(500, '<h1>Error en el servidor</h1>');
        const id = this.idParaResponder(doc);
        if (this.opciones.redireccion) return void res.writeHead(302, { Location: `/documento/${id}` }).end();
        return html(200, `<h1 id="confirmacion">Documento radicado</h1>
          <p>Radicado No. <b id="radicado">${id}</b></p><p>Archivo: <span id="nombre">${escapar(doc.nombre)}</span></p>
          <a id="otro" href="/documentos/nuevo">Radicar otro</a>`);
      } finally {
        this.enCurso--;
      }
    }
    if (v === 'clasica' && ruta.startsWith('/documento/') && metodo === 'GET') {
      if (!s) return void res.writeHead(302, { Location: '/login' }).end();
      const doc = this.documentos.find((d) => d.id === ruta.split('/').pop());
      if (!doc) return html(404, '<h1>No existe</h1>');
      return html(200, `<h1 id="confirmacion">Documento radicado</h1><p>Radicado No. <b id="radicado">${doc.id}</b></p>
        <table><tr><td>Archivo</td><td id="nombre">${escapar(doc.nombre)}</td></tr></table>`);
    }
    if (v === 'clasica' && ruta === '/documentos/buscar' && metodo === 'GET') {
      if (!s) return void res.writeHead(302, { Location: '/login' }).end();
      const doc = this.documentos.find((d) => d.nombre === (url.searchParams.get('nombre') ?? ''));
      return html(200, doc ? `<p>Resultado: <b id="radicado">${doc.id}</b></p>` : '<p>Sin resultados</p>');
    }

    res.writeHead(404).end('No existe');
  }

  private formularioModerno(s: SesionFalsa): string {
    const conAviso = Math.random() < this.opciones.aviso;
    const comer = this.opciones.comerseLetra;
    return `<meta name="csrf-token" content="${s.csrf}">
      <h1>Cargar documento</h1>
      ${this.opciones.captcha ? '<div id="captcha">Resuelva el captcha para continuar</div>' : ''}
      <div id="aviso" style="display:${conAviso ? 'block' : 'none'}"><p>Novedades de la plataforma</p>
        <button id="cerrar-aviso" type="button">Entendido</button></div>
      <form id="formulario">
        <label>Asunto <input id="asunto" name="asunto"></label>
        <label>Archivo <input id="archivo" name="archivo" type="file"></label>
        <button id="guardar" type="submit">Guardar</button>
      </form>
      <div id="resultado"></div>
      <script>
        let comidas = 0; const comer = ${JSON.stringify(comer)};
        document.getElementById('asunto').addEventListener('input', (e) => {
          if (comer === 'siempre' || (comer === 'una_vez' && comidas === 0)) {
            comidas++; const el = e.target; setTimeout(() => { el.value = el.value.slice(0, -1); }, 0);
          }
        });
        document.getElementById('cerrar-aviso').onclick = () => { document.getElementById('aviso').style.display = 'none'; };
        document.getElementById('formulario').addEventListener('submit', async (ev) => {
          ev.preventDefault();
          const fd = new FormData(ev.target);
          const r = await fetch('/api/documentos', { method: 'POST', body: fd,
            headers: { 'X-CSRF-Token': document.querySelector('meta[name=csrf-token]').content } });
          if (r.status === 401) { location.href = '/login'; return; }
          const j = await r.json().catch(() => ({}));
          if (r.ok) {
            document.body.innerHTML = '<h2 id="confirmacion">Documento registrado</h2>' +
              '<p>Radicado: <span id="radicado">' + j.data.id + '</span></p>' +
              '<p>Archivo: <span class="nombre-archivo">' + j.data.filename + '</span></p>' +
              '<a id="otro" href="/documentos/nuevo">Cargar otro</a>';
          } else {
            document.getElementById('resultado').innerHTML = '<div class="error">' + (j.error || 'Error') + '</div>';
          }
        });
      </script>`;
  }

  private formularioClasico(s: SesionFalsa, error = ''): string {
    const vs = randomBytes(16).toString('base64');
    if (this.opciones.unaSubidaPorSesion) s.viewstates.clear();
    s.viewstates.add(vs);
    return `<h1>Radicar documento</h1>
      ${error ? `<span class="error" id="lblError">${escapar(error)}</span>` : ''}
      <form id="form1" method="post" action="/documentos/nuevo" enctype="multipart/form-data">
        <input type="hidden" name="__VIEWSTATE" value="${vs}">
        <input type="hidden" name="__EVENTVALIDATION" value="${randomBytes(8).toString('hex')}">
        <label>Asunto <input name="txtAsunto" id="txtAsunto"></label>
        <label>Archivo <input type="file" name="fuArchivo" id="fuArchivo"></label>
        <input type="submit" name="btnGuardar" id="btnGuardar" value="Guardar">
      </form>`;
  }
}

async function leerFormulario(req: IncomingMessage): Promise<FormData> {
  const cabeceras = new Headers();
  for (const [k, v] of Object.entries(req.headers)) if (typeof v === 'string') cabeceras.set(k, v);
  const peticion = new Request('http://local/', {
    method: 'POST',
    headers: cabeceras,
    body: Readable.toWeb(req) as ReadableStream,
    duplex: 'half',
  } as RequestInit);
  return peticion.formData();
}

function escapar(t: string): string {
  return t.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!);
}

function pagina(cuerpo: string): string {
  return `<!doctype html><html lang="es"><head><meta charset="utf-8"><title>Plataforma de prueba</title></head><body>${cuerpo}</body></html>`;
}
