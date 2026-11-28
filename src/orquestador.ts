/**
 * El orquestador: descarga → (auditor) → sube → (auditor) → escribe.
 *
 * Tres corrientes a la vez y ninguna espera fija:
 * - Descargas de Drive por adelantado, con tope en disco (2 × carriles activos).
 * - Carriles (ventanas o envíos simultáneos) que toman el siguiente archivo.
 * - Escritura en la hoja por lotes (cada 20 resultados o cada 5 s).
 * Más el regulador, el auditor continuo, las pausas y el conteo para el tablero.
 *
 * Nada tumba la corrida: un archivo que falla se anota y se sigue; un error
 * CRÍTICO (un ID que no cuadra) detiene todo hasta que el operador lo revise.
 */

import { mkdir, rm, writeFile, statfs } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { dirname, join } from 'node:path';
import { emparejar, type OpcionesLlave, type ResultadoEmparejar } from './emparejar.ts';
import { firmaDeEscritura, IdRepetidoError, type Bitacora, type Registro } from './bitacora.ts';
import type { Auditor } from './auditor.ts';
import {
  AtajadoError, CaptchaError, EnvioInciertoError, FallaAntesDeEnviarError, FallaDeSubida, FrenoError,
  PantallaDesconocidaError, RechazoError, SesionVencidaError, YaExisteError, type Carril,
} from './carril.ts';
import { mismoNombre, type Receta } from './receta.ts';
import { decidir, iniciarRegulador, ajustarAMano, type EstadoRegulador, type LimitesRegulador } from './regulador.ts';
import { fechaHora, inicioDelDia, rangoDelCorte, valorar, pesos, type Corte, type Tarifa } from './conteo.ts';
import { ErrorHttp, esPasajero, esperar } from './reintentos.ts';
import type { MedidorPc } from './recursos.ts';
import type { GrupoDeSesiones, InfoSesion } from './sesiones.ts';
import type { Certificacion } from './margen.ts';
import type { Escritura, Estado, FuenteDeArchivos, Hoja, Tarea } from './tipos.ts';

// ── Preparación ─────────────────────────────────────────────────────────────

export interface Preparacion {
  emparejado: ResultadoEmparejar;
  /** Pendientes de subir, en el orden de la hoja. */
  aSubir: Tarea[];
  /** Quedaron en SUBIENDO en una corrida anterior (se cortó mientras subían). */
  dudosas: Tarea[];
  /** Ya trabajadas por el robot en corridas anteriores (no se vuelven a subir). */
  yaTrabajadas: number;
  columnasDeLaHoja: string[];
}

export async function preparar(
  hoja: Hoja,
  fuente: FuenteDeArchivos,
  bitacora: Bitacora,
  llave: OpcionesLlave,
  exportarGoogle: boolean,
): Promise<Preparacion> {
  const [tabla, archivos] = await Promise.all([hoja.leer(), fuente.listar()]);
  const emparejado = emparejar(tabla.filas, archivos, llave, { exportarGoogle });
  bitacora.registrar(emparejado.listas);
  const aSubir: Tarea[] = [];
  const dudosas: Tarea[] = [];
  let yaTrabajadas = 0;
  for (const t of emparejado.listas) {
    const r = bitacora.obtener(t.llave)!;
    if (r.estado === 'PENDIENTE') aSubir.push(t);
    else if (r.estado === 'DESCARGADO') {
      bitacora.volverAPendiente(t.llave);
      aSubir.push(t);
    } else if (r.estado === 'SUBIENDO') dudosas.push(t);
    else yaTrabajadas++;
  }
  return { emparejado, aSubir, dudosas, yaTrabajadas, columnasDeLaHoja: tabla.encabezados };
}

// ── Tipos públicos ──────────────────────────────────────────────────────────

export interface OpcionesOrquestador {
  minimo: number;
  maximo: number;
  descargasSimultaneas: number;
  tarifa: Tarifa;
  corte: Corte;
  cpuMaxima: number;
  memoriaMinimaMb: number;
  carpetaCache: string;
  carpetaEvidencias: string;
  intervaloReguladorMs?: number;
  intervaloEscrituraMs?: number;
  loteEscritura?: number;
  intervaloAuditoriaMs?: number;
  /** Esperas antes de dar un ID por no encontrado al verificarlo (la plataforma puede tardar en mostrarlo). */
  esperasVerificacionMs?: number[];
  /** Esperas antes de buscar un envío incierto. */
  esperasBusquedaMs?: number[];
  /** Pruebas: no pedir confirmación ni sonar. */
  silencioso?: boolean;
}

export type NivelAviso = 'info' | 'bien' | 'aviso' | 'critico';
export interface Aviso {
  t: number;
  texto: string;
  nivel: NivelAviso;
}

export interface EstadoCarril {
  nombre: string;
  activo: boolean;
  archivo: string | null;
  hechos: number;
  promedioMs: number | null;
}

export interface Instantanea {
  modo: 'directo' | 'ventanas';
  plataforma: string;
  inicio: number;
  ahora: number;
  estado: 'trabajando' | 'pausado' | 'alarma' | 'critico' | 'sin_sesiones' | 'terminando' | 'terminado';
  motivoParada: string | null;
  objetivo: number;
  minimo: number;
  maximo: number;
  disponibles: number;
  sesiones: (InfoSesion & { carriles: EstadoCarril[] })[];
  conteo: { corrida: number; hoy: number; corte: number; total: number; etiquetaCorte: string };
  tarifa: Tarifa;
  ritmo: number;
  porSubir: number;
  auditor: {
    criticos: number;
    atajados: number;
    revisadosAntes: number;
    revisadosDespues: number;
    certificacion: Certificacion;
    cuadre: { t: number; ok: boolean; problemas: string[] } | null;
    fallasRecientes: number;
  };
  estados: Record<Estado, number>;
  yaTenianId: number;
  ultimos: { nombre: string; id: string }[];
  pc: { cpu: number; memoriaLibreMb: number; memoriaPorUnidadMb: number };
  regulador: string;
  avisos: Aviso[];
}

