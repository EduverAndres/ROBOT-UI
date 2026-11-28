import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  iniciarRegulador, decidir, ajustarAMano,
  type Medicion, type LimitesRegulador, type OpcionesRegulador, type EstadoRegulador,
} from '../src/regulador.ts';

const OPC_DIRECTO: OpcionesRegulador = {
  modo: 'directo', cpuMaxima: 80, memoriaMinimaMb: 1024, alarmaDeFallas: 0.05, reintentarTechoCada: 5,
};
const OPC_VENTANAS: OpcionesRegulador = { ...OPC_DIRECTO, modo: 'ventanas' };

function medicion(m: Partial<Medicion> = {}): Medicion {
  return {
    ritmo: 10, fallas: 0, frenazos: 0, latenciaMediana: null,
    cpu: 30, memoriaLibreMb: 8000, memoriaPorUnidadMb: 0, ...m,
  };
}

/** Ritmo simulado de una plataforma que satura en `techo` envíos. */
function ritmoCon(n: number, techo: number): number {
  return Math.min(n, techo) * 6;
}

test('modo directo: sube hasta donde rinde y se queda ahí', () => {
  const l: LimitesRegulador = { minimo: 2, maximo: 12, disponibles: 16 };
  let e: EstadoRegulador = iniciarRegulador(l, 'directo');
  assert.equal(e.objetivo, 2);
  const vistos: number[] = [];
  for (let i = 0; i < 30; i++) {
    e = decidir(e, medicion({ ritmo: ritmoCon(e.objetivo, 5) }), l, OPC_DIRECTO).estado;
    vistos.push(e.objetivo);
    assert.ok(e.objetivo >= 2 && e.objetivo <= 12, `fuera del rango: ${e.objetivo}`);
  }
  // Pasa la mayor parte del tiempo en 5, probando 6 de vez en cuando.
  const enCinco = vistos.slice(10).filter((n) => n === 5).length;
  assert.ok(enCinco >= 14, `en 5 solo ${enCinco} de 20: ${vistos.join(',')}`);
  assert.ok(Math.max(...vistos) <= 6);
});

test('modo directo: un 429 baja a la mitad, nunca por debajo del mínimo', () => {
  const l: LimitesRegulador = { minimo: 2, maximo: 12, disponibles: 16 };
  let e = { ...iniciarRegulador(l, 'directo'), objetivo: 10 };
  e = decidir(e, medicion({ frenazos: 3 }), l, OPC_DIRECTO).estado;
  assert.equal(e.objetivo, 5);
  e = decidir(e, medicion({ frenazos: 1 }), l, OPC_DIRECTO).estado;
  assert.equal(e.objetivo, 2);
  e = decidir(e, medicion({ frenazos: 1 }), l, OPC_DIRECTO).estado;
  assert.equal(e.objetivo, 2);
});

test('modo directo: si la plataforma se pone lenta, baja', () => {
  const l: LimitesRegulador = { minimo: 2, maximo: 12, disponibles: 16 };
  let e = { ...iniciarRegulador(l, 'directo'), objetivo: 8 };
  e = decidir(e, medicion({ latenciaMediana: 800 }), l, OPC_DIRECTO).estado;
  const d = decidir(e, medicion({ latenciaMediana: 2500 }), l, OPC_DIRECTO);
  assert.ok(d.estado.objetivo < e.objetivo);
  assert.match(d.motivo, /lenta/);
});

test('modo ventanas: arranca con todas las listas hasta el máximo', () => {
  assert.equal(iniciarRegulador({ minimo: 2, maximo: 8, disponibles: 4 }, 'ventanas').objetivo, 4);
  assert.equal(iniciarRegulador({ minimo: 2, maximo: 3, disponibles: 4 }, 'ventanas').objetivo, 3);
});

test('modo ventanas: CPU alta o fallas ponen una en reposo, sin bajar del mínimo', () => {
  const l: LimitesRegulador = { minimo: 2, maximo: 8, disponibles: 4 };
  let e = iniciarRegulador(l, 'ventanas');
  e = decidir(e, medicion({ cpu: 95 }), l, OPC_VENTANAS).estado;
  assert.equal(e.objetivo, 3);
  e = decidir(e, medicion({ fallas: 0.2 }), l, OPC_VENTANAS).estado;
  assert.equal(e.objetivo, 2);
  e = decidir(e, medicion({ cpu: 99 }), l, OPC_VENTANAS).estado;
  assert.equal(e.objetivo, 2);
});

test('modo ventanas: no abre otra si no cabe en la memoria', () => {
  const l: LimitesRegulador = { minimo: 1, maximo: 8, disponibles: 6 };
  const e = { ...iniciarRegulador(l, 'ventanas'), objetivo: 3 };
  const d = decidir(e, medicion({ memoriaLibreMb: 1100, memoriaPorUnidadMb: 150 }), l, OPC_VENTANAS);
  assert.equal(d.estado.objetivo, 3);
});

test('si se cierra una ventana, el objetivo baja a lo disponible', () => {
  const e = iniciarRegulador({ minimo: 2, maximo: 8, disponibles: 4 }, 'ventanas');
  const d = decidir(e, medicion(), { minimo: 2, maximo: 8, disponibles: 3 }, OPC_VENTANAS);
  assert.equal(d.estado.objetivo, 3);
});

test('+ y − a mano respetan el rango', () => {
  const l: LimitesRegulador = { minimo: 2, maximo: 4, disponibles: 6 };
  let e = iniciarRegulador(l, 'directo');
  e = ajustarAMano(e, -1, l);
  assert.equal(e.objetivo, 2);
  e = ajustarAMano(ajustarAMano(ajustarAMano(e, 1, l), 1, l), 1, l);
  assert.equal(e.objetivo, 4);
  // El ajuste a mano se respeta en los siguientes intervalos.
  const d = decidir(e, medicion({ ritmo: 1 }), l, OPC_DIRECTO);
  assert.equal(d.estado.objetivo, 4);
});
