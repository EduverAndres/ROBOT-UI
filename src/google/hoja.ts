/**
 * Google Sheets como hoja de comparación.
 *
 * Escribir un lote son tres llamadas, no una por fila:
 *   1. releer la columna de llaves para ubicar cada fila POR SU LLAVE;
 *   2. un solo `values:batchUpdate` con todas las celdas (RAW: el ID «000123»
 *      queda como texto, sin perder ceros);
 *   3. releer las columnas y confirmar que cada ID quedó en la fila de su llave.
 */

import { ClienteGoogle } from './cliente.ts';
import {
  columnaALetra, confirmarEscritura, leerTabla, prepararEscritura, ubicarColumnas, ubicarFilas,
  type Cuadricula, type Indices,
} from '../hoja-comun.ts';
import type { OpcionesLlave } from '../emparejar.ts';
import type { ColumnasHoja, Escritura, Hoja, InformeEscritura, TablaHoja } from '../tipos.ts';

const API = 'https://sheets.googleapis.com/v4/spreadsheets';

/** Saca el ID de una hoja de su enlace, o devuelve el texto si ya es un ID. */
export function idDeHoja(texto: string): string {
  const m = /\/spreadsheets\/d\/([A-Za-z0-9_-]{10,})/.exec(texto.trim());
  return m ? m[1]! : texto.trim();
}

/** 'Hoja 1' → «'Hoja 1'» (las comillas simples internas se duplican). */
export function citarPestana(nombre: string): string {
  return `'${nombre.replace(/'/g, "''")}'`;
}

interface ValueRange {
  range?: string;
  values?: string[][];
}

export class HojaGoogle implements Hoja {
  private readonly cliente: ClienteGoogle;
  private readonly id: string;
  private readonly pestana: string;
  private readonly filaEncabezado: number;
  private readonly columnas: ColumnasHoja;
  private readonly op: OpcionesLlave;
  private indices: Indices | null = null;
  private readonly soloLectura: boolean;

  constructor(cliente: ClienteGoogle, opciones: {
    hoja: string; pestana: string; filaEncabezado: number; columnas: ColumnasHoja; llave: OpcionesLlave; soloLectura?: boolean;
  }) {
    this.cliente = cliente;
    this.id = idDeHoja(opciones.hoja);
    this.pestana = opciones.pestana;
    this.filaEncabezado = opciones.filaEncabezado;
    this.columnas = opciones.columnas;
    this.op = opciones.llave;
    this.soloLectura = opciones.soloLectura ?? false;
  }

  describir(): string {
    return `Google Sheets (${this.id}, pestaña «${this.pestana}»)`;
  }

  private rango(a1: string): string {
    return `${citarPestana(this.pestana)}!${a1}`;
  }

  private columnaEntera(col: number): string {
    const l = columnaALetra(col);
    return this.rango(`${l}:${l}`);
  }

  async leer(): Promise<TablaHoja> {
    const datos = await this.cliente.json<ValueRange>(
      'GET',
      `${API}/${this.id}/values/${encodeURIComponent(citarPestana(this.pestana))}?valueRenderOption=FORMATTED_VALUE`,
    );
    const c: Cuadricula = datos.values ?? [];
    const encabezado = c[this.filaEncabezado - 1] ?? [];
    const { indices, nuevas } = ubicarColumnas(encabezado, this.columnas);
    if (nuevas.length > 0 && !this.soloLectura) {
      // Crea al final del encabezado las columnas del robot que falten.
      await this.cliente.json('POST', `${API}/${this.id}/values:batchUpdate`, {
        valueInputOption: 'RAW',
        data: nuevas.map((n) => ({
          range: this.rango(`${columnaALetra(n.indice)}${this.filaEncabezado}`),
          values: [[n.nombre]],
        })),
      });
      for (const n of nuevas) {
        const fila = (c[this.filaEncabezado - 1] ??= []);
        while (fila.length <= n.indice) fila.push('');
        fila[n.indice] = n.nombre;
      }
    }
    this.indices = indices;
    return leerTabla(c, this.filaEncabezado, indices, this.op);
  }

  private async leerColumnas(cols: number[]): Promise<Map<number, string[]>> {
    const p = new URLSearchParams({ valueRenderOption: 'FORMATTED_VALUE', majorDimension: 'COLUMNS' });
    for (const c of cols) p.append('ranges', this.columnaEntera(c));
    const r = await this.cliente.json<{ valueRanges: ValueRange[] }>('GET', `${API}/${this.id}/values:batchGet?${p}`);
    const mapa = new Map<number, string[]>();
    cols.forEach((c, i) => mapa.set(c, r.valueRanges[i]?.values?.[0] ?? []));
    return mapa;
  }

  async escribir(lote: Escritura[]): Promise<InformeEscritura> {
    if (!this.indices) await this.leer();
    const ix = this.indices!;
    if (lote.length === 0) return { confirmadas: [], noEncontradas: [], ambiguas: [], noConfirmadas: [] };

    // 1. ¿Dónde está cada llave ahora, y qué ID tiene esa fila?
    const antes = await this.leerColumnas([ix.llave, ix.id]);
    const ubicaciones = ubicarFilas(antes.get(ix.llave)!, this.filaEncabezado, lote.map((e) => e.llave), this.op);
    const { escribir, informe } = prepararEscritura(lote, ubicaciones, (fila) => antes.get(ix.id)?.[fila - 1] ?? '');

    // 2. Una sola escritura con todas las celdas.
    const data = escribir.flatMap(({ e, fila }) => [
      { range: this.rango(`${columnaALetra(ix.id)}${fila}`), values: [[e.id]] },
      { range: this.rango(`${columnaALetra(ix.estado)}${fila}`), values: [[e.estado]] },
      { range: this.rango(`${columnaALetra(ix.fecha)}${fila}`), values: [[e.fecha]] },
    ]);
    if (data.length === 0) return informe;
    await this.cliente.json('POST', `${API}/${this.id}/values:batchUpdate`, { valueInputOption: 'RAW', data });

    // 3. Releer y confirmar.
    const despues = await this.leerColumnas([ix.llave, ix.id, ix.estado]);
    return confirmarEscritura(escribir, informe, ix, this.op, (fila, col) => despues.get(col)?.[fila - 1] ?? '');
  }
}