export interface Resumen {
  duracionMs: number;
  subidosEnLaCorrida: number;
  estados: Record<Estado, number>;
  criticos: number;
  atajados: number;
  certificacion: Certificacion;
  cuadre: { ok: boolean; problemas: string[] } | null;
  noUbicadas: string[];
  interrumpida: boolean;
}

interface Item {
  tarea: Tarea;
  rutaLocal: string;
  md5: string;
  tamano: number;
  intentos: number;
}

/** Despertador: quien espera trabajo o un cambio de estado se duerme aquí. */
class Senal {
  private esperando: (() => void)[] = [];
  avisar(): void {
    const e = this.esperando;
    this.esperando = [];
    for (const f of e) f();
  }
  esperar(ms: number): Promise<void> {
    return new Promise((r) => {
      const t = setTimeout(() => {
        this.esperando = this.esperando.filter((f) => f !== listo);
        r();
      }, ms);
      const listo = () => {
        clearTimeout(t);
        r();
      };
      this.esperando.push(listo);
    });
  }
}

function mediana(xs: number[]): number | null {
  if (xs.length === 0) return null;
  const o = [...xs].sort((a, b) => a - b);
  const m = Math.floor(o.length / 2);
  return o.length % 2 ? o[m]! : (o[m - 1]! + o[m]!) / 2;
}

function textoEstado(r: Registro): string {
  switch (r.estado) {
    case 'REVISAR':
      return `REVISAR: ${r.motivo ?? ''}`.trim();
    case 'ERROR':
      return `ERROR: ${r.motivo ?? ''}`.trim();
    case 'SUBIDO':
      return r.motivo ? `SUBIDO (${r.motivo})` : 'SUBIDO';
    case 'VALIDADO':
      return r.motivo ? `VALIDADO (${r.motivo})` : 'VALIDADO';
    default:
      return r.estado;
  }
}

// ── El orquestador ──────────────────────────────────────────────────────────

export interface Dependencias {
  hoja: Hoja;
  fuente: FuenteDeArchivos;
  bitacora: Bitacora;
  auditor: Auditor;
  receta: Receta;
  grupo: GrupoDeSesiones;
  medidor: MedidorPc;
  ahora?: () => number;
  /** Se llama con cada aviso (además de guardarlo para el tablero). */
  alAvisar?: (a: Aviso) => void;
}

export class Orquestador {
  private readonly d: Dependencias;
  private readonly o: Required<Omit<OpcionesOrquestador, 'silencioso'>> & { silencioso: boolean };
  private readonly ahora: () => number;
  private readonly senal = new Senal();

  private pendientes: Tarea[] = [];
  private listos: Item[] = [];
  private descargando = 0;
  private readonly enCurso = new Map<string, { archivo: string; desde: number }>();
  private readonly trabajadores = new Map<string, Promise<void>>();
  private readonly carriles = new Map<string, Carril>();
  private readonly statsCarril = new Map<string, { hechos: number; ms: number }>();
  private dudasPorResolver = 0;
  private descargasFallidas = new Map<string, number>();
  private discoLleno = false;

  private estadoReg: EstadoRegulador;
  private ultimoMotivoReg = 'arrancando';
  private intervalo = { subidos: 0, intentos: 0, fallas: 0, frenazos: 0, latencias: [] as number[] };

  private pausaManual = false;
  private pausaAlarma: string | null = null;
  private pausaCritica: string | null = null;
  private parando = false;
  private fin = false;
  private terminado = false;
  private inicio = 0;
  private yaTenianId = 0;
  private readonly avisos: Aviso[] = [];
  private readonly noUbicadas = new Set<string>();
  private escribiendo: Promise<void> | null = null;
  private auditando = false;
  private ultimoBloqueAvisado = -1;

  constructor(d: Dependencias, o: OpcionesOrquestador) {
    this.d = d;
    this.ahora = d.ahora ?? Date.now;
    this.o = {
      intervaloReguladorMs: d.grupo.modo === 'directo' ? 20_000 : 60_000,
      intervaloEscrituraMs: 5_000,
      loteEscritura: 20,
      intervaloAuditoriaMs: 10 * 60_000,
      esperasVerificacionMs: [0, 1_000, 3_000],
      esperasBusquedaMs: [2_000, 5_000],
      silencioso: false,
      ...o,
    };
    this.estadoReg = iniciarRegulador(this.limites(), d.grupo.modo);
  }

  // ── Control desde el teclado ──────────────────────────────────────────────

  /** p: pausa o reanuda. Si había una alarma de fallas, la da por atendida. */
  alternarPausa(): void {
    if (this.pausaAlarma) {
      this.pausaAlarma = null;
      this.d.auditor.reiniciarAlarma();
      this.avisar('Alarma atendida: se reanuda.', 'info');
    } else {
      this.pausaManual = !this.pausaManual;
      this.avisar(this.pausaManual ? 'En pausa (pulsa p para seguir).' : 'Se reanuda.', 'info');
    }
    this.senal.avisar();
  }

  /** c: seguir después de revisar un error crítico. */
  continuarTrasCritico(): void {
    if (!this.pausaCritica) return;
    this.pausaCritica = null;
    this.avisar('El operador revisó el error crítico: se reanuda.', 'info');
    this.senal.avisar();
  }

