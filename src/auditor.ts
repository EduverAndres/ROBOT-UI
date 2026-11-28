/**
 * El auditor: una pieza aparte que NO confía en lo que dice el trabajador.
 * Relee por su cuenta el archivo, lo armado para enviar, el ID devuelto, la
 * hoja, la bitácora y la plataforma.
 *
 * 1. Chequeo de arranque.
 * 2. Antes de enviar (margen cero): archivo correcto y cada campo igual a la hoja.
 *    Si algo no cuadra, el envío no sale (ATAJADO).
 * 3. Después de enviar (margen cero): formato del ID, que no lo tenga otro
 *    archivo, y que el nombre registrado sea el del archivo. Si no: CRÍTICO.
 * 4. Continua: cuadre hoja ↔ bitácora (margen cero), muestra en la plataforma,
 *    alarma si saltan las fallas.
 * 5. El margen de error medido con Wilson al 95 % sobre lo verificado.
 */

import { dictaminar, type Certificacion } from './margen.ts';
import { extension, mismoNombre, type Receta } from './receta.ts';
import { AtajadoError, type EnvioArmado } from './carril.ts';
import type { Bitacora, Registro } from './bitacora.ts';
import type { ResultadoEmparejar } from './emparejar.ts';
import type { TablaHoja, Tarea } from './tipos.ts';

export interface OpcionesAuditor {
  margenDeError: number;
  muestraPorBloque: number;
  muestraDeCierre: number;
  alarmaDeFallas: number;
}

const VENTANA_FALLAS = 50;
const MINIMO_PARA_ALARMA = 3;

function limpio(v: string): string {
  return v.replace(/\s+/g, ' ').trim();
}

export class Auditor {
  private readonly receta: Receta;
  private readonly bitacora: Bitacora;
  readonly opciones: OpcionesAuditor;
  atajados = 0;
  criticos = 0;
  revisadosAntes = 0;
  revisadosDespues = 0;
  ultimoCuadre: { t: number; ok: boolean; problemas: string[] } | null = null;
  private readonly desenlaces: boolean[] = [];

  constructor(receta: Receta, bitacora: Bitacora, opciones: OpcionesAuditor) {
    this.receta = receta;
    this.bitacora = bitacora;
    this.opciones = opciones;
  }

  // ── 1. Arranque ───────────────────────────────────────────────────────────

  chequeoDeArranque(e: ResultadoEmparejar): { bloqueantes: string[]; avisos: string[] } {
    const bloqueantes: string[] = [];
    const avisos: string[] = [];
    if (e.llavesVacias.length) avisos.push(`${e.llavesVacias.length} filas con datos pero sin nombre de archivo: no se tocan`);
    if (e.repetidasEnHoja.length) {
      const n = e.repetidasEnHoja.reduce((s, g) => s + g.filas.length, 0);
      avisos.push(`${n} filas repiten nombre de archivo (${e.repetidasEnHoja.length} nombres): no se suben para no adivinar`);
    }
    if (e.duplicadasEnFuente.length) avisos.push(`${e.duplicadasEnFuente.length} nombres aparecen en más de un archivo de Drive: no se suben`);
    if (e.sinArchivo.length) avisos.push(`${e.sinArchivo.length} filas no tienen su archivo en Drive`);
    if (e.documentosDeGoogle.length) avisos.push(`${e.documentosDeGoogle.length} son documentos de Google (no un archivo): no se suben`);
    if (!this.receta.consultar) avisos.push('la receta no sabe consultar un ID: no habrá verificación en la plataforma');
    if (!this.receta.buscar) avisos.push('la receta no sabe buscar: un envío incierto quedará POR REVISAR en vez de resolverse solo');
    if (!(this.receta.formatoId instanceof RegExp)) bloqueantes.push('la receta no define el formato del ID');
    return { bloqueantes, avisos };
  }

  // ── 2. Antes de enviar ────────────────────────────────────────────────────

  /** Revisa el archivo ya descargado. Devuelve el motivo de ERROR, o null si está bien. */
  revisarArchivo(t: Tarea, descargado: { md5: string; tamano: number }): string | null {
    if (descargado.tamano === 0) return 'el archivo está vacío';
    if (t.archivo.md5 && descargado.md5 !== t.archivo.md5) return 'la huella (MD5) no coincide con la de Drive: archivo dañado';
    if (t.archivo.tamano > 0 && descargado.tamano !== t.archivo.tamano) {
      return `el tamaño no coincide con Drive (${descargado.tamano} de ${t.archivo.tamano} bytes)`;
    }
    const limite = this.receta.limiteMB;
    if (limite && descargado.tamano > limite * 1024 * 1024) return `supera el límite de ${limite} MB de la plataforma`;
    const ext = extension(t.archivo.nombre);
    const permitidas = this.receta.extensiones ?? [];
    if (permitidas.length > 0 && !permitidas.includes(ext)) return `la plataforma no acepta archivos .${ext}`;
    return null;
  }

