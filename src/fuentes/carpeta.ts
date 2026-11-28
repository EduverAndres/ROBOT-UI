/**
 * Una carpeta del equipo como origen (pruebas, demostración, o si algún día los
 * archivos están en el PC). Solo lee: el original nunca se toca; se copia a la
 * caché del robot como si se descargara.
 */

import { createReadStream } from 'node:fs';
import { readdir, stat } from 'node:fs/promises';
import { extname, join, relative, sep } from 'node:path';
import { guardarFlujo } from '../google/drive.ts';
import type { ArchivoFuente, FuenteDeArchivos } from '../tipos.ts';

const TIPOS: Record<string, string> = {
  '.pdf': 'application/pdf',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.png': 'image/png',
  '.tif': 'image/tiff',
  '.tiff': 'image/tiff',
  '.doc': 'application/msword',
  '.docx': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  '.xls': 'application/vnd.ms-excel',
  '.xlsx': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  '.zip': 'application/zip',
  '.txt': 'text/plain',
  '.xml': 'application/xml',
};

export function tipoPorExtension(nombre: string): string {
  return TIPOS[extname(nombre).toLowerCase()] ?? 'application/octet-stream';
}

export class FuenteCarpeta implements FuenteDeArchivos {
  private readonly raiz: string;

  constructor(raiz: string) {
    this.raiz = raiz;
  }

  describir(): string {
    return `carpeta ${this.raiz}`;
  }

  async listar(): Promise<ArchivoFuente[]> {
    const entradas = await readdir(this.raiz, { recursive: true, withFileTypes: true });
    const archivos: ArchivoFuente[] = [];
    for (const d of entradas) {
      if (!d.isFile()) continue;
      const absoluta = join(d.parentPath, d.name);
      const info = await stat(absoluta);
      archivos.push({
        id: absoluta,
        nombre: d.name,
        ruta: relative(this.raiz, absoluta).split(sep).join('/'),
        mimeType: tipoPorExtension(d.name),
        tamano: info.size,
        md5: null,
      });
    }
    return archivos;
  }

  async descargar(archivo: ArchivoFuente, destino: string): Promise<{ md5: string; tamano: number }> {
    return guardarFlujo(createReadStream(archivo.id), destino);
  }
}