  /** + */
  async mas(): Promise<void> {
    const l = this.limites();
    if (this.estadoReg.objetivo < Math.min(l.maximo, l.disponibles)) {
      this.estadoReg = ajustarAMano(this.estadoReg, +1, l);
      this.avisar(`A mano: ${this.estadoReg.objetivo} ${this.unidad()}.`, 'info');
    } else if (this.estadoReg.objetivo >= l.maximo) {
      this.avisar(`Ya está en el máximo (${l.maximo}). Súbelo en robot.toml si quieres más.`, 'aviso');
    } else if (this.d.grupo.abrirOtra) {
      this.avisar('Abriendo otra ventana: inicia sesión en ella y déjala en la pantalla inicial.', 'info');
      await this.d.grupo.abrirOtra();
    }
    this.senal.avisar();
  }

  /** − */
  menos(): void {
    this.estadoReg = ajustarAMano(this.estadoReg, -1, this.limites());
    this.avisar(`A mano: ${this.estadoReg.objetivo} ${this.unidad()}.`, 'info');
    this.senal.avisar();
  }

  /** q: cada carril termina lo que tiene en la mano y se cierra. */
  terminarConCalma(): void {
    if (this.parando) return;
    this.parando = true;
    this.avisar('Terminando con calma: cada carril acaba su archivo y se escribe lo último.', 'info');
    this.senal.avisar();
  }

  get estaTerminado(): boolean {
    return this.terminado;
  }

  // ── Avisos ────────────────────────────────────────────────────────────────

  private avisar(texto: string, nivel: NivelAviso = 'info'): void {
    const a = { t: this.ahora(), texto, nivel };
    this.avisos.push(a);
    if (this.avisos.length > 200) this.avisos.shift();
    this.d.alAvisar?.(a);
  }

  private critico(motivo: string): void {
    this.d.auditor.criticos++;
    this.d.bitacora.evento(null, 'critico', motivo);
    if (!this.pausaCritica) this.pausaCritica = motivo;
    this.avisar(`CRÍTICO: ${motivo}. Todo se detuvo: revísalo y pulsa c para seguir o q para terminar.`, 'critico');
    this.senal.avisar();
  }

  private unidad(): string {
    return this.d.grupo.modo === 'directo' ? 'envíos a la vez' : 'ventanas';
  }

  // ── Carriles y regulador ──────────────────────────────────────────────────

  private sesionLista(sesion: string): boolean {
    return this.d.grupo.sesiones().some((s) => s.nombre === sesion && s.estado === 'lista');
  }

  /** Carriles de sesiones listas, repartidos por turnos entre sesiones. */
  private ordenActivo(): Carril[] {
    const porSesion = this.d.grupo.sesiones()
      .filter((s) => s.estado === 'lista')
      .map((s) => this.d.grupo.carriles(s.nombre));
    const orden: Carril[] = [];
    for (let k = 0; porSesion.some((c) => k < c.length); k++) {
      for (const c of porSesion) if (k < c.length) orden.push(c[k]!);
    }
    return orden;
  }

  private activos(): Set<string> {
    return new Set(this.ordenActivo().slice(0, this.estadoReg.objetivo).map((c) => c.nombre));
  }

  private limites(): LimitesRegulador {
    return { minimo: this.o.minimo, maximo: this.o.maximo, disponibles: this.ordenActivo().length };
  }

  private regular(): void {
    const pc = this.d.medidor.ultimaMuestra();
    const minutos = this.o.intervaloReguladorMs / 60_000;
    const i = this.intervalo;
    const antes = this.estadoReg.objetivo;
    const d = decidir(this.estadoReg, {
      ritmo: i.subidos / minutos,
      fallas: i.intentos ? i.fallas / i.intentos : 0,
      frenazos: i.frenazos,
      latenciaMediana: mediana(i.latencias),
      cpu: pc.cpu,
      memoriaLibreMb: pc.memoriaLibreMb,
      memoriaPorUnidadMb: this.d.grupo.memoriaPorUnidadMb(),
    }, this.limites(), {
      modo: this.d.grupo.modo,
      cpuMaxima: this.o.cpuMaxima,
      memoriaMinimaMb: this.o.memoriaMinimaMb,
      alarmaDeFallas: this.d.auditor.opciones.alarmaDeFallas,
      reintentarTechoCada: 5,
    });
    this.estadoReg = d.estado;
    this.ultimoMotivoReg = d.motivo;
    if (d.estado.objetivo !== antes) {
      this.avisar(`Regulador: ${antes} → ${d.estado.objetivo} ${this.unidad()} (${d.motivo}).`, 'info');
      this.senal.avisar();
    }
    this.intervalo = { subidos: 0, intentos: 0, fallas: 0, frenazos: 0, latencias: [] };
  }

  private ultimasDisponibles = 0;

  /**
   * Cada segundo: en modo ventanas, una ventana que queda lista se suma sola
   * (hasta el máximo); en los dos modos, nunca menos del mínimo si hay con qué.
   */
  private sincronizarObjetivo(): void {
    const disp = this.ordenActivo().length;
    let objetivo = this.estadoReg.objetivo;
    if (this.d.grupo.modo === 'ventanas' && disp > this.ultimasDisponibles) {
      objetivo = Math.min(this.o.maximo, objetivo + (disp - this.ultimasDisponibles));
    }
    objetivo = Math.max(objetivo, Math.min(this.o.minimo, disp));
    if (objetivo !== this.estadoReg.objetivo) {
      this.estadoReg = { ...this.estadoReg, objetivo };
      this.senal.avisar();
    }
    this.ultimasDisponibles = disp;
  }