  /** La puerta del envío: si algo no cuadra, lanza AtajadoError y no sale nada. */
  autorizarEnvio(t: Tarea, a: EnvioArmado): void {
    this.revisadosAntes++;
    if (a.archivoNombre !== t.archivo.nombre) {
      throw new AtajadoError(`el archivo puesto es «${a.archivoNombre}» y la fila pide «${t.archivo.nombre}»`);
    }
    for (const [campo, esperado] of Object.entries(a.esperados)) {
      const puesto = a.campos[campo];
      if (puesto === undefined) throw new AtajadoError(`falta el campo «${campo}» en lo que se va a enviar`);
      if (limpio(puesto) !== limpio(esperado)) {
        throw new AtajadoError(`el campo «${campo}» dice «${puesto}» y la hoja dice «${esperado}»`);
      }
    }
  }

  // ── 3. Después de enviar ──────────────────────────────────────────────────

  /** Devuelve el motivo CRÍTICO, o null si el resultado cuadra. */
  revisarResultado(t: Tarea, id: string, nombreRegistrado: string | null): string | null {
    this.revisadosDespues++;
    if (!this.receta.formatoId.test(id)) return `el ID «${id}» no tiene el formato esperado`;
    const dueno = this.bitacora.duenoDelId(id);
    if (dueno && dueno !== t.llave) return `el ID ${id} ya lo tiene «${dueno}»`;
    if (nombreRegistrado && !mismoNombre(nombreRegistrado, t.archivo.nombre)) {
      return `la plataforma registró «${nombreRegistrado}» y se subió «${t.archivo.nombre}»`;
    }
    return null;
  }

  registrarVerificacion(llave: string, ok: boolean, detalle = ''): void {
    this.bitacora.evento(llave, ok ? 'verificacion_ok' : 'verificacion_falla', detalle);
  }

  certificacion(): Certificacion {
    const ok = this.bitacora.contarEventos('verificacion_ok');
    const mal = this.bitacora.contarEventos('verificacion_falla');
    return dictaminar(mal, ok + mal, this.opciones.margenDeError);
  }

  // ── 4. Continua ───────────────────────────────────────────────────────────

  /** Anota cómo terminó un archivo. Devuelve true si salta la alarma de fallas. */
  registrarDesenlace(bien: boolean): boolean {
    this.desenlaces.push(bien);
    if (this.desenlaces.length > VENTANA_FALLAS) this.desenlaces.shift();
    const fallas = this.desenlaces.filter((x) => !x).length;
    return fallas >= MINIMO_PARA_ALARMA && fallas / this.desenlaces.length > this.opciones.alarmaDeFallas;
  }

  /** Tras atender la alarma se empieza a contar de nuevo. */
  reiniciarAlarma(): void {
    this.desenlaces.length = 0;
  }

  proporcionDeFallas(): number {
    if (this.desenlaces.length === 0) return 0;
    return this.desenlaces.filter((x) => !x).length / this.desenlaces.length;
  }

  /**
   * Cuadre con margen cero entre la hoja y la bitácora.
   * `criticos`: lo que no cuadra; `avisos`: filas borradas (el ID sigue en la bitácora).
   */
  cuadrar(tabla: TablaHoja): { criticos: string[]; avisos: string[] } {
    const criticos: string[] = [];
    const avisos: string[] = [];
    const porLlave = new Map<string, TablaHoja['filas']>();
    for (const f of tabla.filas) {
      if (!f.llave) continue;
      const l = porLlave.get(f.llave);
      if (l) l.push(f);
      else porLlave.set(f.llave, [f]);
    }
    for (const r of this.bitacora.cobrablesDelTrabajo()) {
      if (r.escritoEstado === null) continue; // todavía no se ha escrito
      const filas = porLlave.get(r.llave) ?? [];
      if (filas.length === 0) avisos.push(`la fila de «${r.nombre}» ya no está en la hoja (ID ${r.idPlataforma})`);
      else if (filas.length === 1 && filas[0]!.idExistente !== r.idPlataforma) {
        criticos.push(`la fila ${filas[0]!.numero} («${r.nombre}») dice «${filas[0]!.idExistente}» y la plataforma dio ${r.idPlataforma}`);
      }
    }
    const filasPorId = new Map<string, number[]>();
    for (const f of tabla.filas) {
      if (!f.idExistente) continue;
      const l = filasPorId.get(f.idExistente);
      if (l) l.push(f.numero);
      else filasPorId.set(f.idExistente, [f.numero]);
      const dueno = this.bitacora.duenoDelId(f.idExistente);
      if (dueno && f.llave && dueno !== f.llave) {
        criticos.push(`la fila ${f.numero} tiene el ID ${f.idExistente}, que la plataforma dio a «${dueno}»`);
      }
    }
    for (const [id, filas] of filasPorId) {
      if (filas.length > 1) criticos.push(`el ID ${id} aparece en ${filas.length} filas (${filas.join(', ')})`);
    }
    this.ultimoCuadre = { t: Date.now(), ok: criticos.length === 0, problemas: [...criticos, ...avisos] };
    return { criticos, avisos };
  }

  /** Muestra al azar de lo subido que todavía no se ha verificado en la plataforma. */
  elegirMuestra(n: number): Registro[] {
    const sinValidar = this.bitacora.sinValidar();
    for (let i = sinValidar.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [sinValidar[i], sinValidar[j]] = [sinValidar[j]!, sinValidar[i]!];
    }
    return sinValidar.slice(0, n);
  }
}
