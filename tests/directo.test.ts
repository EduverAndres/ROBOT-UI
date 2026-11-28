import { test, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PlataformaFalsa } from '../src/demo/plataforma-falsa.ts';
import { ClienteDirecto, SesionHttp } from '../src/directo.ts';
import {
  AtajadoError, EnvioInciertoError, FrenoError, RechazoError, SesionVencidaError, YaExisteError,
} from '../src/carril.ts';
import recetaModerna from '../src/plataformas/falsa.ts';
import recetaClasica from '../src/plataformas/falsa-clasica.ts';
import type { Tarea } from '../src/tipos.ts';

const plataforma = new PlataformaFalsa();
let dir = '';

before(async () => {
  await plataforma.iniciar();
  dir = mkdtempSync(join(tmpdir(), 'directo-'));
});
after(async () => {
  await plataforma.detener();
  rmSync(dir, { recursive: true, force: true });
});
beforeEach(() => {
  plataforma.documentos.length = 0;
  plataforma.enviosRecibidos = 0;
  plataforma.opciones = { ...plataforma.opciones, variante: 'moderna', fallo500Despues: 0, cortarDespues: 0,
    maxSimultaneas: 1000, venceTrasSubidas: 0, redireccion: false, unaSubidaPorSesion: false };
});

let contador = 0;
function tarea(asunto = 'Acta de prueba'): { t: Tarea; ruta: string } {
  const nombre = `ACTA_${String(++contador).padStart(4, '0')}.pdf`;
  const ruta = join(dir, nombre);
  writeFileSync(ruta, `%PDF-1.4 contenido ${contador}`);
  return {
    ruta,
    t: {
      llave: nombre.replace('.pdf', '').toUpperCase(),
      fila: { numero: contador + 1, llave: '', llaveOriginal: nombre, valores: { ASUNTO: asunto }, idExistente: '' },
      archivo: { id: ruta, nombre, ruta: nombre, mimeType: 'application/pdf', tamano: 20, md5: null },
    },
  };
}

const sesion = () => new SesionHttp('V1', 'Mozilla/5.0 prueba', { sid: plataforma.iniciarSesion() });
const nada = () => undefined;

test('moderna: sube, devuelve el ID y el nombre registrado; consultar y buscar lo encuentran', async () => {
  const cliente = new ClienteDirecto(recetaModerna({ url: plataforma.url }));
  const s = sesion();
  const { t, ruta } = tarea();
  const r = await cliente.subir(s, t, ruta, nada);
  assert.match(r.id, /^\d{6}$/);
  assert.equal(r.nombreRegistrado, t.archivo.nombre);
  assert.equal(plataforma.documentos.length, 1);
  assert.equal(plataforma.documentos[0]!.asunto, 'Acta de prueba');
  assert.deepEqual(await cliente.consultar(s, r.id), { tipo: 'encontrado', nombre: t.archivo.nombre });
  assert.equal((await cliente.consultar(s, '999999')).tipo, 'no_encontrado');
  assert.equal(await cliente.buscar(s, t), r.id);
});

test('el auditor ve lo armado antes de enviar, y si ataja no sale nada', async () => {
  const cliente = new ClienteDirecto(recetaModerna({ url: plataforma.url }));
  const { t, ruta } = tarea('Asunto de la hoja');
  let visto: Record<string, string> = {};
  await cliente.subir(sesion(), t, ruta, (armado) => { visto = armado.campos; });
  assert.deepEqual(visto, { asunto: 'Asunto de la hoja' });
  const otra = tarea();
  await assert.rejects(
    cliente.subir(sesion(), otra.t, otra.ruta, () => { throw new AtajadoError('no cuadra'); }),
    AtajadoError,
  );
  assert.equal(plataforma.enviosRecibidos, 1, 'el atajado no llegó al servidor');
});

test('respuestas que no crean nada: sesión vencida, 429 y rechazo', async () => {
  const cliente = new ClienteDirecto(recetaModerna({ url: plataforma.url }));
  const vencida = new SesionHttp('V2', 'x', { sid: 'no-existe' });
  const a = tarea();
  await assert.rejects(cliente.subir(vencida, a.t, a.ruta, nada), SesionVencidaError);

  plataforma.opciones.maxSimultaneas = 0;
  const b = tarea();
  await assert.rejects(cliente.subir(sesion(), b.t, b.ruta, nada), (e: unknown) => e instanceof FrenoError && e.esperaMs === 1000);
  plataforma.opciones.maxSimultaneas = 1000;

  const c = tarea('');
  await assert.rejects(cliente.subir(sesion(), c.t, c.ruta, nada), (e: unknown) => e instanceof RechazoError && /asunto es obligatorio/.test(e.message));
  assert.equal(plataforma.documentos.length, 0);
});