  private crearTrabajadoresNuevos(): void {
    this.sincronizarObjetivo();
    for (const s of this.d.grupo.sesiones()) {
      for (const c of this.d.grupo.carriles(s.nombre)) {
        if (this.trabajadores.has(c.nombre)) continue;
        this.carriles.set(c.nombre, c);
        this.statsCarril.set(c.nombre, { hechos: 0, ms: 0 });
        this.trabajadores.set(c.nombre, this.trabajador(c));
      }
    }
  }

  // ── Trabajo ───────────────────────────────────────────────────────────────

  private nadaMasPorHacer(): boolean {
    return this.pendientes.length === 0 && this.listos.length === 0 && this.descargando === 0 &&
      this.enCurso.size === 0 && this.dudasPorResolver === 0;
  }

  private puedeTrabajar(c: Carril): boolean {
    return !this.parando && !this.pausaManual && !this.pausaAlarma && !this.pausaCritica &&
      this.sesionLista(c.sesion) && this.activos().has(c.nombre);
  }

  private async trabajador(c: Carril): Promise<void> {
    while (!this.fin) {
      if (!this.puedeTrabajar(c)) {
        await this.senal.esperar(1_000);
        continue;
      }
      const item = this.listos.shift();
      if (!item) {
        await this.senal.esperar(500);
        continue;
      }
      this.enCurso.set(c.nombre, { archivo: item.tarea.archivo.nombre, desde: this.ahora() });
      const inicio = performance.now();
      try {
        await this.procesar(c, item);
      } catch (e) {
        // Un fallo del programa no tumba la corrida: se anota y se revisa.
        this.avisar(`Fallo inesperado con «${item.tarea.archivo.nombre}»: ${(e as Error).message}`, 'critico');
        const r = this.d.bitacora.obtener(item.tarea.llave);
        if (r && r.estado !== 'SUBIDO' && r.estado !== 'VALIDADO') {
          try {
            this.d.bitacora.marcarRevisar(item.tarea.llave, `fallo del robot: ${(e as Error).message}`, r.estado === 'SUBIENDO');
          } catch {
            /* ya se avisó */
          }
        }
      } finally {
        const st = this.statsCarril.get(c.nombre)!;
        st.hechos++;
        st.ms += performance.now() - inicio;
        this.enCurso.delete(c.nombre);
        this.senal.avisar();
      }
    }
  }

  private async limpiar(item: Item): Promise<void> {
    if (!item.rutaLocal || !item.rutaLocal.startsWith(this.o.carpetaCache)) return;
    await rm(dirname(item.rutaLocal), { recursive: true, force: true }).catch(() => undefined);
  }

  private devolverALaCola(item: Item): void {
    const r = this.d.bitacora.obtener(item.tarea.llave);
    if (r?.estado === 'SUBIENDO') this.d.bitacora.volverAPendiente(item.tarea.llave);
    if (r?.estado === 'PENDIENTE' || r?.estado === 'SUBIENDO' || r?.estado === 'DESCARGADO') {
      this.listos.unshift(item);
    }
  }

  private desenlace(bien: boolean): void {
    if (this.d.auditor.registrarDesenlace(bien) && !this.pausaAlarma) {
      const p = Math.round(this.d.auditor.proporcionDeFallas() * 100);
      this.pausaAlarma = `falla el ${p} % de los últimos archivos: algo cambió (plataforma, sesión u hoja)`;
      this.avisar(`ALARMA: ${this.pausaAlarma}. Todo en pausa; revisa y pulsa p para seguir.`, 'critico');
    }
  }

  private async procesar(c: Carril, item: Item): Promise<void> {
    const t = item.tarea;
    const b = this.d.bitacora;
    const problema = this.d.auditor.revisarArchivo(t, item);
    if (problema) {
      b.marcarError(t.llave, problema);
      this.desenlace(false);
      await this.limpiar(item);
      return;
    }
    this.intervalo.intentos++;
    try {
      const r = await c.subir(t, item.rutaLocal, (armado) => {
        this.d.auditor.autorizarEnvio(t, armado);
        b.marcarSubiendo(t.llave, c.sesion);
      });
      this.intervalo.latencias.push(r.latenciaMs);
      await this.aceptarId(c, t, r.id, r.nombreRegistrado, { cobrable: true });
      if (r.crudo && b.obtener(t.llave)?.estado === 'REVISAR') await this.evidencia(t, r.crudo);
      await this.limpiar(item);
    } catch (e) {
      await this.manejarFalla(c, item, e);
    }
  }

