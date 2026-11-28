/**
 * Monta el robot completo para las pruebas: plataforma falsa, carpeta con
 * archivos, hoja de Google falsa, bitácora, auditor, sesiones y orquestador.
 */

import { mkdtempSync, rmSync, writeFileSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PlataformaFalsa, type OpcionesFalsa } from '../../src/demo/plataforma-falsa.ts';
import { FuenteCarpeta } from '../../src/fuentes/carpeta.ts';
import { ClienteGoogle } from '../../src/google/cliente.ts';
import { HojaGoogle } from '../../src/google/hoja.ts';
import { Bitacora } from '../../src/bitacora.ts';
import { Auditor } from '../../src/auditor.ts';
import { GrupoDirectoAuto } from '../../src/sesiones.ts';
import { Orquestador, preparar, type OpcionesOrquestador } from '../../src/orquestador.ts';
import { MedidorPc } from '../../src/recursos.ts';
import recetaModerna from '../../src/plataformas/falsa.ts';
import recetaClasica from '../../src/plataformas/falsa-clasica.ts';
import { SheetsFalso } from './sheets-falso.ts';
import type { FuenteDeArchivos } from '../../src/tipos.ts';

export const COLUMNAS = { llave: 'NOMBRE ARCHIVO', id: 'ID PLATAFORMA', estado: 'ESTADO ROBOT', fecha: 'FECHA SUBIDA' };
export const LLAVE = { modo: 'archivo' as const, ignorarExtension: true };

export interface OpcionesMontaje {
  archivos?: number;
  sesiones?: number;
  porSesion?: number;
  plataforma?: Partial<OpcionesFalsa>;
  orquestador?: Partial<OpcionesOrquestador>;
  alarmaDeFallas?: number;
  /** Para reusar la misma bitácora, carpeta y hoja entre dos corridas. */
  anterior?: Montaje;
  fuente?: (f: FuenteDeArchivos) => FuenteDeArchivos;
}

export interface Montaje {
  dir: string;
  plataforma: PlataformaFalsa;
  sheets: SheetsFalso;
  hoja: HojaGoogle;
  fuente: FuenteDeArchivos;
  bitacora: Bitacora;
  auditor: Auditor;
  grupo: GrupoDirectoAuto;
  orquestador: Orquestador;
  rutaBitacora: string;
  cerrar(): Promise<void>;
}

export function nombreArchivo(i: number): string {
  return `ACTA_${String(i).padStart(4, '0')}.pdf`;
}

export async function montar(o: OpcionesMontaje = {}): Promise<Montaje> {
  const n = o.archivos ?? 20;
  const a = o.anterior;
  const dir = a?.dir ?? mkdtempSync(join(tmpdir(), 'robot-'));
  const plataforma = a?.plataforma ?? new PlataformaFalsa({ latenciaMs: [1, 6], ...o.plataforma });
  if (!a) await plataforma.iniciar();
  else Object.assign(plataforma.opciones, o.plataforma ?? {});

  const carpeta = join(dir, 'drive');
  if (!a) {
    mkdirSync(join(carpeta, 'CAJA 1'), { recursive: true });
    for (let i = 1; i <= n; i++) writeFileSync(join(carpeta, 'CAJA 1', nombreArchivo(i)), `%PDF-1.4 documento ${i} ${'x'.repeat(i % 50)}`);
  }
  const sheets = a?.sheets ?? new SheetsFalso([
    ['NOMBRE ARCHIVO', 'ASUNTO'],
    ...Array.from({ length: n }, (_, i) => [nombreArchivo(i + 1), `Asunto del acta ${i + 1}`]),
  ]);
  const hoja = new HojaGoogle(new ClienteGoogle(async () => 'token', sheets.fetch), {
    hoja: '1HojaDePruebaAbc', pestana: 'Hoja 1', filaEncabezado: 1, columnas: COLUMNAS, llave: LLAVE,
  });
  const base = new FuenteCarpeta(carpeta);
  const fuente = o.fuente ? o.fuente(base) : base;
  const rutaBitacora = a?.rutaBitacora ?? join(dir, 'bitacora.sqlite');
  if (a) a.bitacora.cerrar();
  const bitacora = new Bitacora(rutaBitacora, 'hoja#prueba', 'falsa');
  const receta = plataforma.opciones.variante === 'clasica'
    ? recetaClasica({ url: plataforma.url })
    : recetaModerna({ url: plataforma.url });
  const auditor = new Auditor(receta, bitacora, {
    margenDeError: 0.02, muestraPorBloque: 5, muestraDeCierre: 100, alarmaDeFallas: o.alarmaDeFallas ?? 0.05,
  });
  const grupo = new GrupoDirectoAuto(receta, o.porSesion ?? 2, async () => ({ sid: plataforma.iniciarSesion() }));
  await grupo.abrir(o.sesiones ?? 3);
  const orquestador = new Orquestador(
    { hoja, fuente, bitacora, auditor, receta, grupo, medidor: new MedidorPc() },
    {
      minimo: 2,
      maximo: 12,
      descargasSimultaneas: 4,
      tarifa: { archivosPorBloque: 180, valorPorBloque: 50000 },
      corte: { tipo: 'quincena' },
      cpuMaxima: 101,
      memoriaMinimaMb: 0,
      carpetaCache: join(dir, 'cache'),
      carpetaEvidencias: join(dir, 'evidencias'),
      intervaloReguladorMs: 300,
      intervaloEscrituraMs: 100,
      intervaloAuditoriaMs: 2_000,
      esperasVerificacionMs: [0, 20, 50],
      esperasBusquedaMs: [10, 30],
      silencioso: true,
      ...o.orquestador,
    },
  );
  return {
    dir, plataforma, sheets, hoja, fuente, bitacora, auditor, grupo, orquestador, rutaBitacora,
    async cerrar() {
      bitacora.cerrar();
      await plataforma.detener();
      rmSync(dir, { recursive: true, force: true });
    },
  };
}

export async function correr(m: Montaje) {
  const prep = await preparar(m.hoja, m.fuente, m.bitacora, LLAVE, false);
  return { prep, resumen: await m.orquestador.correr(prep) };
}

/** Filas de la hoja falsa como objetos. */
export function filas(m: Montaje): { nombre: string; id: string; estado: string }[] {
  const [enc, ...resto] = m.sheets.grid;
  const i = (h: string) => enc!.indexOf(h);
  return resto.map((f) => ({ nombre: f[i('NOMBRE ARCHIVO')] ?? '', id: f[i('ID PLATAFORMA')] ?? '', estado: f[i('ESTADO ROBOT')] ?? '' }));
}

/** Cada ID de la hoja es, en la plataforma, del archivo de su fila. */
export function idsCorrectos(m: Montaje): { bien: number; mal: string[] } {
  const porId = new Map(m.plataforma.documentos.map((d) => [d.id, d.nombre]));
  const mal: string[] = [];
  let bien = 0;
  for (const f of filas(m)) {
    if (!f.id) continue;
    if (porId.get(f.id) === f.nombre) bien++;
    else mal.push(`${f.nombre} tiene ${f.id}, que es de ${porId.get(f.id) ?? 'nadie'}`);
  }
  return { bien, mal };
}
