import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ClienteGoogle } from '../src/google/cliente.ts';
import { HojaGoogle, idDeHoja, citarPestana } from '../src/google/hoja.ts';
import { HojaCsv, leerCsv, escribirCsv } from '../src/fuentes/hoja-csv.ts';
import { columnaALetra } from '../src/hoja-comun.ts';
import { idDeCarpeta } from '../src/google/drive.ts';
import { SheetsFalso } from './dobles/sheets-falso.ts';

const COLUMNAS = { llave: 'NOMBRE ARCHIVO', id: 'ID PLATAFORMA', estado: 'ESTADO ROBOT', fecha: 'FECHA SUBIDA' };
const LLAVE = { modo: 'archivo' as const, ignorarExtension: true };

function hojaFalsa(grid: string[][]) {
  const falso = new SheetsFalso(grid);
  const hoja = new HojaGoogle(new ClienteGoogle(async () => 'token', falso.fetch), {
    hoja: 'https://docs.google.com/spreadsheets/d/1AbCdEfGhIjKlMnOp/edit#gid=0',
    pestana: 'Hoja 1',
    filaEncabezado: 1,
    columnas: COLUMNAS,
    llave: LLAVE,
  });
  return { falso, hoja };
}

const BASE = [
  ['NOMBRE ARCHIVO', 'ASUNTO'],
  ['ACTA_0001.pdf', 'Primera'],
  ['ACTA_0002.pdf', 'Segunda'],
  ['ACTA_0003.pdf', 'Tercera'],
];

const escritura = (llave: string, id: string) => ({ llave, id, estado: 'VALIDADO', fecha: '2026-11-28 10:00:00' });

test('ayudas: letras de columna, IDs de enlaces y pestañas con comillas', () => {
  assert.equal(columnaALetra(0), 'A');
  assert.equal(columnaALetra(25), 'Z');
  assert.equal(columnaALetra(26), 'AA');
  assert.equal(columnaALetra(701), 'ZZ');
  assert.equal(idDeHoja('https://docs.google.com/spreadsheets/d/1AbCdEfGhIjKlMnOp/edit#gid=0'), '1AbCdEfGhIjKlMnOp');
  assert.equal(idDeCarpeta('https://drive.google.com/drive/u/0/folders/1ZyXwVuTsRqPo?usp=sharing'), '1ZyXwVuTsRqPo');
  assert.equal(citarPestana("Hoja de Ana's"), "'Hoja de Ana''s'");
});

test('Sheets: al leer crea las columnas del robot que falten, al final', async () => {
  const { falso, hoja } = hojaFalsa(BASE);
  const t = await hoja.leer();
  assert.deepEqual(falso.grid[0], ['NOMBRE ARCHIVO', 'ASUNTO', 'ID PLATAFORMA', 'ESTADO ROBOT', 'FECHA SUBIDA']);
  assert.equal(t.filas.length, 3);
  assert.equal(t.filas[0]!.llave, 'ACTA_0001');
  assert.equal(t.filas[0]!.valores['ASUNTO'], 'Primera');
});

test('Sheets: escribe cada ID en la fila de su llave aunque hayan movido filas', async () => {
  const { falso, hoja } = hojaFalsa(BASE);
  await hoja.leer();
  // Alguien ordena la hoja al revés e inserta una fila nueva después de que el robot la leyó.
  const [enc, ...resto] = falso.grid;
  falso.grid = [enc!, ['NUEVA.pdf', 'insertada'], ...resto.reverse()];
  const informe = await hoja.escribir([escritura('ACTA_0001', '501'), escritura('ACTA_0003', '503')]);
  assert.equal(informe.confirmadas.length, 2);
  const fila = (llave: string) => falso.grid.find((f) => f[0] === llave)!;
  assert.equal(fila('ACTA_0001.pdf')[2], '501');
  assert.equal(fila('ACTA_0003.pdf')[2], '503');
  assert.equal(fila('ACTA_0002.pdf')[2] ?? '', '');
  assert.equal(fila('NUEVA.pdf')[2] ?? '', '');
});

