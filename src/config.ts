/**
 * robot.toml: todo lo que cambia de un trabajo a otro, validado con mensajes
 * en español. Las rutas relativas se leen desde la carpeta del robot.toml.
 */

import { readFileSync, existsSync } from 'node:fs';
import { dirname, isAbsolute, join, resolve } from 'node:path';
import { homedir } from 'node:os';
import { parse } from 'smol-toml';
import type { Corte, Tarifa } from './conteo.ts';
import { leerFecha } from './conteo.ts';
import type { OpcionesLlave } from './emparejar.ts';
import type { ColumnasHoja } from './tipos.ts';

export interface Config {
  archivo: string;
  datos: string;
  google: { credenciales: string; token: string; cuentaDeServicio: string | null };
  origen: { tipo: 'drive' | 'carpeta'; carpeta: string; exportarGoogle: boolean };
  hoja: { tipo: 'google' | 'csv'; hoja: string; pestana: string; filaEncabezado: number; columnas: ColumnasHoja; llave: OpcionesLlave };
  plataforma: { receta: string; url: string | null; modo: 'auto' | 'directo' | 'ventanas' };
  ventanas: { abrir: number; minimo: number; maximo: number; visibles: boolean };
  directo: { minimo: number; maximo: number; porSesion: number };
  auditor: { margenDeError: number; muestraPorBloque: number; muestraDeCierre: number; alarmaDeFallas: number };
  tarifa: Tarifa;
  corte: Corte;
  pc: { cpuMaxima: number; memoriaMinimaMb: number; descargasSimultaneas: number };
}

export function carpetaDeDatosPorOmision(): string {
  const base = process.env['LOCALAPPDATA'] ?? join(homedir(), 'AppData', 'Local');
  return join(base, 'RobotSubidas');
}

class Lector {
  readonly fallas: string[] = [];
  private readonly t: Record<string, unknown>;
  constructor(t: Record<string, unknown>) {
    this.t = t;
  }
  private crudo(seccion: string, clave: string): unknown {
    const s = this.t[seccion];
    return s && typeof s === 'object' ? (s as Record<string, unknown>)[clave] : undefined;
  }
  texto(seccion: string, clave: string, omision: string): string {
    const v = this.crudo(seccion, clave);
    if (v === undefined) return omision;
    if (typeof v !== 'string') {
      this.fallas.push(`[${seccion}] ${clave} debe ir entre comillas`);
      return omision;
    }
    return v.trim();
  }
  numero(seccion: string, clave: string, omision: number, min: number, max: number, entero = true): number {
    const v = this.crudo(seccion, clave);
    if (v === undefined) return omision;
    if (typeof v !== 'number' || Number.isNaN(v) || (entero && !Number.isInteger(v)) || v < min || v > max) {
      this.fallas.push(`[${seccion}] ${clave} debe ser un número${entero ? ' entero' : ''} entre ${min} y ${max} (dice ${String(v)})`);
      return omision;
    }
    return v;
  }
  booleano(seccion: string, clave: string, omision: boolean): boolean {
    const v = this.crudo(seccion, clave);
    if (v === undefined) return omision;
    if (typeof v !== 'boolean') {
      this.fallas.push(`[${seccion}] ${clave} debe ser true o false`);
      return omision;
    }
    return v;
  }
  opcion<T extends string>(seccion: string, clave: string, omision: T, opciones: readonly T[]): T {
    const v = this.texto(seccion, clave, omision);
    if (!opciones.includes(v as T)) {
      this.fallas.push(`[${seccion}] ${clave} debe ser ${opciones.map((o) => `"${o}"`).join(' o ')} (dice "${v}")`);
      return omision;
    }
    return v as T;
  }
}

