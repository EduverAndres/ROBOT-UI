/**
 * Bitácora: un registro por archivo en SQLite (incluido en Node 24).
 *
 * Es la única fuente del conteo y lo que permite retomar sin repetir nada:
 * - `SUBIENDO` se guarda ANTES de pulsar enviar; `SUBIDO(id)` apenas llega el ID.
 * - Cada cambio de estado exige el estado anterior correcto; si no, es un error
 *   del programa y se detiene en vez de seguir con datos dudosos.
 * - El ID es único por plataforma: la base misma impide que quede en dos filas.
 * - `synchronous=FULL`: lo escrito sobrevive a un corte de luz.
 */

import { DatabaseSync, type SQLInputValue } from 'node:sqlite';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { ESTADOS_COBRABLES, type Estado, type Tarea } from './tipos.ts';

export interface Registro {
  trabajo: string;
  llave: string;
  fila: number;
  nombre: string;
  ruta: string;
  fuenteId: string;
  md5: string | null;
  tamano: number;
  estado: Estado;
  idPlataforma: string | null;
  nombreRegistrado: string | null;
  motivo: string | null;
  /** 1 si pudo llegar a la plataforma (un REVISAR así no se reintenta a ciegas). */
  quizasEnviado: number;
  intentos: number;
  rutaLocal: string | null;
  sesion: string | null;
  subiendoEn: number | null;
  subidoEn: number | null;
  validadoEn: number | null;
  escritoEn: number | null;
  /** Lo último que se escribió en la columna de estado de la hoja. */
  escritoEstado: string | null;
  /** 0 si el ID ya estaba en la plataforma sin que el robot lo subiera: no se cobra. */
  cobrable: number;
  actualizadoEn: number;
}

/** Se lanza si la plataforma devuelve un ID que ya tiene otro archivo. */
export class IdRepetidoError extends Error {
  readonly id: string;
  readonly duenoLlave: string;
  constructor(id: string, duenoLlave: string, llave: string) {
    super(`El ID ${id} que devolvió la plataforma para «${llave}» ya lo tiene «${duenoLlave}».`);
    this.name = 'IdRepetidoError';
    this.id = id;
    this.duenoLlave = duenoLlave;
  }
}

/** Un cambio de estado que no corresponde: es un fallo del programa, no del archivo. */
export class TransicionInvalidaError extends Error {
  constructor(llave: string, a: Estado, desde: readonly Estado[], actual: string) {
    super(`Bitácora: «${llave}» no puede pasar a ${a} desde ${actual} (se esperaba ${desde.join(' o ')}).`);
    this.name = 'TransicionInvalidaError';
  }
}

const COLUMNAS: Record<keyof Registro, string> = {
  trabajo: 'trabajo',
  llave: 'llave',
  fila: 'fila',
  nombre: 'nombre',
  ruta: 'ruta',
  fuenteId: 'fuente_id',
  md5: 'md5',
  tamano: 'tamano',
  estado: 'estado',
  idPlataforma: 'id_plataforma',
  nombreRegistrado: 'nombre_registrado',
  motivo: 'motivo',
  quizasEnviado: 'quizas_enviado',
  intentos: 'intentos',
  rutaLocal: 'ruta_local',
  sesion: 'sesion',
  subiendoEn: 'subiendo_en',
  subidoEn: 'subido_en',
  validadoEn: 'validado_en',
  escritoEn: 'escrito_en',
  escritoEstado: 'escrito_estado',
  cobrable: 'cobrable',
  actualizadoEn: 'actualizado_en',
};

/** Lo que identifica lo escrito en la hoja: si cambia el estado o el motivo, hay que reescribir. */
export function firmaDeEscritura(r: Pick<Registro, 'estado' | 'motivo'>): string {
  return r.estado + (r.motivo ?? '');
}

const SELECT = `SELECT ${Object.entries(COLUMNAS).map(([k, c]) => `${c} AS ${k}`).join(', ')} FROM archivos`;
const COBRABLES_SQL = ESTADOS_COBRABLES.map((e) => `'${e}'`).join(',');

export class Bitacora {
  private readonly db: DatabaseSync;
  readonly trabajo: string;
  readonly plataforma: string;
  private readonly ahora: () => number;

