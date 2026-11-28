import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Browser } from 'playwright-core';
import { PlataformaFalsa, type OpcionesFalsa } from '../src/demo/plataforma-falsa.ts';
import { abrirEdge } from '../src/navegador.ts';
import { analizar, grabarRed, borradorDeReceta, partesMultipart } from '../src/aprender.ts';

let navegador: Browser;
let dir = '';
before(async () => {
  navegador = await abrirEdge(false);
  dir = mkdtempSync(join(tmpdir(), 'aprender-'));
});
after(async () => {
  await navegador.close();
  rmSync(dir, { recursive: true, force: true });
});

/** «El operador» entra y sube un archivo a mano mientras el robot graba. */
async function subirAMano(opciones: Partial<OpcionesFalsa>, extra?: (p: import('playwright-core').Page) => Promise<void>) {
  const plataforma = new PlataformaFalsa({ latenciaMs: [1, 3], ...opciones });
  await plataforma.iniciar();
  const contexto = await navegador.newContext();
  const page = await contexto.newPage();
  try {
    await page.goto(`${plataforma.url}/documentos/nuevo`);
    await page.fill('#usuario', 'operador');
    await page.fill('#clave', 'x');
    await page.click('#entrar');
    await page.waitForLoadState('domcontentloaded');
    const archivo = join(dir, 'ACTA DE PRUEBA.pdf');
    writeFileSync(archivo, '%PDF-1.4 prueba');
    const grabacion = await grabarRed(page);
    const clasica = opciones.variante === 'clasica';
    await page.fill(clasica ? '#txtAsunto' : '#asunto', 'Asunto escrito a mano');
    await page.setInputFiles(clasica ? '#fuArchivo' : '#archivo', archivo);
    if (extra) await extra(page);
    await page.click(clasica ? '#btnGuardar' : '#guardar');
    await page.waitForSelector('#confirmacion, .error', { timeout: 10_000 }).catch(() => undefined);
    await page.waitForLoadState('networkidle').catch(() => undefined);
    return { propuesta: analizar(await grabacion.detener()), plataforma };
  } finally {
    await contexto.close();
    await plataforma.detener();
  }
}

test('moderna: descubre el envío, la ficha CSRF en cabecera y el ID en el JSON', async () => {
  const { propuesta: p, plataforma } = await subirAMano({ variante: 'moderna' });
  assert.equal(p.modo, 'directo');
  assert.equal(p.envio?.url, '/api/documentos');
  assert.equal(p.envio?.archivo, 'archivo');
  assert.equal(p.envio?.nombreArchivo, 'ACTA DE PRUEBA.pdf');
  assert.deepEqual(p.envio?.campos, { asunto: 'Asunto escrito a mano' });
  assert.equal(p.ficha?.cabecera?.selector, 'meta[name=csrf-token]');
  assert.equal(p.id?.de, 'json');
  assert.equal(p.id?.de === 'json' ? p.id.campo : '', 'data.id');
  assert.equal(p.id?.de === 'json' ? p.id.campoNombre : '', 'data.filename');
  assert.equal(p.id?.ejemplo, plataforma.documentos[0]?.id);
  const borrador = borradorDeReceta(p, plataforma.url, `${plataforma.url}/documentos/nuevo`);
  assert.match(borrador, /campo: "data\.id"/);
  assert.match(borrador, /"asunto": 'col:¿COLUMNA\?'/);
});

test('clásica SIN API: descubre los campos ocultos (__VIEWSTATE) y el ID en el HTML', async () => {
  const { propuesta: p } = await subirAMano({ variante: 'clasica' });
  assert.equal(p.modo, 'directo');
  assert.equal(p.envio?.url, '/documentos/nuevo');
  assert.equal(p.envio?.archivo, 'fuArchivo');
  assert.deepEqual(p.envio?.campos, { txtAsunto: 'Asunto escrito a mano', btnGuardar: 'Guardar' });
  assert.deepEqual(p.ficha?.ocultos.sort(), ['__EVENTVALIDATION', '__VIEWSTATE']);
  assert.ok(p.motivos.some((m) => /ASP\.NET/.test(m)));
  assert.deepEqual(p.id && { de: p.id.de, selector: p.id.de === 'html' ? p.id.selector : null }, { de: 'html', selector: '#radicado' });
});

test('clásica con redirección: el ID está en la dirección de llegada', async () => {
  const { propuesta: p, plataforma } = await subirAMano({ variante: 'clasica', redireccion: true });
  assert.equal(p.id?.de, 'redireccion');
  assert.equal(p.id?.ejemplo, plataforma.documentos[0]?.id);
});

test('con captcha en el envío: recomienda el modo ventanas', async () => {
  const { propuesta: p } = await subirAMano({ variante: 'clasica' }, async (page) => {
    await page.evaluate(() => {
      const i = document.createElement('input');
      i.type = 'hidden';
      i.name = 'g-recaptcha-response';
      i.value = 'resuelto-por-una-persona';
      document.querySelector('#form1')!.appendChild(i);
    });
  });
  assert.equal(p.modo, 'ventanas');
  assert.ok(p.motivos.some((m) => /captcha/.test(m)));
});

test('lee las partes de un multipart', () => {
  const cuerpo = Buffer.from(
    '--XYZ\r\nContent-Disposition: form-data; name="a"\r\n\r\nuno\r\n' +
    '--XYZ\r\nContent-Disposition: form-data; name="f"; filename="x.pdf"\r\nContent-Type: application/pdf\r\n\r\n%PDF\r\n--XYZ--\r\n');
  const partes = partesMultipart(cuerpo, 'multipart/form-data; boundary=XYZ');
  assert.deepEqual(partes.map((p) => [p.nombre, p.archivo, p.valor]), [['a', null, 'uno'], ['f', 'x.pdf', '']]);
});