test('Sheets: si mueven filas en plena escritura, no se da por buena', async () => {
  const { falso, hoja } = hojaFalsa(BASE);
  await hoja.leer();
  falso.despuesDeEscribir = () => falso.insertarFila(1, ['OTRA.pdf', 'se coló']);
  const informe = await hoja.escribir([escritura('ACTA_0002', '502')]);
  assert.equal(informe.confirmadas.length, 0);
  assert.equal(informe.noConfirmadas.length, 1);
  assert.match(informe.noConfirmadas[0]!.motivo, /movieron filas/);
});

test('Sheets: nunca pisa una fila que ya tiene otro ID', async () => {
  const { falso, hoja } = hojaFalsa(BASE);
  await hoja.leer();
  falso.grid[2]![2] = '999'; // ACTA_0002 ya tiene un ID puesto a mano
  const informe = await hoja.escribir([escritura('ACTA_0002', '502')]);
  assert.equal(informe.noConfirmadas.length, 1);
  assert.match(informe.noConfirmadas[0]!.motivo, /ya tiene otro ID «999»/);
  assert.equal(falso.grid[2]![2], '999');
});

test('Sheets: fila borrada o llave repetida no se escribe', async () => {
  const { falso, hoja } = hojaFalsa(BASE);
  await hoja.leer();
  falso.grid.splice(1, 1); // borran ACTA_0001
  falso.grid.push(['ACTA_0002.PDF', 'copia']);
  const informe = await hoja.escribir([escritura('ACTA_0001', '501'), escritura('ACTA_0002', '502')]);
  assert.deepEqual(informe.noEncontradas, ['ACTA_0001']);
  assert.deepEqual(informe.ambiguas, ['ACTA_0002']);
  assert.equal(informe.confirmadas.length, 0);
});

test('Sheets: ante la cuota de Google (429) espera y reintenta', async () => {
  const { falso, hoja } = hojaFalsa(BASE);
  await hoja.leer();
  falso.cuotasPendientes = 2;
  const informe = await hoja.escribir([escritura('ACTA_0003', '503')]);
  assert.equal(informe.confirmadas.length, 1);
});

test('Sheets: un lote son tres llamadas, no una por fila', async () => {
  const { falso, hoja } = hojaFalsa(BASE);
  await hoja.leer();
  falso.llamadas = [];
  await hoja.escribir([escritura('ACTA_0001', '1'), escritura('ACTA_0002', '2'), escritura('ACTA_0003', '3')]);
  assert.equal(falso.llamadas.length, 3);
});

test('CSV: lee y escribe con «;», BOM, tildes y comillas, ubicando por llave', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'hoja-csv-'));
  try {
    const ruta = join(dir, 'tabla.csv');
    writeFileSync(ruta, '﻿NOMBRE ARCHIVO;ASUNTO\r\nACTA_0001.pdf;"Reunión; acta ""larga"""\r\nACTA_0002.pdf;Otra\r\n', 'utf8');
    const hoja = new HojaCsv(ruta, { filaEncabezado: 1, columnas: COLUMNAS, llave: LLAVE });
    const t = await hoja.leer();
    assert.equal(t.filas[0]!.valores['ASUNTO'], 'Reunión; acta "larga"');
    // Alguien invierte las filas en Excel.
    const texto = readFileSync(ruta, 'utf8').split('\r\n');
    writeFileSync(ruta, [texto[0], texto[2], texto[1], ''].join('\r\n'), 'utf8');
    const informe = await hoja.escribir([escritura('ACTA_0001', '000123')]);
    assert.equal(informe.confirmadas.length, 1);
    const final = readFileSync(ruta, 'utf8');
    assert.ok(final.startsWith('﻿'), 'conserva el BOM para que Excel lea las tildes');
    assert.match(final, /ACTA_0001\.pdf;"Reunión; acta ""larga""";000123;VALIDADO/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('CSV: ida y vuelta sin perder nada', () => {
  const c = [['a', 'b,c', 'd"e'], ['', ' x ', 'línea\nnueva']];
  assert.deepEqual(leerCsv(escribirCsv(c, ','), ','), c);
});