  constructor(ruta: string, trabajo: string, plataforma: string, ahora: () => number = Date.now) {
    if (ruta !== ':memory:') mkdirSync(dirname(ruta), { recursive: true });
    this.db = new DatabaseSync(ruta);
    this.trabajo = trabajo;
    this.plataforma = plataforma;
    this.ahora = ahora;
    this.db.exec(`
      PRAGMA journal_mode = WAL;
      PRAGMA synchronous = FULL;
      PRAGMA busy_timeout = 5000;
      CREATE TABLE IF NOT EXISTS archivos (
        trabajo TEXT NOT NULL,
        plataforma TEXT NOT NULL,
        llave TEXT NOT NULL,
        fila INTEGER NOT NULL,
        nombre TEXT NOT NULL,
        ruta TEXT NOT NULL,
        fuente_id TEXT NOT NULL,
        md5 TEXT,
        tamano INTEGER NOT NULL DEFAULT 0,
        estado TEXT NOT NULL,
        id_plataforma TEXT,
        nombre_registrado TEXT,
        motivo TEXT,
        quizas_enviado INTEGER NOT NULL DEFAULT 0,
        intentos INTEGER NOT NULL DEFAULT 0,
        ruta_local TEXT,
        sesion TEXT,
        subiendo_en INTEGER,
        subido_en INTEGER,
        validado_en INTEGER,
        escrito_en INTEGER,
        escrito_estado TEXT,
        cobrable INTEGER NOT NULL DEFAULT 1,
        actualizado_en INTEGER NOT NULL,
        PRIMARY KEY (trabajo, llave),
        UNIQUE (plataforma, id_plataforma)
      );
      CREATE INDEX IF NOT EXISTS ix_subido_en ON archivos (subido_en);
      CREATE INDEX IF NOT EXISTS ix_estado ON archivos (trabajo, estado);
      CREATE TABLE IF NOT EXISTS eventos (
        t INTEGER NOT NULL,
        trabajo TEXT NOT NULL,
        llave TEXT,
        tipo TEXT NOT NULL,
        detalle TEXT
      );
    `);
  }

  cerrar(): void {
    if (this.db.isOpen) this.db.close();
  }

  /** Da de alta las tareas nuevas como PENDIENTE; las conocidas conservan su estado. */
  registrar(tareas: Tarea[]): number {
    const insertar = this.db.prepare(`
      INSERT INTO archivos (trabajo, plataforma, llave, fila, nombre, ruta, fuente_id, md5, tamano, estado, actualizado_en)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'PENDIENTE', ?)
      ON CONFLICT (trabajo, llave) DO UPDATE SET
        fila = excluded.fila,
        nombre = CASE WHEN estado = 'PENDIENTE' THEN excluded.nombre ELSE nombre END,
        ruta = CASE WHEN estado = 'PENDIENTE' THEN excluded.ruta ELSE ruta END,
        fuente_id = CASE WHEN estado = 'PENDIENTE' THEN excluded.fuente_id ELSE fuente_id END,
        md5 = CASE WHEN estado = 'PENDIENTE' THEN excluded.md5 ELSE md5 END,
        tamano = CASE WHEN estado = 'PENDIENTE' THEN excluded.tamano ELSE tamano END
    `);
    const antes = this.contarFilas();
    this.db.exec('BEGIN');
    try {
      const t = this.ahora();
      for (const x of tareas) {
        insertar.run(this.trabajo, this.plataforma, x.llave, x.fila.numero, x.archivo.nombre, x.archivo.ruta,
          x.archivo.id, x.archivo.md5, x.archivo.tamano, t);
      }
      this.db.exec('COMMIT');
    } catch (e) {
      this.db.exec('ROLLBACK');
      throw e;
    }
    return this.contarFilas() - antes;
  }

  private contarFilas(): number {
    const r = this.db.prepare('SELECT COUNT(*) AS n FROM archivos WHERE trabajo = ?').get(this.trabajo) as { n: number };
    return r.n;
  }

  obtener(llave: string): Registro | undefined {
    return this.db.prepare(`${SELECT} WHERE trabajo = ? AND llave = ?`).get(this.trabajo, llave) as Registro | undefined;
  }

  porEstado(estados: readonly Estado[]): Registro[] {
    const marcas = estados.map(() => '?').join(',');
    return this.db
      .prepare(`${SELECT} WHERE trabajo = ? AND estado IN (${marcas}) ORDER BY fila`)
      .all(this.trabajo, ...estados) as unknown as Registro[];
  }

