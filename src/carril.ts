/**
 * Un carril es quien sube un archivo: una ventana (modo ventanas) o un envío
 * simultáneo de una sesión (modo directo). El orquestador no sabe cuál es.
 *
 * Los errores dicen SI EL ARCHIVO PUDO LLEGAR a la plataforma, que es lo que
 * decide qué se hace después sin arriesgar una subida doble.
 */

import type { Tarea } from './tipos.ts';

/** Lo que va a salir, armado, para que el auditor lo revise antes del envío. */
export interface EnvioArmado {
  /** Campo → valor tal como se va a enviar (o como quedó escrito en el formulario). */
  campos: Record<string, string>;
  /** Campo → valor que pide la receta según la hoja. */
  esperados: Record<string, string>;
  /** Nombre del archivo tal como lo va a recibir la plataforma. */
  archivoNombre: string;
  rutaLocal: string;
}

/** El auditor revisa lo armado; si no cuadra, lanza `AtajadoError`. Si cuadra, marca SUBIENDO. */
export type Autorizar = (armado: EnvioArmado) => void;

export interface ResultadoSubida {
  id: string;
  /** El nombre que la plataforma dice haber registrado, si lo muestra. */
  nombreRegistrado: string | null;
  latenciaMs: number;
  /** Respuesta cruda (recortada) como evidencia. */
  crudo: string;
}

export type ResultadoConsulta =
  | { tipo: 'encontrado'; nombre: string | null }
  | { tipo: 'no_encontrado' }
  | { tipo: 'no_se_pudo'; motivo: string };

export interface Carril {
  readonly nombre: string;
  readonly sesion: string;
  subir(t: Tarea, rutaLocal: string, autorizar: Autorizar): Promise<ResultadoSubida>;
  /** Consultar en la plataforma qué archivo tiene un ID (para el auditor). */
  consultar?(id: string): Promise<ResultadoConsulta>;
  /** Buscar si el archivo ya está en la plataforma; devuelve su ID o null. */
  buscar?(t: Tarea): Promise<string | null>;
}

// ── Errores ─────────────────────────────────────────────────────────────────

/** Base: `llego` = el archivo pudo llegar a la plataforma. */
export class FallaDeSubida extends Error {
  readonly llego: 'no' | 'quizas' | 'si';
  constructor(mensaje: string, llego: 'no' | 'quizas' | 'si') {
    super(mensaje);
    this.name = 'FallaDeSubida';
    this.llego = llego;
  }
}

/** El auditor no autorizó el envío: no salió nada. */
export class AtajadoError extends FallaDeSubida {
  constructor(motivo: string) {
    super(motivo, 'no');
    this.name = 'AtajadoError';
  }
}

/** La sesión venció: hay que volver a iniciar sesión en esa ventana. */
export class SesionVencidaError extends FallaDeSubida {
  constructor(mensaje = 'la sesión venció') {
    super(mensaje, 'no');
    this.name = 'SesionVencidaError';
  }
}

/** La plataforma pidió calma (429). No se creó nada. */
export class FrenoError extends FallaDeSubida {
  readonly esperaMs: number;
  constructor(esperaMs: number) {
    super(`la plataforma pidió esperar ${Math.round(esperaMs / 1000)} s`, 'no');
    this.name = 'FrenoError';
    this.esperaMs = esperaMs;
  }
}

/** La plataforma rechazó el archivo (validación, formato, tamaño). No se creó nada. */
export class RechazoError extends FallaDeSubida {
  constructor(mensaje: string) {
    super(mensaje, 'no');
    this.name = 'RechazoError';
  }
}

/** Falla pasajera ANTES de enviar (red, carga lenta): se puede reintentar sin riesgo. */
export class FallaAntesDeEnviarError extends FallaDeSubida {
  constructor(mensaje: string) {
    super(mensaje, 'no');
    this.name = 'FallaAntesDeEnviarError';
  }
}

/** Se envió y no se sabe si llegó (conexión cortada, 5xx, respuesta sin ID). */
export class EnvioInciertoError extends FallaDeSubida {
  readonly crudo: string;
  constructor(mensaje: string, crudo = '') {
    super(mensaje, 'quizas');
    this.name = 'EnvioInciertoError';
    this.crudo = crudo;
  }
}

/** La plataforma dice que ya existe: llegó antes. */
export class YaExisteError extends FallaDeSubida {
  readonly idInformado: string | null;
  constructor(mensaje: string, idInformado: string | null = null) {
    super(mensaje, 'si');
    this.name = 'YaExisteError';
    this.idInformado = idInformado;
  }
}

/** Modo ventanas: una pantalla que la receta no conoce, o un captcha. Pausa esa ventana. */
export class PantallaDesconocidaError extends FallaDeSubida {
  readonly captura: string | null;
  constructor(mensaje: string, llego: 'no' | 'quizas', captura: string | null = null) {
    super(mensaje, llego);
    this.name = 'PantallaDesconocidaError';
    this.captura = captura;
  }
}

export class CaptchaError extends FallaDeSubida {
  constructor(llego: 'no' | 'quizas') {
    super('la plataforma pide un captcha: resuélvelo en la ventana', llego);
    this.name = 'CaptchaError';
  }
}
