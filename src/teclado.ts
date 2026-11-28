/**
 * Teclas en vivo mientras corre: + − p c q, y Ctrl+C.
 * Ctrl+C la primera vez termina con calma; la segunda, sale ya (lo que estaba a
 * mitad de subida queda SUBIENDO y se resuelve al retomar, sin subir doble).
 */

export interface AccionesTeclado {
  mas(): void;
  menos(): void;
  pausa(): void;
  continuar(): void;
  terminar(): void;
  salirYa(): void;
}

export function escucharTeclado(a: AccionesTeclado): () => void {
  const entrada = process.stdin;
  if (!entrada.isTTY) return () => undefined;
  entrada.setRawMode(true);
  entrada.resume();
  entrada.setEncoding('utf8');
  let ctrlC = 0;
  const alPulsar = (tecla: string) => {
    switch (tecla) {
      case '+':
      case '=':
        a.mas();
        break;
      case '-':
      case '_':
        a.menos();
        break;
      case 'p':
      case 'P':
      case ' ':
        a.pausa();
        break;
      case 'c':
      case 'C':
        a.continuar();
        break;
      case 'q':
      case 'Q':
        a.terminar();
        break;
      case '\u0003':
        ctrlC++;
        if (ctrlC === 1) a.terminar();
        else a.salirYa();
        break;
    }
  };
  entrada.on('data', alPulsar);
  return () => {
    entrada.off('data', alPulsar);
    if (entrada.isTTY) entrada.setRawMode(false);
    entrada.pause();
  };
}

/** Pregunta sí/no en la consola (antes de arrancar). */
export async function preguntarSiNo(pregunta: string): Promise<boolean> {
  const { createInterface } = await import('node:readline/promises');
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  try {
    const r = (await rl.question(`${pregunta} (s/n) `)).trim().toLowerCase();
    return r === 's' || r === 'si' || r === 'sí' || r === 'y';
  } finally {
    rl.close();
  }
}

export async function esperarEnter(mensaje: string): Promise<void> {
  const { createInterface } = await import('node:readline/promises');
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  try {
    await rl.question(mensaje);
  } finally {
    rl.close();
  }
}