  /** Cambia de estado solo si el actual es uno de `desde`. */
  private cambiar(llave: string, desde: readonly Estado[], a: Estado, extra: Partial<Record<keyof Registro, SQLInputValue>> = {}): void {
    const sets = ['estado = ?', 'actualizado_en = ?'];
    const valores: SQLInputValue[] = [a, this.ahora()];
    for (const [k, v] of Object.entries(extra)) {
      sets.push(`${COLUMNAS[k as keyof Registro]} = ?`);
      valores.push(v as SQLInputValue);
    }
    const marcas = desde.map(() => '?').join(',');
    const r = this.db
      .prepare(`UPDATE archivos SET ${sets.join(', ')} WHERE trabajo = ? AND llave = ? AND estado IN (${marcas})`)
      .run(...valores, this.trabajo, llave, ...desde);
    if (r.changes !== 1) {
      throw new TransicionInvalidaError(llave, a, desde, this.obtener(llave)?.estado ?? 'inexistente');
    }
  }

  marcarDescargado(llave: string, rutaLocal: string): void {
    this.cambiar(llave, ['PENDIENTE', 'DESCARGADO'], 'DESCARGADO', { rutaLocal });
  }

  /** Antes del clic de envío. Desde aquí, si algo se corta, NO se resube a ciegas. */
  marcarSubiendo(llave: string, sesion: string): void {
    const r = this.obtener(llave);
    this.cambiar(llave, ['PENDIENTE', 'DESCARGADO'], 'SUBIENDO', {
      sesion,
      subiendoEn: this.ahora(),
      intentos: (r?.intentos ?? 0) + 1,
    });
  }

  /** El ID llegó. Si ya lo tiene otro archivo, lanza IdRepetidoError y no cambia nada. */
  marcarSubido(
    llave: string,
    id: string,
    nombreRegistrado: string | null = null,
    o: { desde?: readonly Estado[]; cobrable?: boolean; nota?: string | null } = {},
  ): void {
    const dueno = this.duenoDelId(id);
    if (dueno && dueno !== llave) throw new IdRepetidoError(id, dueno, llave);
    this.cambiar(llave, o.desde ?? ['SUBIENDO'], 'SUBIDO', {
      idPlataforma: id,
      nombreRegistrado,
      subidoEn: this.ahora(),
      motivo: o.nota ?? null,
      cobrable: o.cobrable === false ? 0 : 1,
    });
  }

  marcarValidado(llave: string): void {
    this.cambiar(llave, ['SUBIDO', 'VALIDADO'], 'VALIDADO', { validadoEn: this.ahora() });
  }

  /**
   * Necesita a una persona. `quizasEnviado` = pudo llegar a la plataforma:
   * entonces no se reintenta sola, para no subir dos veces.
   */
  marcarRevisar(llave: string, motivo: string, quizasEnviado: boolean): void {
    this.cambiar(llave, ['PENDIENTE', 'DESCARGADO', 'SUBIENDO', 'SUBIDO', 'VALIDADO', 'REVISAR'], 'REVISAR', {
      motivo,
      quizasEnviado: quizasEnviado ? 1 : 0,
    });
  }

  marcarError(llave: string, motivo: string): void {
    this.cambiar(llave, ['PENDIENTE', 'DESCARGADO', 'SUBIENDO', 'ERROR'], 'ERROR', { motivo, quizasEnviado: 0 });
  }

  /** Vuelve a la cola. Desde SUBIENDO solo si es seguro que no llegó a la plataforma. */
  volverAPendiente(llave: string, motivo: string | null = null): void {
    this.cambiar(llave, ['DESCARGADO', 'SUBIENDO', 'PENDIENTE'], 'PENDIENTE', { rutaLocal: null, motivo });
  }

  /** Para `--reintentar`: lo atajado antes de enviar y los errores vuelven a la cola. */
  reintentarSeguros(): number {
    const r = this.db.prepare(`
      UPDATE archivos SET estado = 'PENDIENTE', motivo = NULL, ruta_local = NULL, actualizado_en = ?
      WHERE trabajo = ? AND (estado = 'ERROR' OR (estado = 'REVISAR' AND quizas_enviado = 0))
    `).run(this.ahora(), this.trabajo);
    return Number(r.changes);
  }

