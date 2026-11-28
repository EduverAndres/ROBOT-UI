/**
 * Modo ventanas con Edge de verdad (sin mostrarse) contra la plataforma falsa.
 * «El operador» inicia sesión en cada ventana; el robot hace los clics.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PlataformaFalsa, type OpcionesFalsa } from '../src/demo/plataforma-falsa.ts';
import { FuenteCarpeta } from '../src/fuentes/carpeta.ts';
import { ClienteGoogle } from '../src/google/cliente.ts';
import { HojaGoogle } from '../src/google/hoja.ts';
import { Bitacora } from '../src/bitacora.ts';
import { Auditor } from '../src/auditor.ts';
import { GrupoDeVentanas, reconocerPantalla } from '../src/navegador.ts';
import { Orquestador, preparar } from '../src/orquestador.ts';
import { MedidorPc } from '../src/recursos.ts';
import { esperar } from '../src/reintentos.ts';
import recetaModerna from '../src/plataformas/falsa.ts';
import recetaClasica from '../src/plataformas/falsa-clasica.ts';
import { SheetsFalso } from './dobles/sheets-falso.ts';
import { COLUMNAS, LLAVE, nombreArchivo } from './dobles/montaje.ts';

async function montarVentanas(n: number, ventanas: number, opciones: Partial<OpcionesFalsa> = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'ventanas-'));
  const plataforma = new PlataformaFalsa({ latenciaMs: [1, 5], ...opciones });
  await plataforma.iniciar();
  const carpeta = join(dir, 'drive');
  mkdirSync(carpeta, { recursive: true });
  for (let i = 1; i <= n; i++) writeFileSync(join(carpeta, nombreArchivo(i)), `%PDF-1.4 ventana ${i}`);
  const sheets = new SheetsFalso([
    ['NOMBRE ARCHIVO', 'ASUNTO'],
    ...Array.from({ length: n }, (_, i) => [nombreArchivo(i + 1), `Asunto número ${i + 1}`]),
  ]);
  const hoja = new HojaGoogle(new ClienteGoogle(async () => 't', sheets.fetch), {
    hoja: '1HojaVentanasAbc', pestana: 'Hoja 1', filaEncabezado: 1, columnas: COLUMNAS, llave: LLAVE,
  });
  const receta = opciones.variante === 'clasica' ? recetaClasica({ url: plataforma.url }) : recetaModerna({ url: plataforma.url });
  const bitacora = new Bitacora(join(dir, 'b.sqlite'), 'hoja#v', 'falsa');
  const auditor = new Auditor(receta, bitacora, { margenDeError: 0.02, muestraPorBloque: 5, muestraDeCierre: 50, alarmaDeFallas: 0.05 });
  const grupo = await GrupoDeVentanas.abrir(receta, 'ventanas', ventanas, {
    datos: join(dir, 'datos'), visibles: false, porSesion: 1, evidencias: join(dir, 'evidencias'),
  });
  const fuente = new FuenteCarpeta(carpeta);
  const orq = new Orquestador(
    { hoja, fuente, bitacora, auditor, receta, grupo, medidor: new MedidorPc() },
    {
      minimo: 1, maximo: 8, descargasSimultaneas: 4,
      tarifa: { archivosPorBloque: 180, valorPorBloque: 50000 }, corte: { tipo: 'quincena' },
      cpuMaxima: 101, memoriaMinimaMb: 0,
      carpetaCache: join(dir, 'cache'), carpetaEvidencias: join(dir, 'evidencias'),
      intervaloReguladorMs: 60_000, intervaloEscrituraMs: 200, intervaloAuditoriaMs: 60_000,
      esperasVerificacionMs: [0, 50, 100], esperasBusquedaMs: [20, 50], silencioso: true,
    },
  );
  /** «El operador» inicia sesión en todas las ventanas que lo necesiten. */
  const iniciarSesiones = async () => {
    for (const v of (grupo as unknown as { ventanas: { page: import('playwright-core').Page }[] }).ventanas) {
      if ((await reconocerPantalla(v.page, receta)) === 'sesionVencida') {
        await v.page.fill('#usuario', 'operador');
        await v.page.fill('#clave', 'clave');
        await v.page.click('#entrar');
        await v.page.waitForLoadState('domcontentloaded');
      }
    }
  };
  const correr = async () => {
    await iniciarSesiones();
    const prep = await preparar(hoja, fuente, bitacora, LLAVE, false);
    return orq.correr(prep);
  };
  const filas = () => {
    const [enc, ...resto] = sheets.grid;
    const i = (h: string) => enc!.indexOf(h);
    return resto.map((f) => ({ nombre: f[0]!, asunto: f[1]!, id: f[i('ID PLATAFORMA')] ?? '', estado: f[i('ESTADO ROBOT')] ?? '' }));
  };
  const idsCorrectos = () => {
    const porId = new Map(plataforma.documentos.map((d) => [d.id, d]));
    return filas().filter((f) => f.id && porId.get(f.id)?.nombre === f.nombre && porId.get(f.id)?.asunto === f.asunto).length;
  };
  return {
    plataforma, grupo, orq, bitacora, correr, iniciarSesiones, filas, idsCorrectos,
    async cerrar() {
      await grupo.cerrar();
      bitacora.cerrar();
      await plataforma.detener();
      rmSync(dir, { recursive: true, force: true });
    },
  };
}

