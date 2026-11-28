import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { leerConfig } from '../src/config.ts';

const EJEMPLO = readFileSync(join(import.meta.dirname, '..', 'robot.toml.ejemplo'), 'utf8');

test('el robot.toml de ejemplo se lee sin problemas', () => {
  const c = leerConfig(EJEMPLO, 'C:/robot/robot.toml');
  assert.equal(c.tarifa.archivosPorBloque, 180);
  assert.equal(c.tarifa.valorPorBloque, 50000);
  assert.equal(c.corte.tipo, 'quincena');
  assert.equal(c.hoja.columnas.llave, 'NOMBRE ARCHIVO');
  assert.deepEqual(c.hoja.llave, { modo: 'archivo', ignorarExtension: true });
  assert.equal(c.directo.porSesion, 4);
  assert.match(c.datos, /RobotSubidas$/);
});

test('los errores se explican en español, todos juntos', () => {
  const malo = EJEMPLO
    .replace('archivos_por_bloque = 180', 'archivos_por_bloque = "180"')
    .replace('modo = "auto"', 'modo = "rapido"')
    .replace('minimo = 2                     # modo ventanas', 'minimo = 20 # modo ventanas')
    .replace('tipo = "quincena"', 'tipo = "desde_fecha"');
  assert.throws(() => leerConfig(malo, 'C:/robot/robot.toml'), (e: Error) => {
    assert.match(e.message, /\[tarifa\] archivos_por_bloque debe ser un número/);
    assert.match(e.message, /\[plataforma\] modo debe ser "auto" o "directo" o "ventanas"/);
    assert.match(e.message, /\[ventanas\] minimo no puede ser mayor que maximo/);
    assert.match(e.message, /\[corte\] desde: con tipo = "desde_fecha" hace falta la fecha/);
    return true;
  });
});

test('las rutas relativas se leen desde la carpeta del robot.toml', () => {
  const c = leerConfig('[robot]\ndatos = "datos"\n[origen]\ntipo = "carpeta"\ncarpeta = "drive"\n[hoja]\ntipo = "csv"\nhoja = "tabla.csv"\n[plataforma]\nreceta = "falsa"\n', 'C:/trabajo/robot.toml');
  assert.equal(c.datos.replace(/\\/g, '/'), 'C:/trabajo/datos');
  assert.equal(c.origen.carpeta.replace(/\\/g, '/'), 'C:/trabajo/drive');
  assert.equal(c.hoja.hoja.replace(/\\/g, '/'), 'C:/trabajo/tabla.csv');
});
