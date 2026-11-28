/**
 * Un CSV como hoja de comparación (pruebas, demostración o trabajo sin Google).
 * Mismas reglas que la de Google: ubica por llave, no pisa otro ID, relee y
 * confirma. Guarda entero o nada (temporal + rename) y, si Excel tiene el
 * archivo abierto, espera un poco y luego avisa con claridad.
 */

import { readFile, writeFile, rename, unlink } from 'node:fs/promises';
import { confirmarEscritura, leerTabla, prepararEscritura, ubicarColumnas, ubicarFilas, type Cuadricula, type Indices } from '../hoja-comun.ts';
import { esperar } from '../reintentos.ts';
import type { OpcionesLlave } from '../emparejar.ts';
import type { ColumnasHoja, Escritura, Hoja, InformeEscritura, TablaHoja } from '../tipos.ts';

export function detectarSeparador(primeraLinea: string): string {
  const cuenta = (c: string) => primeraLinea.split(c).length - 1;
  const opciones = [';', ',', '\t'].map((c) => [c, cuenta(c)] as const).sort((a, b) => b[1] - a[1]);
  return opciones[0]![1] > 0 ? opciones[0]![0] : ',';
}

export function leerCsv(texto: string, sep: string): Cuadricula {
  const filas: Cuadricula = [];
  let fila: string[] = [];
  let campo = '';
  let comillas = false;
  for (let i = 0; i < texto.length; i++) {
    const c = texto[i]!;
    if (comillas) {
      if (c === '"') {
        if (texto[i + 1] === '"') {
          campo += '"';
          i++;
        } else comillas = false;
      } else campo += c;
    } else if (c === '"') comillas = true;
    else if (c === sep) {
      fila.push(campo);
      campo = '';
    } else if (c === '\n' || c === '\r') {
      if (c === '\r' && texto[i + 1] === '\n') i++;
      fila.push(campo);
      filas.push(fila);
      fila = [];
      campo = '';
    } else campo += c;
  }
  if (campo !== '' || fila.length > 0) {
    fila.push(campo);
    filas.push(fila);
  }
  return filas;
}

export function escribirCsv(c: Cuadricula, sep: string): string {
  const citar = (v: string) =>
    /["\r\n]/.test(v) || v.includes(sep) || v !== v.trim() ? `"${v.replace(/"/g, '""')}"` : v;
  return c.map((f) => f.map((v) => citar(v ?? '')).join(sep)).join('\r\n') + '\r\n';
}

const BOM = '﻿';

export class HojaCsv implements Hoja {
  private readonly ruta: string;
  private readonly filaEncabezado: number;
  private readonly columnas: ColumnasHoja;
  private readonly op: OpcionesLlave;
  private indices: Indices | null = null;
  private readonly soloLectura: boolean;

  constructor(ruta: string, o: { filaEncabezado: number; columnas: ColumnasHoja; llave: OpcionesLlave; soloLectura?: boolean }) {
    this.ruta = ruta;
    this.filaEncabezado = o.filaEncabezado;
    this.columnas = o.columnas;
    this.op = o.llave;
    this.soloLectura = o.soloLectura ?? false;
  }

  describir(): string {
    return `CSV ${this.ruta}`;
  }

  private async cargar(): Promise<{ c: Cuadricula; sep: string; bom: boolean }> {
    let texto = await readFile(this.ruta, 'utf8');
    const bom = texto.startsWith(BOM);
    if (bom) texto = texto.slice(1);
    const sep = detectarSeparador(texto.split(/\r?\n/, 1)[0] ?? '');
    return { c: leerCsv(texto, sep), sep, bom };
  }

  private async guardar(c: Cuadricula, sep: string, bom: boolean): Promise<void> {
    const temporal = `${this.ruta}.${process.pid}.tmp`;
    await writeFile(temporal, (bom ? BOM : '') + escribirCsv(c, sep), 'utf8');
    for (let intento = 1; ; intento++) {
      try {
        await rename(temporal, this.ruta);
        return;
      } catch (e) {
        const codigo = (e as { code?: string }).code;
        if ((codigo === 'EBUSY' || codigo === 'EPERM' || codigo === 'EACCES') && intento < 20) {
          await esperar(500);
          continue;
        }
        await unlink(temporal).catch(() => undefined);
        if (codigo === 'EBUSY' || codigo === 'EPERM' || codigo === 'EACCES') {
          throw new Error(`No se puede escribir ${this.ruta}: está abierto en otro programa. Ciérralo en Excel.`);
        }
        throw e;
      }
    }
  }

  async leer(): Promise<TablaHoja> {
    const { c, sep, bom } = await this.cargar();
    const encabezado = c[this.filaEncabezado - 1] ?? [];
    const { indices, nuevas } = ubicarColumnas(encabezado, this.columnas);
    if (nuevas.length > 0 && !this.soloLectura) {
      const fila = (c[this.filaEncabezado - 1] ??= []);
      for (const n of nuevas) {
        while (fila.length <= n.indice) fila.push('');
        fila[n.indice] = n.nombre;
      }
      await this.guardar(c, sep, bom);
    }
    this.indices = indices;
    return leerTabla(c, this.filaEncabezado, indices, this.op);
  }

  async escribir(lote: Escritura[]): Promise<InformeEscritura> {
    if (!this.indices) await this.leer();
    const ix = this.indices!;
    const { c, sep, bom } = await this.cargar();
    const ubicaciones = ubicarFilas(c.map((f) => f[ix.llave] ?? ''), this.filaEncabezado, lote.map((e) => e.llave), this.op);
    const { escribir, informe } = prepararEscritura(lote, ubicaciones, (fila) => c[fila - 1]?.[ix.id] ?? '');
    if (escribir.length === 0) return informe;
    for (const { e, fila } of escribir) {
      const f = c[fila - 1]!;
      while (f.length <= Math.max(ix.id, ix.estado, ix.fecha)) f.push('');
      f[ix.id] = e.id;
      f[ix.estado] = e.estado;
      f[ix.fecha] = e.fecha;
    }
    await this.guardar(c, sep, bom);
    const releida = (await this.cargar()).c;
    return confirmarEscritura(escribir, informe, ix, this.op, (fila, col) => releida[fila - 1]?.[col] ?? '');
  }
}
