/**
 * Google Drive como origen de los archivos. Solo lectura.
 *
 * - Lista el árbol completo de la carpeta (también unidades compartidas),
 *   varias carpetas a la vez, pidiendo solo los campos necesarios.
 * - Descarga por flujo directo a disco (nunca el archivo entero en memoria),
 *   calculando el MD5 mientras baja; el auditor lo compara con el de Drive.
 */

import { createWriteStream } from 'node:fs';
import { rename, unlink, mkdir } from 'node:fs/promises';
import { dirname } from 'node:path';
import { createHash } from 'node:crypto';
import { Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { ClienteGoogle } from './cliente.ts';
import type { ArchivoFuente, FuenteDeArchivos } from '../tipos.ts';

const API = 'https://www.googleapis.com/drive/v3';
const CARPETA = 'application/vnd.google-apps.folder';

/** Saca el ID de una carpeta de un enlace de Drive, o devuelve el texto si ya es un ID. */
export function idDeCarpeta(texto: string): string {
  const t = texto.trim();
  const m = /\/folders\/([A-Za-z0-9_-]{10,})/.exec(t) ?? /[?&]id=([A-Za-z0-9_-]{10,})/.exec(t);
  return m ? m[1]! : t;
}

interface RespuestaLista {
  nextPageToken?: string;
  files: { id: string; name: string; mimeType: string; size?: string; md5Checksum?: string }[];
}

export class FuenteDrive implements FuenteDeArchivos {
  private readonly cliente: ClienteGoogle;
  private readonly raiz: string;
  private readonly simultaneas: number;

  constructor(cliente: ClienteGoogle, carpeta: string, simultaneas = 4) {
    this.cliente = cliente;
    this.raiz = idDeCarpeta(carpeta);
    this.simultaneas = simultaneas;
  }

  describir(): string {
    return `Google Drive (carpeta ${this.raiz})`;
  }

  async listar(): Promise<ArchivoFuente[]> {
    const archivos: ArchivoFuente[] = [];
    const pendientes: { id: string; ruta: string }[] = [{ id: this.raiz, ruta: '' }];
    let activas = 0;
    await new Promise<void>((resolver, rechazar) => {
      const avanzar = () => {
        if (pendientes.length === 0 && activas === 0) return resolver();
        while (activas < this.simultaneas && pendientes.length > 0) {
          const carpeta = pendientes.shift()!;
          activas++;
          this.listarCarpeta(carpeta.id)
            .then((hijos) => {
              for (const h of hijos) {
                const ruta = carpeta.ruta ? `${carpeta.ruta}/${h.name}` : h.name;
                if (h.mimeType === CARPETA) {
                  pendientes.push({ id: h.id, ruta });
                } else {
                  archivos.push({
                    id: h.id,
                    nombre: h.name,
                    ruta,
                    mimeType: h.mimeType,
                    tamano: Number(h.size ?? 0),
                    md5: h.md5Checksum ?? null,
                  });
                }
              }
              activas--;
              avanzar();
            })
            .catch(rechazar);
        }
      };
      avanzar();
    });
    return archivos;
  }

  private async listarCarpeta(id: string): Promise<RespuestaLista['files']> {
    const todos: RespuestaLista['files'] = [];
    let pagina: string | undefined;
    do {
      const p = new URLSearchParams({
        q: `'${id}' in parents and trashed = false`,
        fields: 'nextPageToken, files(id, name, mimeType, size, md5Checksum)',
        pageSize: '1000',
        supportsAllDrives: 'true',
        includeItemsFromAllDrives: 'true',
      });
      if (pagina) p.set('pageToken', pagina);
      const r = await this.cliente.json<RespuestaLista>('GET', `${API}/files?${p}`);
      todos.push(...r.files);
      pagina = r.nextPageToken;
    } while (pagina);
    return todos;
  }

  async descargar(archivo: ArchivoFuente, destino: string): Promise<{ md5: string; tamano: number }> {
    const url = archivo.mimeType.startsWith('application/vnd.google-apps.')
      ? `${API}/files/${archivo.id}/export?mimeType=application%2Fpdf`
      : `${API}/files/${archivo.id}?alt=media&supportsAllDrives=true`;
    return guardarFlujo(await this.cliente.flujo(url), destino);
  }
}

/** Escribe un flujo a `destino` pasando por un «.parcial»; devuelve su MD5 y tamaño. */
export async function guardarFlujo(flujo: NodeJS.ReadableStream, destino: string): Promise<{ md5: string; tamano: number }> {
  await mkdir(dirname(destino), { recursive: true });
  const parcial = `${destino}.parcial`;
  const hash = createHash('md5');
  let tamano = 0;
  const contar = new Transform({
    transform(trozo: Buffer, _cod, listo) {
      hash.update(trozo);
      tamano += trozo.length;
      listo(null, trozo);
    },
  });
  try {
    await pipeline(flujo, contar, createWriteStream(parcial));
    await rename(parcial, destino);
  } catch (e) {
    await unlink(parcial).catch(() => undefined);
    throw e;
  }
  return { md5: hash.digest('hex'), tamano };
}
