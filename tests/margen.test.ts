import { test } from 'node:test';
import assert from 'node:assert/strict';
import { wilson, dictaminar, muestraNecesaria, porcentaje } from '../src/margen.ts';

test('con 0 errores hacen falta 189 verificaciones para certificar bajo el 2 %', () => {
  assert.equal(muestraNecesaria(0.02), 189);
  assert.ok(wilson(0, 189).superior < 0.02);
  assert.ok(wilson(0, 188).superior >= 0.02);
});

test('y 381 para el 1 %, 73 para el 5 %', () => {
  assert.equal(muestraNecesaria(0.01), 381);
  assert.equal(muestraNecesaria(0.05), 73);
});

test('0 de 189 queda dentro; 0 de 100 sin certeza todavía', () => {
  assert.equal(dictaminar(0, 189, 0.02).dictamen, 'dentro');
  const cien = dictaminar(0, 100, 0.02);
  assert.equal(cien.dictamen, 'sin_certeza');
  assert.equal(cien.faltan, 89);
});

test('muchos errores quedan fuera', () => {
  assert.equal(dictaminar(20, 100, 0.02).dictamen, 'fuera');
});

test('sin verificaciones no hay dictamen', () => {
  const d = dictaminar(0, 0, 0.02);
  assert.equal(d.dictamen, 'sin_muestra');
  assert.equal(d.faltan, 189);
});

test('14 de 14 bien: el error puede llegar al 21,5 %', () => {
  assert.equal(porcentaje(wilson(0, 14).superior), '21,5 %');
});