  private async manejarFalla(c: Carril, item: Item, e: unknown): Promise<void> {
    const t = item.tarea;
    const b = this.d.bitacora;
    if (e instanceof AtajadoError) {
      this.d.auditor.atajados++;
      b.marcarRevisar(t.llave, `atajado antes de enviar: ${e.message}`, false);
      this.avisar(`Atajado «${t.archivo.nombre}»: ${e.message}. No se envió.`, 'aviso');
      this.desenlace(false);
      await this.limpiar(item);
    } else if (e instanceof SesionVencidaError) {
      this.devolverALaCola(item);
      if (this.sesionLista(c.sesion)) {
        this.d.grupo.avisarVencida(c.sesion);
        this.avisar(`Sesión vencida en ${c.sesion}: inicia sesión de nuevo en esa ventana; el robot sigue solo.`, 'aviso');
      }
    } else if (e instanceof FrenoError) {
      this.intervalo.frenazos++;
      this.devolverALaCola(item);
      await esperar(e.esperaMs);
    } else if (e instanceof RechazoError) {
      b.marcarError(t.llave, e.message);
      this.desenlace(false);
      await this.limpiar(item);
    } else if (e instanceof YaExisteError) {
      await this.resolverExistente(c, item, e.idInformado);
    } else if (e instanceof CaptchaError || e instanceof PantallaDesconocidaError) {
      this.d.grupo.pausar(c.sesion, e.message);
      this.avisar(`${c.sesion} en pausa: ${e.message}. Déjala en la pantalla inicial y sigue sola.`, 'aviso');
      if (e.llego === 'no') this.devolverALaCola(item);
      else await this.resolverIncierto(c, item, e.message);
    } else if (e instanceof FallaAntesDeEnviarError || (!(e instanceof FallaDeSubida) && this.estado(t) !== 'SUBIENDO')) {
      this.intervalo.fallas++;
      item.intentos++;
      if (item.intentos >= 3) {
        if (this.estado(t) === 'SUBIENDO') b.volverAPendiente(t.llave);
        b.marcarError(t.llave, `falla pasajera repetida: ${(e as Error).message}`);
        this.desenlace(false);
        await this.limpiar(item);
      } else {
        this.devolverALaCola(item);
      }
    } else {
      // EnvioInciertoError, o algo inesperado DESPUÉS de enviar: pudo llegar.
      if (e instanceof EnvioInciertoError && e.crudo) await this.evidencia(t, e.crudo);
      this.intervalo.fallas++;
      await this.resolverIncierto(c, item, (e as Error).message);
    }
  }

  private estado(t: Tarea): Estado | undefined {
    return this.d.bitacora.obtener(t.llave)?.estado;
  }

  /** Un ID llegó (de la subida, de una búsqueda o del «ya existe»): auditor, bitácora y verificación. */
  private async aceptarId(
    c: Carril,
    t: Tarea,
    id: string,
    nombre: string | null,
    o: { cobrable: boolean; nota?: string },
  ): Promise<void> {
    const b = this.d.bitacora;
    const problema = this.d.auditor.revisarResultado(t, id, nombre);
    if (problema) {
      b.marcarRevisar(t.llave, `el ID ${id} no cuadra: ${problema}`, true);
      this.critico(`«${t.archivo.nombre}»: ${problema}`);
      this.desenlace(false);
      return;
    }
    try {
      b.marcarSubido(t.llave, id, nombre, { cobrable: o.cobrable, nota: o.nota ?? null });
    } catch (e) {
      if (e instanceof IdRepetidoError) {
        b.marcarRevisar(t.llave, e.message, true);
        this.critico(e.message);
        this.desenlace(false);
        return;
      }
      throw e;
    }
    this.intervalo.subidos++;
    this.desenlace(true);
    if (o.cobrable) this.revisarBloque();
    if (b.pendientesDeEscribir().length >= this.o.loteEscritura) void this.escribirPendientes();
    if (c.consultar) await this.verificar(c, t.llave, id, t.archivo.nombre);
  }

  /** El auditor consulta el ID en la plataforma y comprueba que es de ese archivo. */
  private async verificar(c: Carril, llave: string, id: string, nombre: string): Promise<boolean | null> {
    if (!c.consultar) return null;
    const b = this.d.bitacora;
    for (const espera of this.o.esperasVerificacionMs) {
      if (espera) await esperar(espera);
      const r = await c.consultar(id);
      if (r.tipo === 'no_se_pudo') return null; // queda SUBIDO; se verifica en la próxima auditoría
      if (r.tipo === 'encontrado') {
        if (r.nombre === null || mismoNombre(r.nombre, nombre)) {
          if (['SUBIDO', 'VALIDADO'].includes(b.obtener(llave)?.estado ?? '')) b.marcarValidado(llave);
          this.d.auditor.registrarVerificacion(llave, true);
          return true;
        }
        this.d.auditor.registrarVerificacion(llave, false, `el ID ${id} es de «${r.nombre}»`);
        b.marcarRevisar(llave, `verificación: en la plataforma el ID ${id} es de «${r.nombre}»`, true);
        this.critico(`al verificar, el ID ${id} de «${nombre}» es de «${r.nombre}» en la plataforma`);
        return false;
      }
    }
    this.d.auditor.registrarVerificacion(llave, false, `el ID ${id} no aparece`);
    b.marcarRevisar(llave, `verificación: el ID ${id} no aparece en la plataforma`, true);
    this.critico(`al verificar, el ID ${id} de «${nombre}» no aparece en la plataforma`);
    return false;
  }

  /** Se envió y no se sabe si llegó: se busca antes de cualquier reintento. */
  private async resolverIncierto(c: Carril, item: Item, motivo: string): Promise<void> {
    const t = item.tarea;
    const b = this.d.bitacora;
    if (this.estado(t) !== 'SUBIENDO') {
      this.devolverALaCola(item);
      return;
    }
    if (c.buscar) {
      for (const espera of this.o.esperasBusquedaMs) {
        await esperar(espera);
        let id: string | null;
        try {
          id = await c.buscar(t);
        } catch {
          continue;
        }
        if (id) {
          await this.aceptarId(c, t, id, null, { cobrable: true, nota: 'confirmado buscándolo tras un envío incierto' });
          await this.limpiar(item);
          return;
        }
      }
      // Buscado dos veces y no está: NO llegó. Reintentar no arriesga una subida doble.
      // Va al final de la cola, para darle tiempo a la plataforma de recuperarse.
      item.intentos++;
      b.volverAPendiente(t.llave);
      if (item.intentos < 3) {
        this.listos.push(item);
        return;
      }
      b.marcarError(t.llave, `la plataforma falló ${item.intentos} veces (${motivo}); se buscó y no quedó: se puede reintentar con --reintentar`);
      this.avisar(`«${t.archivo.nombre}» queda en ERROR: la plataforma falló ${item.intentos} veces y no lo recibió.`, 'aviso');
      this.desenlace(false);
      await this.limpiar(item);
      return;
    }
    b.marcarRevisar(t.llave, `envío incierto (${motivo}): revisa en la plataforma si quedó`, true);
    this.avisar(`«${t.archivo.nombre}» queda POR REVISAR: ${motivo}.`, 'aviso');
    this.desenlace(false);
    await this.limpiar(item);
  }

