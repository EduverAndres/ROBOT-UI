import { test } from 'node:test';
import assert from 'node:assert/strict';
import { dibujar } from '../src/tablero.ts';
import { dictaminar } from '../src/margen.ts';
import { bogotaAMs } from '../src/conteo.ts';
import type { Instantanea } from '../src/orquestador.ts';

const sinColor = (s: string) => s.replace(/\x1b\[[0-9;]*m/g, '');

export function fotoDeEjemplo(): Instantanea {
  const ahora = bogotaAMs(2026, 12, 10, 11, 31);
  return {
    modo: 'directo', plataforma: 'falsa', inicio: ahora - 8_077_000, ahora, estado: 'trabajando', motivoParada: null,
    objetivo: 9, minimo: 2, maximo: 12, disponibles: 12,
    sesiones: [
      { nombre: 'V1', estado: 'lista', detalle: '', carriles: [
        { nombre: 'V1·1', activo: true, archivo: 'ACTA_0101.pdf', hechos: 104, promedioMs: 1200 },
        { nombre: 'V1·2', activo: true, archivo: null, hechos: 98, promedioMs: 1300 },
      ] },
      { nombre: 'V2', estado: 'vencida', detalle: '', carriles: [{ nombre: 'V2·1', activo: false, archivo: null, hechos: 61, promedioMs: 1100 }] },
    ],
    conteo: { corrida: 412, hoy: 612, corte: 2445, total: 10875, etiquetaCorte: '1–15 dic' },
    tarifa: { archivosPorBloque: 180, valorPorBloque: 50000 },
    ritmo: 6.4, porSubir: 4120,
    auditor: {
      criticos: 0, atajados: 2, revisadosAntes: 414, revisadosDespues: 412,
      certificacion: dictaminar(0, 14, 0.02), cuadre: { t: ahora - 180_000, ok: true, problemas: [] }, fallasRecientes: 0,
    },
    estados: { PENDIENTE: 4100, DESCARGADO: 12, SUBIENDO: 8, SUBIDO: 0, VALIDADO: 412, REVISAR: 2, ERROR: 3 },
    yaTenianId: 18,
    ultimos: [{ nombre: 'FACTURA_0412.PDF', id: '88213' }, { nombre: 'ACTA_0099.PDF', id: '88212' }],
    pc: { cpu: 41, memoriaLibreMb: 2355, memoriaPorUnidadMb: 0 },
    regulador: 'en el mejor punto medido',
    avisos: [{ t: ahora - 60_000, texto: 'Bloque 13 completo: +$50.000 (total del corte: $650.000).', nivel: 'bien' }],
  };
}

test('el tablero muestra el conteo, el dinero, el bloque, el auditor y las sesiones', () => {
  const lineas = dibujar(fotoDeEjemplo(), 140).map(sinColor);
  const todo = lineas.join('\n');
  if (process.env['VER_TABLERO']) console.log(todo);
  assert.match(todo, /│ Subidos\s+│\s+412 │\s+612 │\s+2\.445 │\s+10\.875 │/);
  assert.match(todo, /│ Valor\s+│\s+\$114\.444 │\s+\$170\.000 │\s+\$679\.167 │\s+\$3\.020\.833 │/);
  assert.match(todo, /13 \+ 105/);
  // 75 archivos a 6,4 por minuto son 11,7 min: de 11:31 a 11:42.
  assert.match(todo, /105\/180 · faltan 75 para \+\$50\.000 \(~11:42\)/);
  assert.match(todo, /6,4 archivos\/min · \$106\.667\/hora/);
  assert.match(todo, /4\.120 por subir → \$1\.144\.444/);
  assert.match(todo, /verificados en la plataforma 14\/14 bien · error < 21,5 % \(95 %\)/);
  assert.match(todo, /V2 sesión vencida → inicia sesión en V2/);
  // La tabla queda alineada: todas sus líneas miden lo mismo.
  const tabla = lineas.filter((l) => /^[┌│├└]/.test(l));
  assert.equal(new Set(tabla.map((l) => l.length)).size, 1);
});

test('un crítico se ve en rojo arriba, con qué hacer', () => {
  const f = { ...fotoDeEjemplo(), estado: 'critico' as const, motivoParada: 'el ID 500 ya lo tiene «ACTA_0001»' };
  const todo = dibujar(f, 200).map(sinColor).join('\n');
  assert.match(todo, /DETENIDO POR EL AUDITOR: el ID 500 ya lo tiene «ACTA_0001» — revisa y pulsa \[c\] para seguir o \[q\] para terminar/);
});