export function leerConfig(texto: string, archivo: string): Config {
  let t: Record<string, unknown>;
  try {
    t = parse(texto) as Record<string, unknown>;
  } catch (e) {
    throw new Error(`robot.toml no se puede leer: ${(e as Error).message}`);
  }
  const l = new Lector(t);
  const base = dirname(resolve(archivo));
  const ruta = (r: string) => (isAbsolute(r) ? r : join(base, r));

  const datos = ruta(l.texto('robot', 'datos', '') || carpetaDeDatosPorOmision());
  const credenciales = l.texto('google', 'credenciales', '');
  const cuenta = l.texto('google', 'cuenta_de_servicio', '');
  const tipoOrigen = l.opcion('origen', 'tipo', 'drive', ['drive', 'carpeta'] as const);
  const carpeta = l.texto('origen', 'carpeta', '');
  const tipoHoja = l.opcion('hoja', 'tipo', 'google', ['google', 'csv'] as const);
  const hoja = l.texto('hoja', 'hoja', '');

  const c: Config = {
    archivo: resolve(archivo),
    datos,
    google: {
      credenciales: credenciales ? ruta(credenciales) : join(datos, 'credenciales.json'),
      token: join(datos, 'token.json'),
      cuentaDeServicio: cuenta ? ruta(cuenta) : null,
    },
    origen: {
      tipo: tipoOrigen,
      carpeta: tipoOrigen === 'carpeta' && carpeta ? ruta(carpeta) : carpeta,
      exportarGoogle: l.booleano('origen', 'exportar_documentos_de_google', false),
    },
    hoja: {
      tipo: tipoHoja,
      hoja: tipoHoja === 'csv' && hoja ? ruta(hoja) : hoja,
      pestana: l.texto('hoja', 'pestana', 'Hoja 1'),
      filaEncabezado: l.numero('hoja', 'fila_encabezado', 1, 1, 1000),
      columnas: {
        llave: l.texto('hoja', 'columna_llave', 'NOMBRE ARCHIVO'),
        id: l.texto('hoja', 'columna_id', 'ID PLATAFORMA'),
        estado: l.texto('hoja', 'columna_estado', 'ESTADO ROBOT'),
        fecha: l.texto('hoja', 'columna_fecha', 'FECHA SUBIDA'),
      },
      llave: {
        modo: l.opcion('hoja', 'llave', 'archivo', ['archivo', 'ruta'] as const),
        ignorarExtension: l.booleano('hoja', 'ignorar_extension', true),
      },
    },
    plataforma: {
      receta: l.texto('plataforma', 'receta', ''),
      url: l.texto('plataforma', 'url', '') || null,
      modo: l.opcion('plataforma', 'modo', 'auto', ['auto', 'directo', 'ventanas'] as const),
    },
    ventanas: {
      abrir: l.numero('ventanas', 'abrir', 4, 1, 40),
      minimo: l.numero('ventanas', 'minimo', 1, 1, 40),
      maximo: l.numero('ventanas', 'maximo', 8, 1, 40),
      visibles: l.booleano('ventanas', 'visibles', true),
    },
    directo: {
      minimo: l.numero('directo', 'minimo', 2, 1, 200),
      maximo: l.numero('directo', 'maximo', 12, 1, 200),
      porSesion: l.numero('directo', 'por_sesion', 4, 1, 50),
    },
    auditor: {
      margenDeError: l.numero('auditor', 'margen_de_error', 0.02, 0.001, 0.5, false),
      muestraPorBloque: l.numero('auditor', 'muestra_por_bloque', 5, 0, 180),
      muestraDeCierre: l.numero('auditor', 'muestra_de_cierre', 100, 0, 100_000),
      alarmaDeFallas: l.numero('auditor', 'alarma_de_fallas', 0.05, 0.001, 1, false),
    },
    tarifa: {
      archivosPorBloque: l.numero('tarifa', 'archivos_por_bloque', 180, 1, 1_000_000),
      valorPorBloque: l.numero('tarifa', 'valor_por_bloque', 50_000, 0, 1_000_000_000),
    },
    corte: {
      tipo: l.opcion('corte', 'tipo', 'quincena', ['quincena', 'mes', 'desde_fecha'] as const),
      desde: l.texto('corte', 'desde', '') || undefined,
    },
    pc: {
      cpuMaxima: l.numero('pc', 'cpu_maxima', 80, 10, 100),
      memoriaMinimaMb: l.numero('pc', 'memoria_minima_mb', 1024, 0, 64_000),
      descargasSimultaneas: l.numero('pc', 'descargas_simultaneas', 4, 1, 32),
    },
  };

  const f = l.fallas;
  if (!c.plataforma.receta) f.push('[plataforma] receta: falta el nombre de la receta (ej. "falsa")');
  if (!carpeta) f.push(`[origen] carpeta: falta ${tipoOrigen === 'drive' ? 'el enlace o ID de la carpeta de Drive' : 'la ruta de la carpeta'}`);
  if (!hoja) f.push(`[hoja] hoja: falta ${tipoHoja === 'google' ? 'el enlace o ID de la hoja de Google' : 'la ruta del CSV'}`);
  if (c.ventanas.minimo > c.ventanas.maximo) f.push('[ventanas] minimo no puede ser mayor que maximo');
  if (c.directo.minimo > c.directo.maximo) f.push('[directo] minimo no puede ser mayor que maximo');
  if (c.corte.tipo === 'desde_fecha') {
    if (!c.corte.desde) f.push('[corte] desde: con tipo = "desde_fecha" hace falta la fecha (AAAA-MM-DD)');
    else {
      try {
        leerFecha(c.corte.desde);
      } catch (e) {
        f.push(`[corte] desde: ${(e as Error).message}`);
      }
    }
  }
  if (f.length > 0) throw new Error(`robot.toml tiene problemas:\n  - ${f.join('\n  - ')}`);
  return c;
}

export function cargarConfig(archivo: string): Config {
  if (!existsSync(archivo)) {
    throw new Error(`No encuentro ${archivo}. Copia robot.toml.ejemplo como robot.toml y llénalo.`);
  }
  return leerConfig(readFileSync(archivo, 'utf8'), archivo);
}