  private async resolverExistente(c: Carril, item: Item, idInformado: string | null): Promise<void> {
    const t = item.tarea;
    let id = idInformado;
    if (!id && c.buscar) id = await c.buscar(t).catch(() => null);
    if (!id) {
      this.d.bitacora.marcarRevisar(t.llave, 'la plataforma dice que ya existe y no se pudo saber su ID', true);
      this.desenlace(false);
      await this.limpiar(item);
      return;
    }
    // Si es el primer intento del robot, lo subió otra persona: se escribe pero no se cobra.
    const propio = (this.d.bitacora.obtener(t.llave)?.intentos ?? 1) > 1;
    await this.aceptarId(c, t, id, null, {
      cobrable: propio,
      nota: propio ? 'ya estaba: lo subió el robot en un intento anterior' : 'ya estaba en la plataforma (no lo subió el robot)',
    });
    await this.limpiar(item);
  }

  private revisarBloque(): void {
    const rango = rangoDelCorte(this.ahora(), this.o.corte);
    const n = this.d.bitacora.contarSubidos(rango.desde, rango.hasta);
    const v = valorar(n, this.o.tarifa);
    if (v.resto === 0 && v.bloques > 0 && v.bloques !== this.ultimoBloqueAvisado) {
      this.ultimoBloqueAvisado = v.bloques;
      this.avisar(`Bloque ${v.bloques} completo: +${pesos(this.o.tarifa.valorPorBloque)} (total del corte: ${pesos(v.valor)}).`, 'bien');
      void this.auditoriaContinua();
    }
  }

  private async evidencia(t: Tarea, texto: string): Promise<void> {
    const dia = fechaHora(this.ahora()).slice(0, 10);
    const dir = join(this.o.carpetaEvidencias, dia);
    await mkdir(dir, { recursive: true });
    const nombre = t.archivo.nombre.replace(/[^\w.-]+/g, '_');
    await writeFile(join(dir, `${nombre}.txt`), texto, 'utf8').catch(() => undefined);
  }

  // ── Descargas ─────────────────────────────────────────────────────────────

