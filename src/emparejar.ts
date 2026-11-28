/**
 * Cruzar la hoja con el origen. Funciones puras: ni red ni disco.
 *
 * La regla de oro es no adivinar: si una llave está vacía, repetida en la hoja
 * o le corresponden dos archivos, esa fila no se sube y sale en el resumen.
 */

import type { ArchivoFuente, FilaHoja, Tarea } from './tipos.ts';

export interface OpcionesLlave {
  /** «archivo»: la llave es el nombre del archivo. «ruta»: carpeta + archivo. */
  modo: 'archivo' | 'ruta';
  ignorarExtension: boolean;
}

const MIME_CARPETA = 'application/vnd.google-apps.folder';
const PREFIJO_GOOGLE = 'application/vnd.google-apps.';

/** Mayúsculas, sin tildes, espacios colapsados y barras uniformes. */
export function normalizarTexto(texto: string): string {
  return texto
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/\\/g, '/')
    .replace(/\s+/g, ' ')
    .replace(/\s*\/\s*/g, '/')
    .trim()
    .toUpperCase();
}

export function quitarExtension(nombre: string): string {
  const punto = nombre.lastIndexOf('.');
  const barra = nombre.lastIndexOf('/');
  // «.PDF» solo es extensión si va después de la última barra y no es todo el nombre.
  if (punto <= barra + 1) return nombre;
  const ext = nombre.slice(punto + 1);
  if (!/^[A-Za-z0-9]{1,5}$/.test(ext)) return nombre;
  return nombre.slice(0, punto);
}

/** Llave de lo que está escrito en una celda de la hoja. */
export function llaveDeTexto(texto: string, op: OpcionesLlave): string {
  let t = normalizarTexto(texto).replace(/^\/+|\/+$/g, '');
  if (op.modo === 'archivo') {
    // Si en la celda escribieron una ruta, cuenta el nombre del archivo.
    const partes = t.split('/');
    t = partes[partes.length - 1] ?? '';
  }
  if (op.ignorarExtension) t = quitarExtension(t);
  return t.trim();
}

export function llaveDeArchivo(archivo: ArchivoFuente, op: OpcionesLlave): string {
  return llaveDeTexto(op.modo === 'archivo' ? archivo.nombre : archivo.ruta, op);
}

export function esDocumentoDeGoogle(archivo: ArchivoFuente): boolean {
  return archivo.mimeType.startsWith(PREFIJO_GOOGLE) && archivo.mimeType !== MIME_CARPETA;
}

export interface ResultadoEmparejar {
  /** Filas con un único archivo: listas para subir. */
  listas: Tarea[];
  /** La fila ya tiene ID: no se toca. */
  yaSubidas: FilaHoja[];
  sinArchivo: FilaHoja[];
  /** La llave corresponde a más de un archivo en el origen. */
  duplicadasEnFuente: { fila: FilaHoja; archivos: ArchivoFuente[] }[];
  /** La misma llave en varias filas de la hoja. */
  repetidasEnHoja: { llave: string; filas: FilaHoja[] }[];
  llavesVacias: FilaHoja[];
  /** Documentos nativos de Google (Docs, Sheets…): no son un archivo que subir. */
  documentosDeGoogle: { fila: FilaHoja; archivo: ArchivoFuente }[];
  /** Archivos del origen que ninguna fila nombra. */
  sobrantes: ArchivoFuente[];
}

export function emparejar(
  filas: FilaHoja[],
  archivos: ArchivoFuente[],
  op: OpcionesLlave,
  opciones: { exportarGoogle?: boolean } = {},
): ResultadoEmparejar {
  const r: ResultadoEmparejar = {
    listas: [],
    yaSubidas: [],
    sinArchivo: [],
    duplicadasEnFuente: [],
    repetidasEnHoja: [],
    llavesVacias: [],
    documentosDeGoogle: [],
    sobrantes: [],
  };

  const porLlave = new Map<string, ArchivoFuente[]>();
  for (const a of archivos) {
    if (a.mimeType === MIME_CARPETA) continue;
    const llave = llaveDeArchivo(a, op);
    if (!llave) continue;
    const lista = porLlave.get(llave);
    if (lista) lista.push(a);
    else porLlave.set(llave, [a]);
  }

  const filasPorLlave = new Map<string, FilaHoja[]>();
  for (const f of filas) {
    if (!f.llave) {
      // Una fila sin llave pero con ID es una fila ya trabajada a mano: no es problema.
      if (f.idExistente) r.yaSubidas.push(f);
      else if (Object.values(f.valores).some((v) => v.trim() !== '')) r.llavesVacias.push(f);
      continue;
    }
    const lista = filasPorLlave.get(f.llave);
    if (lista) lista.push(f);
    else filasPorLlave.set(f.llave, [f]);
  }

  for (const [llave, grupo] of filasPorLlave) {
    if (grupo.length > 1) {
      r.repetidasEnHoja.push({ llave, filas: grupo });
      continue;
    }
    const fila = grupo[0]!;
    if (fila.idExistente) {
      r.yaSubidas.push(fila);
      continue;
    }
    const candidatos = porLlave.get(llave) ?? [];
    if (candidatos.length === 0) {
      r.sinArchivo.push(fila);
    } else if (candidatos.length > 1) {
      r.duplicadasEnFuente.push({ fila, archivos: candidatos });
    } else {
      const archivo = candidatos[0]!;
      if (esDocumentoDeGoogle(archivo) && !opciones.exportarGoogle) {
        r.documentosDeGoogle.push({ fila, archivo });
      } else {
        r.listas.push({ llave, fila, archivo });
      }
    }
  }

  for (const [llave, grupo] of porLlave) {
    if (!filasPorLlave.has(llave)) r.sobrantes.push(...grupo);
  }

  r.listas.sort((a, b) => a.fila.numero - b.fila.numero);
  return r;
}
