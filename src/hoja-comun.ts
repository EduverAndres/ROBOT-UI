/**
 * Lo común a cualquier hoja (Google Sheets o CSV), sobre una cuadrícula de texto.
 * Funciones puras.
 *
 * Regla: una fila se ubica por su LLAVE, nunca por su número. Si alguien ordena,
 * inserta o borra filas mientras el robot corre, el ID no cae en otra fila.
 */

import { llaveDeTexto, normalizarTexto, type OpcionesLlave } from './emparejar.ts';
import type { ColumnasHoja, Escritura, FilaHoja, InformeEscritura, TablaHoja } from './tipos.ts';

export type Cuadricula = string[][];

export interface Indices {
  llave: number;
  id: number;
  estado: number;
  fecha: number;
}

/** 0 → A, 25 → Z, 26 → AA. */
export function columnaALetra(indice: number): string {
  let n = indice + 1;
  let s = '';
  while (n > 0) {
    const r = (n - 1) % 26;
    s = String.fromCharCode(65 + r) + s;
    n = Math.floor((n - 1) / 26);
  }
  return s;
}

export function celda(c: Cuadricula, fila: number, col: number): string {
  return (c[fila]?.[col] ?? '').toString();
}

/**
 * Ubica las columnas del robot en el encabezado. Las que faltan (ID, estado,
 * fecha) se proponen al final del encabezado; la de la llave tiene que existir.
 */
export function ubicarColumnas(
  encabezado: string[],
  columnas: ColumnasHoja,
): { indices: Indices; nuevas: { indice: number; nombre: string }[] } {
  const normal = encabezado.map((h) => normalizarTexto(h ?? ''));
  const buscar = (nombre: string) => normal.indexOf(normalizarTexto(nombre));
  const llave = buscar(columnas.llave);
  if (llave < 0) {
    const vistos = encabezado.filter((h) => h?.trim()).join(' · ') || '(vacío)';
    throw new Error(`La hoja no tiene la columna «${columnas.llave}». Encabezados que veo: ${vistos}.`);
  }
  let siguiente = Math.max(encabezado.length, ...normal.map((h, i) => (h ? i + 1 : 0)));
  const nuevas: { indice: number; nombre: string }[] = [];
  const asegurar = (nombre: string): number => {
    const i = buscar(nombre);
    if (i >= 0) return i;
    nuevas.push({ indice: siguiente, nombre });
    return siguiente++;
  };
  return {
    indices: { llave, id: asegurar(columnas.id), estado: asegurar(columnas.estado), fecha: asegurar(columnas.fecha) },
    nuevas,
  };
}

/** Cuadrícula → tabla. `filaEncabezado` es 1 para la primera fila. */
export function leerTabla(c: Cuadricula, filaEncabezado: number, indices: Indices, op: OpcionesLlave): TablaHoja {
  const h = filaEncabezado - 1;
  const encabezados = (c[h] ?? []).map((x) => (x ?? '').toString().trim());
  const filas: FilaHoja[] = [];
  for (let i = h + 1; i < c.length; i++) {
    const valores: Record<string, string> = {};
    encabezados.forEach((nombre, j) => {
      if (nombre) valores[nombre] = celda(c, i, j).trim();
    });
    const llaveOriginal = celda(c, i, indices.llave).trim();
    filas.push({
      numero: i + 1,
      llave: llaveOriginal ? llaveDeTexto(llaveOriginal, op) : '',
      llaveOriginal,
      valores,
      idExistente: celda(c, i, indices.id).trim(),
    });
  }
  return { encabezados, filas };
}

export type Ubicacion = { fila: number } | 'noEncontrada' | 'ambigua';

/**
 * Para cada llave del lote, en qué fila está AHORA (número de fila, 1 = primera).
 * `columnaLlave` es la columna de llaves leída de la hoja, desde la primera fila.
 */
export function ubicarFilas(columnaLlave: string[], filaEncabezado: number, llaves: string[], op: OpcionesLlave): Map<string, Ubicacion> {
  const vistas = new Map<string, number[]>();
  for (let i = filaEncabezado; i < columnaLlave.length; i++) {
    const texto = (columnaLlave[i] ?? '').toString().trim();
    if (!texto) continue;
    const llave = llaveDeTexto(texto, op);
    const lista = vistas.get(llave);
    if (lista) lista.push(i + 1);
    else vistas.set(llave, [i + 1]);
  }
  const r = new Map<string, Ubicacion>();
  for (const llave of llaves) {
    const filas = vistas.get(llave) ?? [];
    r.set(llave, filas.length === 0 ? 'noEncontrada' : filas.length > 1 ? 'ambigua' : { fila: filas[0]! });
  }
  return r;
}

/**
 * Decide qué se escribe y dónde. Nunca se pisa una celda de ID que ya tiene
 * OTRO ID: eso es una fila trabajada a mano o una fila movida, y se informa.
 * `idActual(fila)` es lo que hay ahora en la columna del ID.
 */
export function prepararEscritura(
  lote: Escritura[],
  ubicaciones: Map<string, Ubicacion>,
  idActual: (fila: number) => string,
): { escribir: { e: Escritura; fila: number }[]; informe: InformeEscritura } {
  const informe: InformeEscritura = { confirmadas: [], noEncontradas: [], ambiguas: [], noConfirmadas: [] };
  const escribir: { e: Escritura; fila: number }[] = [];
  for (const e of lote) {
    const u = ubicaciones.get(e.llave);
    if (u === 'noEncontrada' || u === undefined) informe.noEncontradas.push(e.llave);
    else if (u === 'ambigua') informe.ambiguas.push(e.llave);
    else {
      const hay = idActual(u.fila).trim();
      if (hay && hay !== e.id) {
        informe.noConfirmadas.push({ llave: e.llave, motivo: `la fila ${u.fila} ya tiene otro ID «${hay}»: no se pisó` });
      } else {
        escribir.push({ e, fila: u.fila });
      }
    }
  }
  return { escribir, informe };
}

/**
 * Compara lo releído con lo escrito y completa el informe.
 * `leer(fila, col)` devuelve lo que hay ahora en la hoja.
 */
export function confirmarEscritura(
  escritas: { e: Escritura; fila: number }[],
  informe: InformeEscritura,
  indices: Indices,
  op: OpcionesLlave,
  leer: (fila: number, col: number) => string,
): InformeEscritura {
  for (const { e, fila } of escritas) {
    const u = { fila };
    const llaveAhora = llaveDeTexto(leer(u.fila, indices.llave), op);
    const id = leer(u.fila, indices.id).trim();
    const estado = leer(u.fila, indices.estado).trim();
    if (llaveAhora !== e.llave) {
      informe.noConfirmadas.push({
        llave: e.llave,
        motivo: `movieron filas mientras se escribía: la fila ${u.fila} ahora es de «${llaveAhora}» y quedó con el ID ${e.id}; revísala`,
      });
    } else if (id !== e.id) {
      informe.noConfirmadas.push({ llave: e.llave, motivo: `al releer, el ID dice «${id}» y se escribió «${e.id}»` });
    } else if (estado !== e.estado) {
      informe.noConfirmadas.push({ llave: e.llave, motivo: `al releer, el estado dice «${estado}»` });
    } else {
      informe.confirmadas.push({ llave: e.llave, fila: u.fila });
    }
  }
  return informe;
}
