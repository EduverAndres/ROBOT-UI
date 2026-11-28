import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  valorar, pesos, miles, rangoDelCorte, inicioDelDia, bogotaAMs, hhmm, leerFecha,
  ritmoPorMinuto, pesosPorHora, duracion, fechaHora,
} from '../src/conteo.ts';

const TARIFA = { archivosPorBloque: 180, valorPorBloque: 50000 };

test('bloques y pesos en los bordes del bloque', () => {
  const casos: [number, number, number, number][] = [
    // archivos, bloques, resto, valor
    [0, 0, 0, 0],
    [179, 0, 179, 49722],
    [180, 1, 0, 50000],
    [181, 1, 1, 50278],
    [360, 2, 0, 100000],
  ];
  for (const [n, bloques, resto, valor] of casos) {
    const v = valorar(n, TARIFA);
    assert.equal(v.bloques, bloques, `bloques de ${n}`);
    assert.equal(v.resto, resto, `resto de ${n}`);
    assert.equal(v.valor, valor, `valor de ${n}`);
    assert.equal(v.valorCerrado + v.valorEnCurso, v.valor);
  }
});

test('las cifras del tablero de ejemplo cuadran', () => {
  assert.equal(pesos(valorar(412, TARIFA).valor), '$114.444');
  assert.equal(pesos(valorar(612, TARIFA).valor), '$170.000');
  assert.equal(pesos(valorar(2445, TARIFA).valor), '$679.167');
  assert.equal(pesos(valorar(10875, TARIFA).valor), '$3.020.833');
  const corte = valorar(2445, TARIFA);
  assert.equal(corte.bloques, 13);
  assert.equal(corte.resto, 105);
  assert.equal(corte.faltan, 75);
  assert.equal(pesos(Math.round(pesosPorHora(6.4, TARIFA))), '$106.667');
});

test('formato colombiano', () => {
  assert.equal(miles(10875), '10.875');
  assert.equal(miles(999), '999');
  assert.equal(pesos(1250000), '$1.250.000');
  assert.equal(pesos(0), '$0');
});

test('una subida a las 23:59 de Bogotá cuenta para ese día', () => {
  const casiMedianoche = bogotaAMs(2026, 12, 1, 23, 59);
  const medianoche = bogotaAMs(2026, 12, 2, 0, 0);
  assert.equal(inicioDelDia(casiMedianoche), bogotaAMs(2026, 12, 1));
  assert.equal(inicioDelDia(medianoche), bogotaAMs(2026, 12, 2));
  // 23:59 en Bogotá ya es el día siguiente en UTC: no debe confundirse.
  assert.equal(new Date(casiMedianoche).getUTCDate(), 2);
  assert.equal(hhmm(casiMedianoche), '23:59');
});

test('cortes por quincena, mes y desde una fecha', () => {
  const dia10 = bogotaAMs(2026, 12, 10, 12);
  const q1 = rangoDelCorte(dia10, { tipo: 'quincena' });
  assert.equal(q1.desde, bogotaAMs(2026, 12, 1));
  assert.equal(q1.hasta, bogotaAMs(2026, 12, 16));
  assert.equal(q1.etiqueta, '1–15 dic');

  const q2 = rangoDelCorte(bogotaAMs(2026, 12, 20), { tipo: 'quincena' });
  assert.equal(q2.desde, bogotaAMs(2026, 12, 16));
  assert.equal(q2.hasta, bogotaAMs(2027, 1, 1));
  assert.equal(q2.etiqueta, '16–31 dic');

  const feb = rangoDelCorte(bogotaAMs(2027, 2, 20), { tipo: 'quincena' });
  assert.equal(feb.etiqueta, '16–28 feb');

  const mes = rangoDelCorte(dia10, { tipo: 'mes' });
  assert.equal(mes.desde, bogotaAMs(2026, 12, 1));
  assert.equal(mes.hasta, bogotaAMs(2027, 1, 1));

  const desde = rangoDelCorte(dia10, { tipo: 'desde_fecha', desde: '2026-11-20' });
  assert.equal(desde.desde, bogotaAMs(2026, 11, 20));
  assert.equal(desde.etiqueta, 'desde 20 nov');
});

test('fechas mal escritas se rechazan con un mensaje claro', () => {
  assert.throws(() => leerFecha('2026-02-30'), /no existe/);
  assert.throws(() => leerFecha('30/12/2026'), /AAAA-MM-DD/);
});

test('ritmo, duración y fecha', () => {
  assert.equal(ritmoPorMinuto(32, 5 * 60_000), 6.4);
  assert.equal(ritmoPorMinuto(5, 0), 0);
  assert.equal(duracion(8_077_000), '02:14:37');
  assert.equal(fechaHora(bogotaAMs(2026, 12, 1, 9, 5, 3)), '2026-12-01 09:05:03');
});
