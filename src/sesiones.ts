/**
 * El grupo de sesiones del que salen los carriles. Lo implementan:
 * - las ventanas de Edge que abre el operador (modo ventanas y modo directo), y
 * - sesiones que inician solas (pruebas y demostración, `GrupoDirectoAuto`).
 * El orquestador solo lee el estado de cada sesión y pide sus carriles.
 */

import { CarrilDirecto, ClienteDirecto, SesionHttp, type OpcionesDirecto } from './directo.ts';
import type { Carril } from './carril.ts';
import type { Receta } from './receta.ts';

export type EstadoSesion = 'lista' | 'vencida' | 'esperando' | 'pausada' | 'cerrada';

export interface InfoSesion {
  nombre: string;
  estado: EstadoSesion;
  detalle: string;
}

export interface GrupoDeSesiones {
  readonly modo: 'directo' | 'ventanas';
  sesiones(): InfoSesion[];
  /** Los carriles de una sesión (modo directo: varios; modo ventanas: uno). */
  carriles(sesion: string): Carril[];
  /** Un carril notó que la sesión venció: el grupo avisa y espera a que el operador entre de nuevo. */
  avisarVencida(sesion: string): void;
  /** Una pantalla desconocida o un captcha: la sesión queda pausada hasta que el operador la deje en la inicial. */
  pausar(sesion: string, motivo: string): void;
  /** Tecla +: abrir otra ventana (si el grupo puede). */
  abrirOtra?(): Promise<void>;
  /** Lo que gasta una unidad más (ventana), para el regulador. 0 en modo directo. */
  memoriaPorUnidadMb(): number;
  cerrar(): Promise<void>;
}

/**
 * Sesiones del modo directo que inician solas con una función de ingreso.
 * Sirve para las pruebas y la demostración contra la plataforma falsa; en el
 * trabajo real las sesiones salen de las ventanas donde el operador inició sesión.
 */
export class GrupoDirectoAuto implements GrupoDeSesiones {
  readonly modo = 'directo' as const;
  private readonly receta: Receta;
  private readonly porSesion: number;
  private readonly ingresar: () => Promise<Record<string, string>>;
  private readonly cliente: ClienteDirecto;
  private readonly lista = new Map<string, { http: SesionHttp; estado: EstadoSesion; detalle: string; carriles: Carril[] }>();
  /** Cuánto tarda «el operador» en volver a entrar (pruebas). */
  esperaReingresoMs = 50;
  reingresos = 0;

  constructor(receta: Receta, porSesion: number, ingresar: () => Promise<Record<string, string>>, o: OpcionesDirecto = {}) {
    this.receta = receta;
    this.porSesion = porSesion;
    this.ingresar = ingresar;
    this.cliente = new ClienteDirecto(receta, o);
  }

  async abrir(cantidad: number): Promise<void> {
    for (let i = 1; i <= cantidad; i++) {
      const nombre = `V${this.lista.size + 1}`;
      const http = new SesionHttp(nombre, 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) RobotSubidas', await this.ingresar());
      const carriles: Carril[] = [];
      for (let k = 1; k <= this.porSesion; k++) carriles.push(new CarrilDirecto(`${nombre}·${k}`, http, this.cliente, this.receta));
      this.lista.set(nombre, { http, estado: 'lista', detalle: '', carriles });
    }
  }

  sesiones(): InfoSesion[] {
    return [...this.lista].map(([nombre, s]) => ({ nombre, estado: s.estado, detalle: s.detalle }));
  }

  carriles(sesion: string): Carril[] {
    return this.lista.get(sesion)?.carriles ?? [];
  }

  avisarVencida(sesion: string): void {
    const s = this.lista.get(sesion);
    if (!s || s.estado !== 'lista') return;
    s.estado = 'vencida';
    s.detalle = 'volviendo a entrar';
    setTimeout(async () => {
      s.http.reemplazar(await this.ingresar());
      s.estado = 'lista';
      s.detalle = '';
      this.reingresos++;
    }, this.esperaReingresoMs);
  }

  pausar(sesion: string, motivo: string): void {
    const s = this.lista.get(sesion);
    if (s) {
      s.estado = 'pausada';
      s.detalle = motivo;
    }
  }

  memoriaPorUnidadMb(): number {
    return 0;
  }

  async cerrar(): Promise<void> {
    for (const s of this.lista.values()) s.estado = 'cerrada';
  }
}
