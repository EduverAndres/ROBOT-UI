import { test } from 'node:test';
import assert from 'node:assert/strict';
import { montar, correr, filas, idsCorrectos, nombreArchivo } from './dobles/montaje.ts';
import { esperar } from '../src/reintentos.ts';
import type { FuenteDeArchivos } from '../src/tipos.ts';

test('punta a punta: 200 archivos, cada ID en su fila, ninguno repetido, todo verificado', async () => {
  const m = await montar({ archivos: 200 });
  try {
    const { resumen } = await correr(m);
    assert.equal(m.plataforma.documentos.length, 200);
    assert.deepEqual(m.plataforma.duplicados(), []);
    const { bien, mal } = idsCorrectos(m);
    assert.deepEqual(mal, []);
    assert.equal(bien, 200);
    assert.ok(filas(m).every((f) => f.estado === 'VALIDADO'), 'todas verificadas en la plataforma');
    assert.equal(resumen.estados.VALIDADO, 200);
    assert.equal(resumen.criticos, 0);
    assert.equal(resumen.certificacion.dictamen, 'dentro', '200 verificadas sin error certifican bajo el 2 %');
    assert.equal(resumen.cuadre?.ok, true);
    assert.equal(resumen.subidosEnLaCorrida, 200);
  } finally {
    await m.cerrar();
  }
});

test('con la plataforma fallando (500, cortes, 429, sesiones que vencen) nada se sube dos veces', async () => {
  const m = await montar({
    archivos: 120,
    plataforma: {
      fallo500Antes: 0.08, fallo500Despues: 0.08, cortarDespues: 0.05, maxSimultaneas: 3, venceTrasSubidas: 25,
    },
  });
  try {
    const { resumen } = await correr(m);
    assert.deepEqual(m.plataforma.duplicados(), [], 'ningún archivo dos veces en la plataforma');
    const { bien, mal } = idsCorrectos(m);
    assert.deepEqual(mal, [], 'ningún ID en una fila que no es la suya');
    assert.equal(bien, m.plataforma.documentos.length, 'todo lo que está en la plataforma tiene su ID en la hoja');
    // Lo que no se subió está dicho, con su motivo, y no quedó nada a medias.
    for (const f of filas(m).filter((x) => !x.id)) {
      assert.match(f.estado, /^ERROR: la plataforma falló 3 veces .* se buscó y no quedó/, `${f.nombre}: ${f.estado}`);
    }
    assert.equal(bien + filas(m).filter((x) => !x.id).length, 120);
    const r = resumen.estados;
    assert.equal(r.PENDIENTE + r.DESCARGADO + r.SUBIENDO, 0, 'nada a medias');
    assert.ok(bien >= 115, `se subieron ${bien}`);
    assert.equal(resumen.criticos, 0);
    assert.ok(m.grupo.reingresos > 0, 'hubo sesiones vencidas y se recuperaron');
  } finally {
    await m.cerrar();
  }
});

test('la clásica SIN API funciona igual de punta a punta', async () => {
  const m = await montar({ archivos: 60, plataforma: { variante: 'clasica', redireccion: true } });
  try {
    const { resumen } = await correr(m);
    assert.equal(idsCorrectos(m).bien, 60);
    assert.deepEqual(m.plataforma.duplicados(), []);
    assert.equal(resumen.estados.VALIDADO, 60);
  } finally {
    await m.cerrar();
  }
});

test('un ID cruzado se detecta: todo se detiene y ningún ID equivocado llega a la hoja', async () => {
  const m = await montar({ archivos: 40 });
  try {
    // Desde el archivo 10, la plataforma empieza a devolver IDs de otros documentos.
    const promesa = correr(m);
    while (m.plataforma.documentos.length < 10) await esperar(5);
    m.plataforma.opciones.idCruzado = 1;
    let foto = m.orquestador.instantanea();
    for (let i = 0; i < 400 && foto.estado !== 'critico'; i++) {
      await esperar(10);
      foto = m.orquestador.instantanea();
    }
    assert.equal(foto.estado, 'critico');
    assert.match(foto.motivoParada!, /ya lo tiene|es de/);
    m.orquestador.terminarConCalma();
    const { resumen } = await promesa;
    assert.ok(resumen.criticos >= 1);
    assert.deepEqual(idsCorrectos(m).mal, [], 'ninguna fila con un ID que no es suyo');
  } finally {
    await m.cerrar();
  }
});

