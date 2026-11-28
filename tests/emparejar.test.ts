import { test } from 'node:test';
import assert from 'node:assert/strict';
import { emparejar, llaveDeTexto, normalizarTexto, quitarExtension } from '../src/emparejar.ts';
import type { ArchivoFuente, FilaHoja } from '../src/tipos.ts';

const OP = { modo: 'archivo' as const, ignorarExtension: true };

function archivo(ruta: string, extra: Partial<ArchivoFuente> = {}): ArchivoFuente {
  const nombre = ruta.split('/').pop()!;
  return { id: ruta, nombre, ruta, mimeType: 'application/pdf', tamano: 10, md5: 'x', ...extra };
}

function fila(numero: number, texto: string, id = ''): FilaHoja {
  return {
    numero,
    llave: llaveDeTexto(texto, OP),
    llaveOriginal: texto,
    valores: { 'NOMBRE ARCHIVO': texto, 'ID PLATAFORMA': id },
    idExistente: id,
  };
}

test('normaliza mayúsculas, tildes, espacios y barras', () => {
  assert.equal(normalizarTexto('  Acta  de  Reunión\\enero '), 'ACTA DE REUNION/ENERO');
  assert.equal(llaveDeTexto('acta_0101.pdf', OP), 'ACTA_0101');
  assert.equal(llaveDeTexto('CAJA 1/Acta 01.PDF', OP), 'ACTA 01');
  assert.equal(quitarExtension('INFORME.FINAL.PDF'), 'INFORME.FINAL');
  assert.equal(quitarExtension('.oculto'), '.oculto');
  assert.equal(quitarExtension('SIN EXTENSION'), 'SIN EXTENSION');
});

test('cruza fila con archivo y clasifica cada caso sin adivinar', () => {
  const filas = [
    fila(2, 'ACTA_0101.pdf'),
    fila(3, 'Acta_0102'),            // sin extensión en la hoja: igual cruza
    fila(4, 'ACTA_0103.pdf', '88213'), // ya tiene ID
    fila(5, 'NO_EXISTE.pdf'),
    fila(6, 'DOBLE.pdf'),            // dos archivos en el origen
    fila(7, 'REPETIDA.pdf'),
    fila(8, 'repetida.PDF'),         // misma llave que la 7
    fila(9, 'DOC_GOOGLE'),
  ];
  const archivos = [
    archivo('CAJA 1/ACTA_0101.PDF'),
    archivo('CAJA 1/ACTA_0102.pdf'),
    archivo('CAJA 1/ACTA_0103.pdf'),
    archivo('CAJA 1/DOBLE.pdf'),
    archivo('CAJA 2/DOBLE.pdf'),
    archivo('CAJA 2/REPETIDA.pdf'),
    archivo('CAJA 2/DOC_GOOGLE', { mimeType: 'application/vnd.google-apps.document', md5: null }),
    archivo('CAJA 3/SOBRANTE.pdf'),
    archivo('CAJA 3', { mimeType: 'application/vnd.google-apps.folder' }),
  ];
  const r = emparejar(filas, archivos, OP);
  assert.deepEqual(r.listas.map((t) => t.fila.numero), [2, 3]);
  assert.equal(r.listas[0]!.archivo.ruta, 'CAJA 1/ACTA_0101.PDF');
  assert.deepEqual(r.yaSubidas.map((f) => f.numero), [4]);
  assert.deepEqual(r.sinArchivo.map((f) => f.numero), [5]);
  assert.equal(r.duplicadasEnFuente.length, 1);
  assert.equal(r.duplicadasEnFuente[0]!.archivos.length, 2);
  assert.deepEqual(r.repetidasEnHoja.map((g) => g.filas.map((f) => f.numero)), [[7, 8]]);
  assert.deepEqual(r.documentosDeGoogle.map((d) => d.fila.numero), [9]);
  assert.deepEqual(r.sobrantes.map((a) => a.nombre), ['SOBRANTE.pdf']);
});

test('los documentos de Google se suben si se pide exportarlos', () => {
  const r = emparejar(
    [fila(2, 'DOC_GOOGLE')],
    [archivo('DOC_GOOGLE', { mimeType: 'application/vnd.google-apps.document', md5: null })],
    OP,
    { exportarGoogle: true },
  );
  assert.equal(r.listas.length, 1);
});

test('con llave por ruta, carpeta + archivo distinguen los repetidos', () => {
  const op = { modo: 'ruta' as const, ignorarExtension: true };
  const filas: FilaHoja[] = ['CAJA 1/DOBLE.pdf', 'CAJA 2/DOBLE.pdf'].map((t, i) => ({
    numero: i + 2, llave: llaveDeTexto(t, op), llaveOriginal: t, valores: {}, idExistente: '',
  }));
  const r = emparejar(filas, [archivo('CAJA 1/DOBLE.pdf'), archivo('CAJA 2/DOBLE.pdf')], op);
  assert.equal(r.listas.length, 2);
  assert.equal(r.duplicadasEnFuente.length, 0);
});

test('filas vacías no son problema; filas con datos y sin llave sí', () => {
  const vacia: FilaHoja = { numero: 10, llave: '', llaveOriginal: '', valores: { A: '' }, idExistente: '' };
  const sinLlave: FilaHoja = { numero: 11, llave: '', llaveOriginal: '', valores: { ASUNTO: 'algo' }, idExistente: '' };
  const r = emparejar([vacia, sinLlave], [], OP);
  assert.deepEqual(r.llavesVacias.map((f) => f.numero), [11]);
});
