/**
 * La receta de una plataforma: lo ÚNICO que cambia de una plataforma a otra.
 *
 * Describe sus pantallas (por su huella), los pasos del modo ventanas, el
 * envío del modo directo, de dónde sale el ID y cómo consultarlo después.
 * Se escribe a partir de las capturas del operador y de `robot aprender`.
 */

import { normalizarTexto } from './emparejar.ts';
import type { Tarea } from './tipos.ts';

/** Cómo se reconoce una pantalla. Todo lo indicado tiene que cumplirse. */
export interface Huella {
  /** La dirección de la página. */
  url?: RegExp;
  /** Selectores que tienen que estar visibles. */
  ve?: string[];
  /** Selectores que NO pueden estar visibles. */
  noVe?: string[];
}

/**
 * De dónde sale un valor:
 * - «col:ASUNTO»        → la columna ASUNTO de la fila
 * - «archivo:nombre»    → el nombre del archivo (con extensión)
 * - «archivo:llave»     → la llave (nombre normalizado, sin extensión si así se configuró)
 * - «archivo:ruta»      → carpeta/archivo dentro del origen
 * - cualquier otro texto → ese texto tal cual
 */
export type Valor = string;

export type Paso =
  | { en: string; llenar: Record<string, Valor> }
  | { en: string; elegir: Record<string, Valor> }
  | { en: string; archivo: string }
  | { en: string; clic: string }
  /** El envío final: solo se pulsa con el visto bueno del auditor, y una sola vez. */
  | { en: string; enviar: string };

/** Modo ventanas: de dónde sale el ID. */
export type IdVentana =
  | { de: 'respuesta'; url: RegExp; campo: string; campoNombre?: string }
  | { de: 'pagina'; selector: string; patron?: RegExp; selectorNombre?: string };

/** Modo directo: de dónde sale el ID en la respuesta del servidor. */
export type IdDirecto =
  | { de: 'json'; campo: string; campoNombre?: string }
  | { de: 'html'; selector?: string; patron?: RegExp; selectorNombre?: string; patronNombre?: RegExp }
  | { de: 'redireccion'; patron: RegExp };

export type NombreConsultado =
  | { de: 'json'; campo: string }
  | { de: 'html'; selector?: string; patron?: RegExp };

export interface RecetaDirecta {
  /**
   * Página que se pide antes de cada envío para copiar los campos ocultos
   * (`__VIEWSTATE`, `_token`…) o la ficha CSRF. Se lee sin dibujarla.
   */
  ficha?: {
    get: string;
    /** Copiar todos los `<input type=hidden>` del formulario. */
    ocultos?: boolean;
    /** Selector del formulario del que se copian los ocultos (si hay varios). */
    formulario?: string;
    /** Ficha que va en una cabecera: nombre de la cabecera y de dónde sale. */
    cabecera?: { nombre: string; selector: string; atributo: string };
  };
  envio: {
    post: string;
    /** Nombre del campo del archivo en el formulario. */
    archivo: string;
    campos: Record<string, Valor>;
    cabeceras?: Record<string, string>;
  };
  id: IdDirecto;
  /** La respuesta dice que el documento ya existe. */
  yaExiste?: RegExp;
  /** Mensaje de rechazo en una respuesta 200 (con un grupo que captura el texto). */
  rechazo?: RegExp;
  /** La ficha venció (CSRF/ViewState): se pide otra y se repite UNA vez. */
  fichaVencida?: { estados?: number[]; texto?: RegExp };
  /** Cómo se reconoce que la sesión venció. Por omisión: 401 o redirección a /login. */
  sesionVencida?: { estados?: number[]; url?: RegExp; texto?: RegExp };
}

/** Consulta liviana (GET con la sesión) que sirve en los dos modos. */
export interface Consulta {
  get: (id: string) => string;
  nombre: NombreConsultado;
}

export interface Busqueda {
  get: (t: { nombre: string; llave: string }) => string;
  id: IdDirecto;
}

