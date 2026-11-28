/**
 * Un Google Sheets falso en memoria que responde como la API v4 a lo que usa
 * HojaGoogle: values.get, values:batchGet (por columnas) y values:batchUpdate.
 * Permite mover filas entre llamadas para probar la ubicación por llave.
 */

export type Cuadricula = string[][];

function letraAIndice(letras: string): number {
  let n = 0;
  for (const ch of letras) n = n * 26 + (ch.charCodeAt(0) - 64);
  return n - 1;
}

function sinPestana(rango: string): string {
  const i = rango.lastIndexOf('!');
  return i >= 0 ? rango.slice(i + 1) : '';
}

export class SheetsFalso {
  grid: Cuadricula;
  llamadas: string[] = [];
  /** Se ejecuta justo después de cada batchUpdate (para simular a alguien moviendo filas). */
  despuesDeEscribir: (() => void) | null = null;
  /** Cuántas respuestas 429 dar antes de atender. */
  cuotasPendientes = 0;

  constructor(grid: Cuadricula) {
    this.grid = grid.map((f) => [...f]);
  }

  insertarFila(indice: number, fila: string[]): void {
    this.grid.splice(indice, 0, fila);
  }

  private poner(fila: number, col: number, valor: string): void {
    while (this.grid.length <= fila) this.grid.push([]);
    const f = this.grid[fila]!;
    while (f.length <= col) f.push('');
    f[col] = valor;
  }

  private columna(col: number): string[] {
    const valores = this.grid.map((f) => f[col] ?? '');
    while (valores.length > 0 && valores[valores.length - 1] === '') valores.pop();
    return valores;
  }

  readonly fetch = async (entrada: string | URL | Request, init?: RequestInit): Promise<Response> => {
    const url = new URL(entrada.toString());
    const metodo = init?.method ?? 'GET';
    this.llamadas.push(`${metodo} ${decodeURIComponent(url.pathname)}`);
    if (this.cuotasPendientes > 0) {
      this.cuotasPendientes--;
      return new Response(JSON.stringify({ error: { message: 'Quota exceeded' } }), {
        status: 429,
        headers: { 'retry-after': '0' },
      });
    }
    const json = (cuerpo: unknown) => new Response(JSON.stringify(cuerpo), { status: 200 });

    if (url.pathname.endsWith('values:batchUpdate')) {
      const cuerpo = JSON.parse(String(init?.body)) as { data: { range: string; values: string[][] }[] };
      for (const d of cuerpo.data) {
        const m = /^([A-Z]+)(\d+)$/.exec(sinPestana(d.range));
        if (!m) throw new Error(`rango no soportado ${d.range}`);
        this.poner(Number(m[2]) - 1, letraAIndice(m[1]!), d.values[0]![0]!);
      }
      this.despuesDeEscribir?.();
      return json({});
    }
    if (url.pathname.endsWith('values:batchGet')) {
      const rangos = url.searchParams.getAll('ranges');
      return json({
        valueRanges: rangos.map((r) => {
          const m = /^([A-Z]+):([A-Z]+)$/.exec(sinPestana(r));
          if (!m) throw new Error(`rango no soportado ${r}`);
          return { range: r, values: [this.columna(letraAIndice(m[1]!))] };
        }),
      });
    }
    if (url.pathname.includes('/values/')) {
      return json({ values: this.grid.map((f) => [...f]) });
    }
    return new Response('no', { status: 404 });
  };
}
