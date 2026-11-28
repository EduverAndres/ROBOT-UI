/**
 * Informes en CSV para Excel (separados por «;», con BOM para que se vean las tildes):
 * - el de cada corrida: cada fila con su estado, su ID y el motivo de cada error;
 * - el de `robot cuenta`: lo subido en un periodo, como soporte para cobrar.
 */

import { mkdir, writeFile, rename } from 'node:fs/promises';
import { join } from 'node:path';
import { escribirCsv } from './fuentes/hoja-csv.ts';
import { fechaHora, miles, pesos, valorar, type Tarifa } from './conteo.ts';
import type { Registro } from './bitacora.ts';

async function guardar(ruta: string, filas: string[][]): Promise<void> {
  const temporal = `${ruta}.${process.pid}.tmp`;
  await writeFile(temporal, '﻿' + escribirCsv(filas, ';'), 'utf8');
  await rename(temporal, ruta);
}

function marca(ms: number): string {
  return fechaHora(ms).replace(' ', '_').replace(/:/g, '');
}

const f = (ms: number | null) => (ms ? fechaHora(ms) : '');

export async function escribirInforme(registros: Registro[], carpeta: string, ahora = Date.now()): Promise<string> {
  await mkdir(carpeta, { recursive: true });
  const ruta = join(carpeta, `informe-${marca(ahora)}.csv`);
  await guardar(ruta, [
    ['FILA', 'ARCHIVO', 'RUTA EN EL ORIGEN', 'ESTADO', 'ID PLATAFORMA', 'MOTIVO', 'SUBIDO', 'VALIDADO', 'SESIÓN', 'INTENTOS', 'COBRA'],
    ...registros.map((r) => [
      String(r.fila), r.nombre, r.ruta, r.estado, r.idPlataforma ?? '', r.motivo ?? '',
      f(r.subidoEn), f(r.validadoEn), r.sesion ?? '', String(r.intentos),
      (r.estado === 'SUBIDO' || r.estado === 'VALIDADO') && r.cobrable ? 'SÍ' : 'NO',
    ]),
  ]);
  return ruta;
}

export async function escribirCuenta(
  registros: Registro[],
  carpeta: string,
  desde: string,
  hasta: string,
  tarifa: Tarifa,
): Promise<string> {
  await mkdir(carpeta, { recursive: true });
  const ruta = join(carpeta, `cuenta-${desde}-a-${hasta}.csv`);
  const v = valorar(registros.length, tarifa);
  await guardar(ruta, [
    ['PERIODO', `${desde} a ${hasta}`],
    ['ARCHIVOS SUBIDOS', miles(v.archivos)],
    ['BLOQUES COMPLETOS', `${v.bloques} de ${tarifa.archivosPorBloque}`],
    ['VALOR', pesos(v.valor)],
    [],
    ['#', 'SUBIDO', 'ARCHIVO', 'ID PLATAFORMA', 'ESTADO', 'HOJA'],
    ...registros.map((r, i) => [String(i + 1), f(r.subidoEn), r.nombre, r.idPlataforma ?? '', r.estado, r.trabajo]),
  ]);
  return ruta;
}
