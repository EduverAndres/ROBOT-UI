/**
 * Tipos que comparten todas las piezas del robot.
 *
 * Estados de un archivo en la bitácora:
 *   PENDIENTE → DESCARGADO → SUBIENDO → SUBIDO(id) → VALIDADO
 *   y en cualquier punto REVISAR o ERROR, con su motivo.
 * Que el ID ya esté escrito en la hoja no es un estado aparte: la bitácora
 * guarda qué fue lo último que se escribió en la fila (`escritoEstado`).
 */

export type Estado =
  | 'PENDIENTE'
  | 'DESCARGADO'
  | 'SUBIENDO'
  | 'SUBIDO'
  | 'VALIDADO'
  | 'REVISAR'
  | 'ERROR';

/** Los únicos que suman al conteo y al dinero: tienen ID confirmado por la plataforma. */
export const ESTADOS_COBRABLES: readonly Estado[] = ['SUBIDO', 'VALIDADO'];

/** Un archivo en el origen (Google Drive o una carpeta). */
export interface ArchivoFuente {
  /** ID en Drive, o ruta absoluta si el origen es una carpeta. */
  id: string;
  /** Nombre con extensión, tal como está en el origen. */
  nombre: string;
  /** Ruta relativa a la carpeta raíz, con «/» (ej. «CAJA 1/ACTA 01.PDF»). */
  ruta: string;
  mimeType: string;
  /** Bytes. 0 si el origen no lo dice (documentos nativos de Google). */
  tamano: number;
  /** MD5 en hexadecimal; null en documentos nativos de Google. */
  md5: string | null;
}

/** Una fila de la hoja de comparación. */
export interface FilaHoja {
  /** Número de fila en la hoja (1 = primera). Solo informativo: se ubica por llave. */
  numero: number;
  /** Llave normalizada con la que se cruza contra el origen. */
  llave: string;
  /** La llave tal como está escrita en la hoja. */
  llaveOriginal: string;
  /** Encabezado → valor, para llenar campos del formulario. */
  valores: Record<string, string>;
  /** Lo que ya hay en la columna del ID ('' si está vacía). */
  idExistente: string;
}

export interface TablaHoja {
  encabezados: string[];
  filas: FilaHoja[];
}

/** Una fila con su archivo: lo que hay que subir. */
export interface Tarea {
  llave: string;
  fila: FilaHoja;
  archivo: ArchivoFuente;
}

/** Lo que se escribe en una fila de la hoja. */
export interface Escritura {
  llave: string;
  id: string;
  estado: string;
  fecha: string;
}

export interface InformeEscritura {
  /** Filas escritas y confirmadas al releerlas. */
  confirmadas: { llave: string; fila: number }[];
  /** La llave ya no está en la hoja (borraron la fila). */
  noEncontradas: string[];
  /** La llave aparece en más de una fila: no se escribe para no adivinar. */
  ambiguas: string[];
  /** Se escribió pero al releer no estaba lo que se escribió. */
  noConfirmadas: { llave: string; motivo: string }[];
}

/** Origen de los archivos: Google Drive o una carpeta del equipo. */
export interface FuenteDeArchivos {
  describir(): string;
  listar(): Promise<ArchivoFuente[]>;
  /** Descarga a `destino` y devuelve el MD5 y el tamaño de lo que llegó. */
  descargar(archivo: ArchivoFuente, destino: string): Promise<{ md5: string; tamano: number }>;
}

/** La hoja de comparación: Google Sheets o un CSV. */
export interface Hoja {
  describir(): string;
  leer(): Promise<TablaHoja>;
  /** Escribe cada resultado en la fila de su llave, relee lo escrito y lo confirma. */
  escribir(lote: Escritura[]): Promise<InformeEscritura>;
}

/** Nombres de las columnas que el robot lee y escribe. */
export interface ColumnasHoja {
  llave: string;
  id: string;
  estado: string;
  fecha: string;
}