test('respuestas inciertas: 500 después de crear y conexión cortada', async () => {
  const cliente = new ClienteDirecto(recetaModerna({ url: plataforma.url }));
  const s = sesion();
  plataforma.opciones.fallo500Despues = 1;
  const a = tarea();
  await assert.rejects(cliente.subir(s, a.t, a.ruta, nada), (e: unknown) => e instanceof EnvioInciertoError && e.llego === 'quizas');
  assert.equal(plataforma.documentos.length, 1, 'sí se creó');
  assert.equal(await cliente.buscar(s, a.t), plataforma.documentos[0]!.id, 'buscar lo recupera');

  plataforma.opciones.fallo500Despues = 0;
  plataforma.opciones.cortarDespues = 1;
  const b = tarea();
  await assert.rejects(cliente.subir(s, b.t, b.ruta, nada), EnvioInciertoError);
});

test('ya existe: avisa con el ID que informa la plataforma', async () => {
  const cliente = new ClienteDirecto(recetaModerna({ url: plataforma.url }));
  const s = sesion();
  const a = tarea();
  const r = await cliente.subir(s, a.t, a.ruta, nada);
  await assert.rejects(cliente.subir(s, a.t, a.ruta, nada), (e: unknown) => e instanceof YaExisteError && e.idInformado === r.id);
});

test('las cookies nuevas que manda el servidor se guardan en la sesión', async () => {
  const s = new SesionHttp('V1', 'x', { a: '1' });
  s.absorber(new Response('', { headers: [['set-cookie', 'b=2; Path=/'], ['set-cookie', 'a=; Max-Age=0']] }));
  assert.equal(s.cabecera(), 'b=2');
});

test('clásica SIN API: copia los campos ocultos, envía el formulario y lee el ID del HTML', async () => {
  plataforma.opciones.variante = 'clasica';
  const cliente = new ClienteDirecto(recetaClasica({ url: plataforma.url }));
  const s = sesion();
  const { t, ruta } = tarea('Radicación clásica');
  const r = await cliente.subir(s, t, ruta, nada);
  assert.match(r.id, /^\d{6}$/);
  assert.equal(r.nombreRegistrado, t.archivo.nombre);
  assert.equal(plataforma.documentos[0]!.asunto, 'Radicación clásica');
  assert.deepEqual(await cliente.consultar(s, r.id), { tipo: 'encontrado', nombre: t.archivo.nombre });
  assert.equal(await cliente.buscar(s, t), r.id);
});

test('clásica con redirección: sigue a la página de llegada y lee ahí el ID', async () => {
  plataforma.opciones.variante = 'clasica';
  plataforma.opciones.redireccion = true;
  const cliente = new ClienteDirecto(recetaClasica({ url: plataforma.url }));
  const { t, ruta } = tarea();
  const r = await cliente.subir(sesion(), t, ruta, nada);
  assert.equal(r.id, plataforma.documentos[0]!.id);
});

test('clásica: si la ficha venció (otra ventana la gastó) pide otra y repite una vez', async () => {
  plataforma.opciones.variante = 'clasica';
  plataforma.opciones.unaSubidaPorSesion = true;
  const s = sesion();
  // Justo antes del PRIMER envío, «otra ventana» con la misma sesión abre el
  // formulario y deja vencida la ficha que el robot ya había copiado.
  let primerEnvio = true;
  const fetchConIntruso: typeof fetch = async (url, init) => {
    if (init?.method === 'POST' && primerEnvio) {
      primerEnvio = false;
      await fetch(`${plataforma.url}/documentos/nuevo`, { headers: { Cookie: s.cabecera() } });
    }
    return fetch(url, init);
  };
  const cliente = new ClienteDirecto(recetaClasica({ url: plataforma.url }), { fetch: fetchConIntruso });
  const a = tarea();
  const r = await cliente.subir(s, a.t, a.ruta, nada);
  assert.equal(plataforma.enviosRecibidos, 2, 'el primero se rechazó por ficha vencida y se repitió');
  assert.equal(plataforma.documentos.length, 1);
  assert.equal(r.id, plataforma.documentos[0]!.id);
});

test('clásica: si la ficha vuelve a vencer, no insiste más (dos ventanas se pisan)', async () => {
  plataforma.opciones.variante = 'clasica';
  plataforma.opciones.unaSubidaPorSesion = true;
  const s = sesion();
  const siempreIntruso: typeof fetch = async (url, init) => {
    if (init?.method === 'POST') await fetch(`${plataforma.url}/documentos/nuevo`, { headers: { Cookie: s.cabecera() } });
    return fetch(url, init);
  };
  const cliente = new ClienteDirecto(recetaClasica({ url: plataforma.url }), { fetch: siempreIntruso });
  const a = tarea();
  await assert.rejects(cliente.subir(s, a.t, a.ruta, nada), (e: unknown) => e instanceof RechazoError && /dos veces/.test(e.message));
  assert.equal(plataforma.documentos.length, 0);
});

test('clásica: el rechazo llega como página con mensaje, y se reconoce', async () => {
  plataforma.opciones.variante = 'clasica';
  const cliente = new ClienteDirecto(recetaClasica({ url: plataforma.url }));
  const { t, ruta } = tarea('');
  await assert.rejects(cliente.subir(sesion(), t, ruta, nada), (e: unknown) => e instanceof RechazoError && /asunto es obligatorio/.test(e.message));
});