test('ventanas: 3 ventanas hacen los clics; cada ID en su fila, con el asunto correcto', { timeout: 120_000 }, async () => {
  const m = await montarVentanas(15, 3, { aviso: 0.3 });
  try {
    const r = await m.correr();
    assert.equal(m.idsCorrectos(), 15);
    assert.deepEqual(m.plataforma.duplicados(), []);
    assert.equal(r.estados.VALIDADO, 15);
    assert.equal(r.criticos, 0);
  } finally {
    await m.cerrar();
  }
});

test('ventanas: si la página se «come» una letra, el auditor lo ve, corrige y recién entonces envía', { timeout: 120_000 }, async () => {
  const m = await montarVentanas(6, 2, { comerseLetra: 'una_vez' });
  try {
    await m.correr();
    assert.equal(m.idsCorrectos(), 6, 'todos con el asunto exacto de la hoja');
  } finally {
    await m.cerrar();
  }
});

test('ventanas: si no se puede corregir, no se envía (atajado) y la alarma pausa', { timeout: 120_000 }, async () => {
  const m = await montarVentanas(8, 2, { comerseLetra: 'siempre' });
  try {
    const promesa = m.correr();
    let foto = m.orq.instantanea();
    for (let i = 0; i < 600 && foto.estado !== 'alarma'; i++) {
      await esperar(50);
      foto = m.orq.instantanea();
    }
    m.orq.terminarConCalma();
    const r = await promesa;
    assert.equal(m.plataforma.enviosRecibidos, 0, 'ningún envío salió');
    assert.ok(r.atajados >= 3);
    assert.ok(m.filas().some((f) => /^REVISAR: atajado antes de enviar: el campo «#asunto»/.test(f.estado)));
  } finally {
    await m.cerrar();
  }
});

test('ventanas: la sesión vence; el operador vuelve a entrar y sigue sin repetir nada', { timeout: 120_000 }, async () => {
  const m = await montarVentanas(10, 2, { venceTrasSubidas: 3 });
  try {
    const promesa = m.correr();
    const vigilante = setInterval(() => void m.iniciarSesiones().catch(() => undefined), 300);
    const r = await promesa;
    clearInterval(vigilante);
    assert.equal(m.idsCorrectos(), 10);
    assert.deepEqual(m.plataforma.duplicados(), []);
    assert.equal(r.criticos, 0);
  } finally {
    await m.cerrar();
  }
});

test('ventanas: plataforma clásica, el ID se lee en la página de confirmación', { timeout: 120_000 }, async () => {
  const m = await montarVentanas(6, 2, { variante: 'clasica' });
  try {
    const r = await m.correr();
    assert.equal(m.idsCorrectos(), 6);
    assert.equal(r.criticos, 0);
  } finally {
    await m.cerrar();
  }
});
