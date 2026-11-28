/**
 * Lo que arman los comandos: la receta, la conexión con Google, el origen,
 * la hoja y las carpetas del robot.
 */

import { existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { autorizarGoogle } from './google/auth.ts';
import { ClienteGoogle } from './google/cliente.ts';
import { FuenteDrive, idDeCarpeta } from './google/drive.ts';
import { HojaGoogle, idDeHoja } from './google/hoja.ts';
import { FuenteCarpeta } from './fuentes/carpeta.ts';
import { HojaCsv } from './fuentes/hoja-csv.ts';
import type { Config } from './config.ts';
import type { ModuloReceta, Receta } from './receta.ts';
import type { FuenteDeArchivos, Hoja } from './tipos.ts';

export const RAIZ = join(dirname(fileURLToPath(import.meta.url)), '..');

export async function cargarReceta(nombre: string, url: string | null): Promise<Receta> {
  const ruta = join(RAIZ, 'src', 'plataformas', `${nombre}.ts`);
  if (!existsSync(ruta)) throw new Error(`No existe la receta «${nombre}» (se busca en ${ruta}).`);
  const modulo = (await import(pathToFileURL(ruta).href)) as { default: ModuloReceta };
  return typeof modulo.default === 'function' ? modulo.default({ url: url ?? undefined }) : modulo.default;
}

export function modoDe(cfg: Config, receta: Receta, forzado?: string): 'directo' | 'ventanas' {
  const pedido = forzado ?? cfg.plataforma.modo;
  if (pedido === 'directo') {
    if (!receta.directo) throw new Error(`La receta «${receta.nombre}» no trae modo directo: usa el modo ventanas.`);
    return 'directo';
  }
  if (pedido === 'ventanas') return 'ventanas';
  return receta.directo ? 'directo' : 'ventanas';
}

/** Identifica la hoja (el «trabajo»): la bitácora separa el estado de cada hoja. */
export function trabajoDe(cfg: Config): string {
  return cfg.hoja.tipo === 'google'
    ? `google:${idDeHoja(cfg.hoja.hoja)}#${cfg.hoja.pestana}`
    : `csv:${cfg.hoja.hoja.toLowerCase()}`;
}

export function rutas(cfg: Config) {
  return {
    bitacora: join(cfg.datos, 'bitacora.sqlite'),
    cache: join(cfg.datos, 'cache'),
    evidencias: join(cfg.datos, 'evidencias'),
    informes: join(cfg.datos, 'informes'),
    aprendido: join(cfg.datos, 'aprendido'),
  };
}

export async function conectar(
  cfg: Config,
  avisar: (t: string) => void,
  o: { soloLectura?: boolean } = {},
): Promise<{ hoja: Hoja; fuente: FuenteDeArchivos }> {
  const usaGoogle = cfg.origen.tipo === 'drive' || cfg.hoja.tipo === 'google';
  let cliente: ClienteGoogle | null = null;
  if (usaGoogle) {
    const token = await autorizarGoogle({
      credenciales: cfg.google.credenciales,
      token: cfg.google.token,
      cuentaDeServicio: cfg.google.cuentaDeServicio,
      avisar,
    });
    cliente = new ClienteGoogle(token);
  }
  const fuente: FuenteDeArchivos = cfg.origen.tipo === 'drive'
    ? new FuenteDrive(cliente!, idDeCarpeta(cfg.origen.carpeta), cfg.pc.descargasSimultaneas)
    : new FuenteCarpeta(cfg.origen.carpeta);
  const opcionesHoja = {
    filaEncabezado: cfg.hoja.filaEncabezado,
    columnas: cfg.hoja.columnas,
    llave: cfg.hoja.llave,
    soloLectura: o.soloLectura ?? false,
  };
  const hoja: Hoja = cfg.hoja.tipo === 'google'
    ? new HojaGoogle(cliente!, { hoja: cfg.hoja.hoja, pestana: cfg.hoja.pestana, ...opcionesHoja })
    : new HojaCsv(cfg.hoja.hoja, opcionesHoja);
  return { hoja, fuente };
}
