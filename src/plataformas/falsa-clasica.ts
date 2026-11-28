/**
 * Receta de la plataforma falsa «clásica»: SIN API. Formulario de página
 * completa con campos ocultos tipo ASP.NET (__VIEWSTATE); el ID vuelve en el
 * HTML de la página de respuesta o en una redirección.
 */

import { definirPlataforma } from '../receta.ts';

export default ({ url = 'http://127.0.0.1:8790' }: { url?: string } = {}) =>
  definirPlataforma({
    nombre: 'falsa-clasica',
    urlBase: url,
    urlInicial: `${url}/documentos/nuevo`,
    formatoId: /^\d{6}$/,
    limiteMB: 20,

    pantallas: {
      inicial: { url: /\/documentos\/nuevo/, ve: ['#form1'], noVe: ['#lblError'] },
      confirmacion: { ve: ['#confirmacion'] },
      errorValidacion: { ve: ['#lblError'] },
      sesionVencida: { url: /\/login/ },
    },
    pasos: [
      { en: 'inicial', llenar: { '#txtAsunto': 'col:ASUNTO' } },
      { en: 'inicial', archivo: '#fuArchivo' },
      { en: 'inicial', enviar: '#btnGuardar' },
    ],
    id: { de: 'pagina', selector: '#radicado', selectorNombre: '#nombre' },
    mensajeError: '#lblError',

    directo: {
      // Los campos ocultos del formulario se copian antes de cada envío.
      ficha: { get: '/documentos/nuevo', ocultos: true, formulario: '#form1' },
      envio: {
        post: '/documentos/nuevo',
        archivo: 'fuArchivo',
        campos: { txtAsunto: 'col:ASUNTO', btnGuardar: 'Guardar' },
      },
      // Sirve tanto si muestra el radicado como si redirige a /documento/ID.
      id: { de: 'html', selector: '#radicado', selectorNombre: '#nombre' },
      yaExiste: /Ya existe un documento/,
      rechazo: /<span[^>]*id="lblError"[^>]*>([^<]+)</,
      fichaVencida: { texto: /La página expiró/ },
      sesionVencida: { url: /\/login/ },
    },

    consultar: { get: (id) => `/documento/${id}`, nombre: { de: 'html', selector: '#nombre' } },
    buscar: {
      get: ({ nombre }) => `/documentos/buscar?nombre=${encodeURIComponent(nombre)}`,
      id: { de: 'html', selector: '#radicado' },
    },
  });
