import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Bitacora, IdRepetidoError, TransicionInvalidaError, firmaDeEscritura } from '../src/bitacora.ts';
import type { Tarea } from '../src/tipos.ts';

function tarea(n: number): Tarea {
  const nombre = `ACTA_${String(n).padStart(4, '0')}.PDF`;
  return {
    llave: nombre.replace('.PDF', ''),
    fila: { numero: n + 1, llave: nombre.replace('.PDF', ''), llaveOriginal: nombre, valores: {}, idExistente: '' },
    archivo: { id: `drive-${n}`, nombre, ruta: nombre, mimeType: 'application/pdf', tamano: 100, md5: 'abc' },
  };
}

test('el recorrido normal de un archivo', () => {
  const b = new Bitacora(':memory:', 'hoja#A', 'falsa');
  assert.equal(b.registrar([tarea(1), tarea(2)]), 2);
  assert.equal(b.registrar([tarea(1), tarea(2), tarea(3)]), 1, 'las conocidas no se duplican');
  b.marcarDescargado('ACTA_0001', 'C:/cache/a.pdf');
  b.marcarSubiendo('ACTA_0001', 'V1');
  b.marcarSubido('ACTA_0001', '88213', 'ACTA_0001.PDF');
  b.marcarValidado('ACTA_0001');
  const r = b.obtener('ACTA_0001')!;
  assert.equal(r.estado, 'VALIDADO');
  assert.equal(r.idPlataforma, '88213');
  assert.equal(r.intentos, 1);
  assert.equal(r.sesion, 'V1');
  assert.deepEqual(b.resumen(), { PENDIENTE: 2, DESCARGADO: 0, SUBIENDO: 0, SUBIDO: 0, VALIDADO: 1, REVISAR: 0, ERROR: 0 });
});

test('un ID que ya tiene otro archivo no se acepta y no cambia nada', () => {
  const b = new Bitacora(':memory:', 'hoja#A', 'falsa');
  b.registrar([tarea(1), tarea(2)]);
  for (const l of ['ACTA_0001', 'ACTA_0002']) b.marcarSubiendo(l, 'V1');
  b.marcarSubido('ACTA_0001', '500');
  assert.throws(() => b.marcarSubido('ACTA_0002', '500'), IdRepetidoError);
  assert.equal(b.obtener('ACTA_0002')!.estado, 'SUBIENDO');
});

test('no se puede saltar estados', () => {
  const b = new Bitacora(':memory:', 'hoja#A', 'falsa');
  b.registrar([tarea(1)]);
  assert.throws(() => b.marcarSubido('ACTA_0001', '1'), TransicionInvalidaError);
  assert.throws(() => b.marcarValidado('ACTA_0001'), TransicionInvalidaError);
});

test('al retomar, lo que estaba subiendo queda a la vista y no vuelve solo a la cola', () => {
  const dir = mkdtempSync(join(tmpdir(), 'bitacora-'));
  try {
    const ruta = join(dir, 'b.sqlite');
    const b1 = new Bitacora(ruta, 'hoja#A', 'falsa');
    b1.registrar([tarea(1), tarea(2)]);
    b1.marcarSubiendo('ACTA_0001', 'V1');
    b1.cerrar(); // «se fue la luz»
    const b2 = new Bitacora(ruta, 'hoja#A', 'falsa');
    assert.deepEqual(b2.porEstado(['SUBIENDO']).map((r) => r.llave), ['ACTA_0001']);
    b2.marcarRevisar('ACTA_0001', 'se cortó mientras subía', true);
    assert.equal(b2.reintentarSeguros(), 0, 'lo que pudo llegar a la plataforma no se reintenta');
    b2.cerrar();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('lo atajado antes de enviar y los errores sí se pueden reintentar', () => {
  const b = new Bitacora(':memory:', 'hoja#A', 'falsa');
  b.registrar([tarea(1), tarea(2)]);
  b.marcarRevisar('ACTA_0001', 'campo distinto a la hoja', false);
  b.marcarError('ACTA_0002', 'formato no permitido');
  assert.equal(b.reintentarSeguros(), 2);
  assert.equal(b.obtener('ACTA_0001')!.estado, 'PENDIENTE');
});

test('pendientes de escribir: se reescribe si cambia el estado', () => {
  const b = new Bitacora(':memory:', 'hoja#A', 'falsa');
  b.registrar([tarea(1)]);
  b.marcarSubiendo('ACTA_0001', 'V1');
  b.marcarSubido('ACTA_0001', '7');
  assert.equal(b.pendientesDeEscribir().length, 1);
  b.marcarEscrito('ACTA_0001', firmaDeEscritura(b.obtener('ACTA_0001')!));
  assert.equal(b.pendientesDeEscribir().length, 0);
  b.marcarValidado('ACTA_0001');
  assert.equal(b.pendientesDeEscribir().length, 1, 'VALIDADO se escribe encima de SUBIDO');
});

test('el conteo solo suma lo cobrable dentro del rango', () => {
  let reloj = 1_000;
  const b = new Bitacora(':memory:', 'hoja#A', 'falsa', () => reloj);
  b.registrar([tarea(1), tarea(2), tarea(3), tarea(4)]);
  for (const [i, l] of ['ACTA_0001', 'ACTA_0002', 'ACTA_0003'].entries()) {
    reloj = 1_000 + i * 1_000;
    b.marcarSubiendo(l, 'V1');
    b.marcarSubido(l, `id-${i}`);
  }
  b.marcarRevisar('ACTA_0003', 'no cuadró', true);
  b.marcarError('ACTA_0004', 'rechazado');
  assert.equal(b.contarSubidos(0, 10_000), 2, 'REVISAR y ERROR no suman');
  assert.equal(b.contarSubidos(1_500, 10_000), 1);
  // Otro trabajo (otra hoja) también suma al total de dinero.
  const otra = new Bitacora(':memory:', 'hoja#B', 'falsa');
  assert.equal(otra.contarSubidos(0, 10), 0);
});
