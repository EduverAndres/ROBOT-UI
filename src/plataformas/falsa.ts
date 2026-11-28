/**
 * Receta de la plataforma falsa «moderna» (pruebas y demostración).
 * Es el modelo de cómo se escribe la receta de la plataforma real.
 */

import { definirPlataforma } from '../receta.ts';

export default ({ url = 'http://127.0.0.1:8790' }: { url?: string } = {}) =>
  definirPlataforma({
    nombre: 'falsa',
    urlBase: url,
    urlInicial: `${url}/documentos/nuevo`,
    formatoId: /^\d{6}$/,
    limiteMB: 20,

    // ── Cómo se reconoce cada pantalla ──
    pantallas: {
      inicial: { url: /\/documentos\/nuevo/, ve: ['#formulario'], noVe: ['#aviso', '#captcha'] },
      aviso: { ve: ['#aviso'] },
      captcha: { ve: ['#captcha'] },
      confirmacion: { ve: ['#confirmacion'] },
      errorValidacion: { ve: ['#resultado .error'] },
      sesionVencida: { url: /\/login/ },
    },
    avisos: [{ pantalla: 'aviso', cerrar: '#cerrar-aviso' }],

    // ── Modo ventanas: los pasos, como los haría una persona ──
    pasos: [
      { en: 'inicial', llenar: { '#asunto': 'col:ASUNTO' } },
      { en: 'inicial', archivo: '#archivo' },
      { en: 'inicial', enviar: '#guardar' },
    ],
    id: { de: 'respuesta', url: /\/api\/documentos$/, campo: 'data.id', campoNombre: 'data.filename' },
    mensajeError: '#resultado .error',

    // ── Modo directo: el mismo envío que hace la página ──
    directo: {
      ficha: {
        get: '/documentos/nuevo',
        cabecera: { nombre: 'X-CSRF-Token', selector: 'meta[name=csrf-token]', atributo: 'content' },
      },
      envio: { post: '/api/documentos', archivo: 'archivo', campos: { asunto: 'col:ASUNTO' } },
      id: { de: 'json', campo: 'data.id', campoNombre: 'data.filename' },
      yaExiste: /Ya existe un documento/,
      fichaVencida: { estados: [419] },
      sesionVencida: { estados: [401] },
    },

    // ── Para el auditor ──
    consultar: { get: (id) => `/api/documentos/${id}`, nombre: { de: 'json', campo: 'data.filename' } },
    buscar: {
      get: ({ nombre }) => `/api/documentos?nombre=${encodeURIComponent(nombre)}`,
      id: { de: 'json', campo: 'data.0.id' },
    },
  });