test('corte a mitad: al retomar no se repite nada y lo que quedó subiendo se recupera', async () => {
  const m = await montar({ archivos: 80 });
  try {
    const primera = correr(m);
    while (m.plataforma.documentos.length < 30) await esperar(5);
    m.orquestador.terminarConCalma();
    await primera;
    // «Se fue la luz» justo después de enviar dos archivos: uno llegó y otro no.
    const pendientes = m.bitacora.porEstado(['PENDIENTE']);
    const [llego, noLlego] = pendientes;
    m.bitacora.marcarSubiendo(llego!.llave, 'V1');
    m.bitacora.marcarSubiendo(noLlego!.llave, 'V1');
    const sid = m.plataforma.iniciarSesion();
    const datos = new FormData();
    datos.append('asunto', 'subido antes del corte');
    datos.append('archivo', new Blob(['x']), llego!.nombre);
    const ficha = await (await fetch(`${m.plataforma.url}/documentos/nuevo`, { headers: { Cookie: `sid=${sid}` } })).text();
    const csrf = /csrf-token" content="([^"]+)"/.exec(ficha)![1]!;
    await fetch(`${m.plataforma.url}/api/documentos`, { method: 'POST', body: datos, headers: { Cookie: `sid=${sid}`, 'X-CSRF-Token': csrf } });

    const m2 = await montar({ anterior: m });
    try {
      const { resumen } = await correr(m2);
      assert.deepEqual(m.plataforma.duplicados(), [], 'nada se subió dos veces');
      assert.equal(m.plataforma.documentos.length, 80);
      assert.equal(idsCorrectos(m2).bien, 80);
      assert.equal(m2.bitacora.obtener(llego!.llave)!.motivo, 'recuperado tras un corte');
      assert.equal(resumen.criticos, 0);
      assert.equal(m2.bitacora.contarSubidos(0, Number.MAX_SAFE_INTEGER), 80, 'el conteo total cuadra con las filas con ID');
    } finally {
      m2.bitacora.cerrar();
    }
  } finally {
    await m.cerrar();
  }
});

test('si alguien reordena la hoja en plena corrida, cada ID cae en su fila', async () => {
  const m = await montar({ archivos: 60 });
  try {
    const promesa = correr(m);
    while (m.plataforma.documentos.length < 20) await esperar(5);
    const [enc, ...resto] = m.sheets.grid;
    m.sheets.grid = [enc!, ...resto.reverse()];
    await promesa;
    assert.equal(idsCorrectos(m).bien, 60);
    assert.deepEqual(idsCorrectos(m).mal, []);
  } finally {
    await m.cerrar();
  }
});

test('«ya existe» porque otra persona lo subió: se escribe su ID pero no se cobra', async () => {
  const m = await montar({ archivos: 5 });
  try {
    const sid = m.plataforma.iniciarSesion();
    const ficha = await (await fetch(`${m.plataforma.url}/documentos/nuevo`, { headers: { Cookie: `sid=${sid}` } })).text();
    const csrf = /csrf-token" content="([^"]+)"/.exec(ficha)![1]!;
    const datos = new FormData();
    datos.append('asunto', 'a mano');
    datos.append('archivo', new Blob(['y']), nombreArchivo(3));
    await fetch(`${m.plataforma.url}/api/documentos`, { method: 'POST', body: datos, headers: { Cookie: `sid=${sid}`, 'X-CSRF-Token': csrf } });

    await correr(m);
    assert.equal(idsCorrectos(m).bien, 5);
    assert.equal(m.bitacora.contarSubidos(0, Number.MAX_SAFE_INTEGER), 4, 'el que ya estaba no suma al dinero');
    assert.match(filas(m)[2]!.estado, /ya estaba en la plataforma/);
  } finally {
    await m.cerrar();
  }
});

test('archivo dañado en Drive (la huella no cuadra): ERROR, no se sube', async () => {
  const conHuellaFalsa = (f: FuenteDeArchivos): FuenteDeArchivos => ({
    describir: () => f.describir(),
    listar: async () => (await f.listar()).map((a) => ({ ...a, md5: a.nombre === nombreArchivo(2) ? 'f'.repeat(32) : null })),
    descargar: (a, d) => f.descargar(a, d),
  });
  const m = await montar({ archivos: 4, fuente: conHuellaFalsa });
  try {
    await correr(m);
    assert.equal(m.plataforma.documentos.length, 3);
    assert.match(filas(m)[1]!.estado, /^ERROR: archivo dañado en Drive/);
  } finally {
    await m.cerrar();
  }
});

test('rechazos de la plataforma: ERROR con el motivo, y la alarma de fallas pausa todo', async () => {
  const m = await montar({ archivos: 30 });
  try {
    // Asunto vacío en todas: la plataforma rechaza cada una.
    for (const f of m.sheets.grid.slice(1)) f[1] = '';
    const promesa = correr(m);
    let foto = m.orquestador.instantanea();
    for (let i = 0; i < 400 && foto.estado !== 'alarma'; i++) {
      await esperar(10);
      foto = m.orquestador.instantanea();
    }
    assert.equal(foto.estado, 'alarma');
    m.orquestador.terminarConCalma();
    await promesa;
    assert.equal(m.plataforma.documentos.length, 0);
    assert.ok(filas(m).some((f) => /^ERROR: .*asunto es obligatorio/.test(f.estado)));
  } finally {
    await m.cerrar();
  }
});