export interface Receta {
  nombre: string;
  urlBase: string;
  /** Dirección de la pantalla inicial: se vuelve a ella sin pasar por menús. */
  urlInicial: string;
  /** Formato del ID que devuelve la plataforma. Uno que no cuadre es alarma. */
  formatoId: RegExp;
  limiteMB?: number;
  /** Extensiones permitidas, en minúsculas y sin punto. Vacío = todas. */
  extensiones?: string[];

  /** Pantallas por nombre. `inicial` es obligatoria. Nombres reservados:
   *  confirmacion, sesionVencida, captcha, errorValidacion, yaExiste, mantenimiento. */
  pantallas: Record<string, Huella>;
  /** Avisos que se pueden cerrar sin riesgo (cookies, novedades). */
  avisos?: { pantalla: string; cerrar: string }[];
  pasos: Paso[];
  id: IdVentana;
  /** Selector del mensaje de error de validación (modo ventanas). */
  mensajeError?: string;

  directo?: RecetaDirecta;
  /** Consultar qué archivo tiene un ID ya subido (lo usa el auditor, en los dos modos). */
  consultar?: Consulta;
  /** Buscar si un archivo ya está en la plataforma (para envíos inciertos). */
  buscar?: Busqueda;
  /** Patrones de direcciones a bloquear además de imágenes, fuentes y analítica. */
  bloquear?: string[];
  /** No bloquear nada (si la plataforma lo necesita todo). */
  noBloquear?: boolean;
}

/** Una receta es la receta, o una función que la arma con la dirección indicada en robot.toml. */
export type ModuloReceta = Receta | ((o: { url?: string }) => Receta);

export function definirPlataforma(r: Receta): Receta {
  const fallas: string[] = [];
  if (!r.pantallas['inicial']) fallas.push('falta la pantalla «inicial»');
  const enviar = r.pasos.filter((p) => 'enviar' in p);
  if (r.pasos.length > 0 && enviar.length !== 1) fallas.push('los pasos deben tener exactamente un «enviar»');
  for (const p of r.pasos) {
    if (!r.pantallas[p.en]) fallas.push(`un paso dice «en: ${p.en}» y esa pantalla no está definida`);
  }
  for (const a of r.avisos ?? []) {
    if (!r.pantallas[a.pantalla]) fallas.push(`el aviso «${a.pantalla}» no tiene pantalla definida`);
  }
  if (!r.urlInicial.startsWith(r.urlBase)) fallas.push('urlInicial debe empezar por urlBase');
  if (fallas.length > 0) throw new Error(`La receta «${r.nombre}» tiene problemas:\n- ${fallas.join('\n- ')}`);
  return r;
}

/** Busca una columna de la fila sin importar mayúsculas ni tildes. */
export function valorDeColumna(valores: Record<string, string>, columna: string): string | undefined {
  if (columna in valores) return valores[columna];
  const buscada = normalizarTexto(columna);
  for (const [k, v] of Object.entries(valores)) if (normalizarTexto(k) === buscada) return v;
  return undefined;
}

export function resolverValor(v: Valor, t: Tarea): string {
  if (v.startsWith('col:')) {
    const columna = v.slice(4);
    const x = valorDeColumna(t.fila.valores, columna);
    if (x === undefined) throw new Error(`La receta pide la columna «${columna}» y la hoja no la tiene.`);
    return x;
  }
  switch (v) {
    case 'archivo:nombre':
      return t.archivo.nombre;
    case 'archivo:llave':
      return t.llave;
    case 'archivo:ruta':
      return t.archivo.ruta;
    default:
      return v;
  }
}

/** Lee «data.items.0.id» de un objeto. */
export function leerCampo(objeto: unknown, camino: string): unknown {
  let actual: unknown = objeto;
  for (const parte of camino.split('.')) {
    if (actual === null || actual === undefined) return undefined;
    actual = (actual as Record<string, unknown>)[parte];
  }
  return actual;
}

/** «2 o más espacios», saltos, etc. → un espacio; mayúsculas y sin tildes (para comparar nombres). */
export function mismoNombre(a: string, b: string): boolean {
  return normalizarTexto(a) === normalizarTexto(b);
}

export function extension(nombre: string): string {
  const i = nombre.lastIndexOf('.');
  return i > 0 ? nombre.slice(i + 1).toLowerCase() : '';
}
