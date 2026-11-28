/**
 * CPU y memoria del PC con lo que trae Node (sin dependencias).
 * La CPU se mide como diferencia entre dos lecturas de los contadores de cada núcleo.
 */

import { cpus, freemem, totalmem } from 'node:os';

export interface MuestraPc {
  /** 0–100 */
  cpu: number;
  memoriaLibreMb: number;
  memoriaTotalMb: number;
}

function totales(): { ocupado: number; total: number } {
  let ocupado = 0;
  let total = 0;
  for (const c of cpus()) {
    const t = c.times;
    const suma = t.user + t.nice + t.sys + t.idle + t.irq;
    total += suma;
    ocupado += suma - t.idle;
  }
  return { ocupado, total };
}

export class MedidorPc {
  private anterior = totales();
  private ultima: MuestraPc = { cpu: 0, memoriaLibreMb: freemem() / 1048576, memoriaTotalMb: totalmem() / 1048576 };

  /** Mide desde la lectura anterior. Llamarla cada uno o dos segundos. */
  medir(): MuestraPc {
    const ahora = totales();
    const dTotal = ahora.total - this.anterior.total;
    const dOcupado = ahora.ocupado - this.anterior.ocupado;
    this.anterior = ahora;
    this.ultima = {
      cpu: dTotal > 0 ? Math.min(100, Math.max(0, (dOcupado / dTotal) * 100)) : this.ultima.cpu,
      memoriaLibreMb: freemem() / 1048576,
      memoriaTotalMb: totalmem() / 1048576,
    };
    return this.ultima;
  }

  ultimaMuestra(): MuestraPc {
    return this.ultima;
  }
}