  /** Cada archivo en su propia carpeta y con su nombre original: así lo recibe la plataforma. */
  private rutaEnCache(t: Tarea): string {
    const h = createHash('sha1').update(t.llave).digest('hex').slice(0, 12);
    // eslint-disable-next-line no-control-regex
    return join(this.o.carpetaCache, h, t.archivo.nombre.replace(/[<>:"/\\|?*\x00-\x1f]+/g, '_'));
  }

  private async revisarDisco(): Promise<void> {
    try {
      const s = await statfs(this.o.carpetaCache);
      const libreMb = (Number(s.bavail) * Number(s.bsize)) / 1048576;
      const lleno = libreMb < 1024;
      if (lleno && !this.discoLleno) this.avisar(`Disco casi lleno (${Math.round(libreMb)} MB libres): se frenan las descargas.`, 'aviso');
      this.discoLleno = lleno;
    } catch {
      this.discoLleno = false;
    }
  }

  private async descargador(): Promise<void> {
    let ultimaRevision = 0;
    while (!this.fin) {
      if (this.ahora() - ultimaRevision > 10_000) {
        ultimaRevision = this.ahora();
        await this.revisarDisco();
      }
      const capacidad = Math.max(2, 2 * this.estadoReg.objetivo);
      const lleno = this.listos.length + this.descargando >= capacidad || this.descargando >= this.o.descargasSimultaneas;
      if (this.parando || this.discoLleno || this.pendientes.length === 0 || lleno) {
        await this.senal.esperar(500);
        continue;
      }
      const t = this.pendientes.shift()!;
      this.descargando++;
      void this.descargar(t).finally(() => {
        this.descargando--;
        this.senal.avisar();
      });
    }
  }

  private async descargar(t: Tarea): Promise<void> {
    const b = this.d.bitacora;
    const destino = this.rutaEnCache(t);
    for (let intento = 1; intento <= 3; intento++) {
      try {
        const r = await this.d.fuente.descargar(t.archivo, destino);
        if (t.archivo.md5 && r.md5 !== t.archivo.md5) {
          if (intento < 3) continue;
          b.marcarError(t.llave, 'archivo dañado en Drive: la huella (MD5) no cuadra tras 3 descargas');
          this.desenlace(false);
          await rm(dirname(destino), { recursive: true, force: true }).catch(() => undefined);
          return;
        }
        b.marcarDescargado(t.llave, destino);
        this.listos.push({ tarea: t, rutaLocal: destino, md5: r.md5, tamano: r.tamano, intentos: 0 });
        this.senal.avisar();
        return;
      } catch (e) {
        if (e instanceof ErrorHttp && e.estado === 404) {
          b.marcarError(t.llave, 'el archivo ya no está en Drive');
          return;
        }
        if (esPasajero(e) && intento < 3) {
          await esperar(1_000 * intento);
          continue;
        }
        const veces = (this.descargasFallidas.get(t.llave) ?? 0) + 1;
        this.descargasFallidas.set(t.llave, veces);
        if (esPasajero(e) && veces < 3) {
          this.pendientes.push(t);
          this.avisar(`No se pudo descargar «${t.archivo.nombre}» (${(e as Error).message}); se reintenta más tarde.`, 'aviso');
        } else {
          b.marcarError(t.llave, `no se pudo descargar: ${(e as Error).message}`);
          this.desenlace(false);
        }
        return;
      }
    }
  }

  // ── Escritura en la hoja ──────────────────────────────────────────────────

  escribirPendientes(): Promise<void> {
    if (this.escribiendo) return this.escribiendo;
    this.escribiendo = this.escribirAhora().finally(() => {
      this.escribiendo = null;
    });
    return this.escribiendo;
  }

  private async escribirAhora(): Promise<void> {
    const b = this.d.bitacora;
    const pendientes = b.pendientesDeEscribir().filter((r) => !this.noUbicadas.has(r.llave));
    for (let i = 0; i < pendientes.length; i += 50) {
      const trozo = pendientes.slice(i, i + 50);
      const lote: Escritura[] = trozo.map((r) => ({
        llave: r.llave,
        id: r.idPlataforma && (r.estado === 'SUBIDO' || r.estado === 'VALIDADO') ? r.idPlataforma : '',
        estado: textoEstado(r),
        fecha: fechaHora(r.subidoEn ?? r.actualizadoEn),
      }));
      let informe;
      try {
        informe = await this.d.hoja.escribir(lote);
      } catch (e) {
        this.avisar(`No se pudo escribir en la hoja (${(e as Error).message}); se reintenta en unos segundos.`, 'aviso');
        return;
      }
      const porLlave = new Map(trozo.map((r) => [r.llave, r]));
      const idDe = new Map(lote.map((e) => [e.llave, e.id]));
      for (const c of informe.confirmadas) b.marcarEscrito(c.llave, firmaDeEscritura(porLlave.get(c.llave)!));
      for (const l of informe.noEncontradas) {
        this.noUbicadas.add(l);
        this.avisar(`La fila de «${porLlave.get(l)?.nombre}» ya no está en la hoja: su ID ${idDe.get(l) || '(sin ID)'} queda en la bitácora y en el informe.`, 'aviso');
      }
      for (const l of informe.ambiguas) {
        this.noUbicadas.add(l);
        this.avisar(`«${porLlave.get(l)?.nombre}» aparece ahora en varias filas: no se escribe para no adivinar.`, 'aviso');
      }
      for (const nc of informe.noConfirmadas) {
        this.noUbicadas.add(nc.llave);
        if (idDe.get(nc.llave) === '') {
          this.avisar(`«${porLlave.get(nc.llave)?.nombre}»: ${nc.motivo} (alguien la resolvió a mano).`, 'aviso');
        } else {
          this.critico(`hoja, «${porLlave.get(nc.llave)?.nombre}»: ${nc.motivo}`);
        }
      }
    }
  }

  // ── Auditoría ─────────────────────────────────────────────────────────────

  private carrilConConsulta(): Carril | null {
    return this.ordenActivo().find((c) => c.consultar) ?? null;
  }

  async auditoriaContinua(tamanoMuestra = this.d.auditor.opciones.muestraPorBloque): Promise<void> {
    if (this.auditando) return;
    this.auditando = true;
    try {
      await this.escribirPendientes();
      const tabla = await this.d.hoja.leer();
      const { criticos, avisos } = this.d.auditor.cuadrar(tabla);
      for (const c of criticos) this.critico(`cuadre hoja ↔ bitácora: ${c}`);
      for (const a of avisos) this.avisar(`Cuadre: ${a}.`, 'aviso');
      const c = this.carrilConConsulta();
      if (!c) return;
      let muestra = this.d.auditor.elegirMuestra(tamanoMuestra);
      let fallas = 0;
      for (const r of muestra) if ((await this.verificar(c, r.llave, r.idPlataforma!, r.nombre)) === false) fallas++;
      if (fallas > 0) {
        // Una falla en la muestra: se revisa una muestra adicional del doble.
        muestra = this.d.auditor.elegirMuestra(tamanoMuestra * 2);
        for (const r of muestra) await this.verificar(c, r.llave, r.idPlataforma!, r.nombre);
      }
    } catch (e) {
      this.avisar(`La auditoría no pudo completarse: ${(e as Error).message}`, 'aviso');
    } finally {
      this.auditando = false;
    }
  }

  // ── La corrida ────────────────────────────────────────────────────────────

  async correr(prep: Preparacion): Promise<Resumen> {
    this.inicio = this.ahora();
    this.pendientes = [...prep.aSubir];
    this.yaTenianId = prep.emparejado.yaSubidas.length;
    await mkdir(this.o.carpetaCache, { recursive: true });

    const relojes = [
      setInterval(() => this.d.medidor.medir(), 1_000),
      setInterval(() => this.regular(), this.o.intervaloReguladorMs),
      setInterval(() => void this.escribirPendientes(), this.o.intervaloEscrituraMs),
      setInterval(() => void this.auditoriaContinua(), this.o.intervaloAuditoriaMs),
      setInterval(() => this.crearTrabajadoresNuevos(), 1_000),
    ];
    this.crearTrabajadoresNuevos();
    if (this.ordenActivo().length === 0) this.avisar('Esperando a que alguna ventana tenga la sesión lista…', 'info');

    try {
      await this.resolverDudosas(prep.dudosas);
      const descargas = this.descargador();
      while (!(this.nadaMasPorHacer() || (this.parando && this.enCurso.size === 0))) {
        await this.senal.esperar(1_000);
      }
      this.fin = true;
      this.senal.avisar();
      await Promise.all([descargas, ...this.trabajadores.values()]);
    } finally {
      for (const r of relojes) clearInterval(r);
    }

    // Lo que quedó descargado sin subir vuelve a PENDIENTE para la próxima corrida.
    for (const item of this.listos) {
      if (this.estado(item.tarea) === 'DESCARGADO') this.d.bitacora.volverAPendiente(item.tarea.llave);
      await this.limpiar(item);
    }
    await this.escribirPendientes();
    await this.auditoriaContinua(this.parando ? 0 : this.d.auditor.opciones.muestraDeCierre);
    await this.escribirPendientes();
    this.terminado = true;
    return this.resumen();
  }

  private async resolverDudosas(dudosas: Tarea[]): Promise<void> {
    if (dudosas.length === 0) return;
    this.dudasPorResolver = dudosas.length;
    this.avisar(`${dudosas.length} archivos quedaron a mitad de subida en la corrida anterior: se buscan en la plataforma antes de seguir.`, 'aviso');
    for (const t of dudosas) {
      let c: Carril | undefined;
      while (!(c = this.ordenActivo()[0]) && !this.parando) await this.senal.esperar(1_000);
      if (!c) break;
      try {
        if (!c.buscar) {
          this.d.bitacora.marcarRevisar(t.llave, 'se cortó mientras subía en una corrida anterior: revisa en la plataforma si quedó', true);
        } else {
          const id = await c.buscar(t);
          if (id) await this.aceptarId(c, t, id, null, { cobrable: true, nota: 'recuperado tras un corte' });
          else {
            this.d.bitacora.volverAPendiente(t.llave);
            this.pendientes.unshift(t);
          }
        }
      } catch (e) {
        this.d.bitacora.marcarRevisar(t.llave, `no se pudo confirmar tras el corte: ${(e as Error).message}`, true);
      } finally {
        this.dudasPorResolver--;
      }
    }
  }

  resumen(): Resumen {
    return {
      duracionMs: this.ahora() - this.inicio,
      subidosEnLaCorrida: this.d.bitacora.contarSubidos(this.inicio, Number.MAX_SAFE_INTEGER),
      estados: this.d.bitacora.resumen(),
      criticos: this.d.auditor.criticos,
      atajados: this.d.auditor.atajados,
      certificacion: this.d.auditor.certificacion(),
      cuadre: this.d.auditor.ultimoCuadre,
      noUbicadas: [...this.noUbicadas],
      interrumpida: this.parando,
    };
  }

  // ── Para el tablero ───────────────────────────────────────────────────────

  instantanea(): Instantanea {
    const ahora = this.ahora();
    const b = this.d.bitacora;
    const rango = rangoDelCorte(ahora, this.o.corte);
    const fin = Number.MAX_SAFE_INTEGER;
    const ventanaRitmo = Math.min(5 * 60_000, Math.max(1, ahora - this.inicio));
    const activos = this.activos();
    const pc = this.d.medidor.ultimaMuestra();
    let estado: Instantanea['estado'] = 'trabajando';
    let motivo: string | null = null;
    if (this.terminado) estado = 'terminado';
    else if (this.parando) estado = 'terminando';
    else if (this.pausaCritica) [estado, motivo] = ['critico', this.pausaCritica];
    else if (this.pausaAlarma) [estado, motivo] = ['alarma', this.pausaAlarma];
    else if (this.pausaManual) [estado, motivo] = ['pausado', 'pausa a mano'];
    else if (this.ordenActivo().length === 0) [estado, motivo] = ['sin_sesiones', 'ninguna ventana tiene la sesión lista'];
    return {
      modo: this.d.grupo.modo,
      plataforma: this.d.receta.nombre,
      inicio: this.inicio,
      ahora,
      estado,
      motivoParada: motivo,
      objetivo: this.estadoReg.objetivo,
      minimo: this.o.minimo,
      maximo: this.o.maximo,
      disponibles: this.ordenActivo().length,
      sesiones: this.d.grupo.sesiones().map((s) => ({
        ...s,
        carriles: this.d.grupo.carriles(s.nombre).map((c) => {
          const st = this.statsCarril.get(c.nombre);
          return {
            nombre: c.nombre,
            activo: activos.has(c.nombre),
            archivo: this.enCurso.get(c.nombre)?.archivo ?? null,
            hechos: st?.hechos ?? 0,
            promedioMs: st && st.hechos ? st.ms / st.hechos : null,
          };
        }),
      })),
      conteo: {
        corrida: b.contarSubidos(this.inicio, fin),
        hoy: b.contarSubidos(inicioDelDia(ahora), fin),
        corte: b.contarSubidos(rango.desde, rango.hasta),
        total: b.contarSubidos(0, fin),
        etiquetaCorte: rango.etiqueta,
      },
      tarifa: this.o.tarifa,
      ritmo: (b.contarSubidos(ahora - ventanaRitmo, fin) * 60_000) / ventanaRitmo,
      porSubir: this.pendientes.length + this.listos.length + this.descargando + this.enCurso.size,
      auditor: {
        criticos: this.d.auditor.criticos,
        atajados: this.d.auditor.atajados,
        revisadosAntes: this.d.auditor.revisadosAntes,
        revisadosDespues: this.d.auditor.revisadosDespues,
        certificacion: this.d.auditor.certificacion(),
        cuadre: this.d.auditor.ultimoCuadre,
        fallasRecientes: this.d.auditor.proporcionDeFallas(),
      },
      estados: b.resumen(),
      yaTenianId: this.yaTenianId,
      ultimos: b.ultimosSubidos(3).map((r) => ({ nombre: r.nombre, id: r.idPlataforma ?? '' })),
      pc: { cpu: pc.cpu, memoriaLibreMb: pc.memoriaLibreMb, memoriaPorUnidadMb: this.d.grupo.memoriaPorUnidadMb() },
      regulador: this.ultimoMotivoReg,
      avisos: this.avisos.slice(-6),
    };
  }
}