  /** Lo que todavía no se ha escrito en la hoja tal como está ahora. */
  pendientesDeEscribir(): Registro[] {
    return this.db.prepare(`
      ${SELECT} WHERE trabajo = ? AND estado IN ('SUBIDO','VALIDADO','REVISAR','ERROR')
        AND (escrito_estado IS NULL OR escrito_estado <> estado || COALESCE(motivo, ''))
      ORDER BY fila
    `).all(this.trabajo) as unknown as Registro[];
  }

  /** Marca como escrito lo que la hoja confirmó. `firma` = estado + motivo en el momento de escribir. */
  marcarEscrito(llave: string, firma: string): void {
    this.db.prepare('UPDATE archivos SET escrito_en = ?, escrito_estado = ? WHERE trabajo = ? AND llave = ?')
      .run(this.ahora(), firma, this.trabajo, llave);
  }

  duenoDelId(id: string): string | undefined {
    const r = this.db.prepare('SELECT llave FROM archivos WHERE plataforma = ? AND id_plataforma = ?')
      .get(this.plataforma, id) as { llave: string } | undefined;
    return r?.llave;
  }

  /** Archivos cobrables subidos por el robot en [desde, hasta), de todos los trabajos. */
  contarSubidos(desde: number, hasta: number): number {
    const r = this.db.prepare(`
      SELECT COUNT(*) AS n FROM archivos
      WHERE estado IN (${COBRABLES_SQL}) AND cobrable = 1 AND subido_en >= ? AND subido_en < ?
    `).get(desde, hasta) as { n: number };
    return r.n;
  }

  /** Cobrables de este trabajo (para el cuadre contra la hoja). */
  cobrablesDelTrabajo(): Registro[] {
    return this.db.prepare(`${SELECT} WHERE trabajo = ? AND estado IN (${COBRABLES_SQL}) ORDER BY fila`)
      .all(this.trabajo) as unknown as Registro[];
  }

  /** Lo subido en un periodo, de todos los trabajos (soporte para cobrar). */
  periodo(desde: number, hasta: number): Registro[] {
    return this.db.prepare(`${SELECT}
      WHERE estado IN (${COBRABLES_SQL}) AND cobrable = 1 AND subido_en >= ? AND subido_en < ? ORDER BY subido_en`)
      .all(desde, hasta) as unknown as Registro[];
  }

  resumen(): Record<Estado, number> {
    const base: Record<Estado, number> = {
      PENDIENTE: 0, DESCARGADO: 0, SUBIENDO: 0, SUBIDO: 0, VALIDADO: 0, REVISAR: 0, ERROR: 0,
    };
    const filas = this.db.prepare('SELECT estado, COUNT(*) AS n FROM archivos WHERE trabajo = ? GROUP BY estado')
      .all(this.trabajo) as { estado: Estado; n: number }[];
    for (const f of filas) base[f.estado] = f.n;
    return base;
  }

  ultimosSubidos(n: number): Registro[] {
    return this.db.prepare(`${SELECT} WHERE trabajo = ? AND estado IN (${COBRABLES_SQL}) ORDER BY subido_en DESC LIMIT ?`)
      .all(this.trabajo, n) as unknown as Registro[];
  }

  /** Todo lo de este trabajo, en el orden de la hoja (para el informe). */
  todos(): Registro[] {
    return this.db.prepare(`${SELECT} WHERE trabajo = ? ORDER BY fila`).all(this.trabajo) as unknown as Registro[];
  }

  /** Subidos sin verificar todavía en la plataforma (para la muestra del auditor). */
  sinValidar(): Registro[] {
    return this.porEstado(['SUBIDO']);
  }

  contarEventos(tipo: string): number {
    const r = this.db.prepare('SELECT COUNT(*) AS n FROM eventos WHERE trabajo = ? AND tipo = ?').get(this.trabajo, tipo) as { n: number };
    return r.n;
  }

  evento(llave: string | null, tipo: string, detalle = ''): void {
    this.db.prepare('INSERT INTO eventos (t, trabajo, llave, tipo, detalle) VALUES (?, ?, ?, ?, ?)')
      .run(this.ahora(), this.trabajo, llave, tipo, detalle);
  }
}
