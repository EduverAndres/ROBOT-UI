/**
 * Autorización con Google.
 *
 * - OAuth de «Aplicación de escritorio» con la cuenta del operador (lo normal):
 *   la primera vez abre el navegador para autorizar y guarda el token en la
 *   carpeta de datos del robot, fuera del repositorio. Después se renueva solo.
 * - Cuenta de servicio (alternativa si el Workspace no deja crear OAuth): la
 *   carpeta y la hoja se comparten con el correo de la cuenta de servicio.
 *
 * Permisos: Drive solo lectura (el robot no puede tocar nada en Drive) y Sheets.
 */

import { createServer } from 'node:http';
import { readFileSync, writeFileSync, existsSync, mkdirSync, renameSync } from 'node:fs';
import { dirname } from 'node:path';
import { spawn } from 'node:child_process';
import { OAuth2Client, GoogleAuth, type Credentials } from 'google-auth-library';
import type { ObtenerToken } from './cliente.ts';

export const PERMISOS = [
  'https://www.googleapis.com/auth/drive.readonly',
  'https://www.googleapis.com/auth/spreadsheets',
];

export interface OpcionesAuth {
  /** JSON de la credencial OAuth de escritorio descargado de Google Cloud. */
  credenciales: string;
  /** Dónde se guarda el token autorizado. */
  token: string;
  /** JSON de una cuenta de servicio (si se usa en lugar de OAuth). */
  cuentaDeServicio: string | null;
  /** Mensajes al operador. */
  avisar: (texto: string) => void;
}

export async function autorizarGoogle(o: OpcionesAuth): Promise<ObtenerToken> {
  if (o.cuentaDeServicio) {
    if (!existsSync(o.cuentaDeServicio)) {
      throw new Error(`No encuentro la cuenta de servicio en ${o.cuentaDeServicio}.`);
    }
    const auth = new GoogleAuth({ keyFile: o.cuentaDeServicio, scopes: PERMISOS });
    const cliente = await auth.getClient();
    return async () => {
      const { token } = await cliente.getAccessToken();
      if (!token) throw new Error('La cuenta de servicio no entregó un token.');
      return token;
    };
  }

  const { clientId, clientSecret } = leerCredenciales(o.credenciales);
  const cliente = new OAuth2Client({ clientId, clientSecret });
  cliente.on('tokens', (nuevos: Credentials) => guardarToken(o.token, { ...leerToken(o.token), ...nuevos }));

  const guardado = leerToken(o.token);
  if (guardado?.refresh_token) {
    cliente.setCredentials(guardado);
  } else {
    const credenciales = await autorizarEnElNavegador(clientId, clientSecret, o.avisar);
    guardarToken(o.token, credenciales);
    cliente.setCredentials(credenciales);
  }
  return async () => {
    const { token } = await cliente.getAccessToken();
    if (!token) throw new Error('Google no entregó un token. Vuelve a autorizar con «robot google».');
    return token;
  };
}

function leerCredenciales(ruta: string): { clientId: string; clientSecret: string } {
  if (!existsSync(ruta)) {
    throw new Error(
      `No encuentro la credencial de Google en ${ruta}.\n` +
      'Descárgala de Google Cloud (Credenciales → ID de cliente OAuth → Aplicación de escritorio) ' +
      'y guárdala con ese nombre, o indica su ruta en [google] credenciales de robot.toml.',
    );
  }
  const json = JSON.parse(readFileSync(ruta, 'utf8')) as {
    installed?: { client_id: string; client_secret: string };
    web?: { client_id: string; client_secret: string };
  };
  const c = json.installed ?? json.web;
  if (!c?.client_id) throw new Error(`${ruta} no parece una credencial OAuth de Google (falta client_id).`);
  return { clientId: c.client_id, clientSecret: c.client_secret };
}

function leerToken(ruta: string): Credentials | null {
  try {
    return JSON.parse(readFileSync(ruta, 'utf8')) as Credentials;
  } catch {
    return null;
  }
}

function guardarToken(ruta: string, token: Credentials): void {
  mkdirSync(dirname(ruta), { recursive: true });
  const temporal = `${ruta}.${process.pid}.tmp`;
  writeFileSync(temporal, JSON.stringify(token, null, 2), { mode: 0o600 });
  renameSync(temporal, ruta);
}

/** Flujo de «loopback»: un servidor local recibe el código que devuelve Google. */
async function autorizarEnElNavegador(
  clientId: string,
  clientSecret: string,
  avisar: (t: string) => void,
): Promise<Credentials> {
  return new Promise((resolver, rechazar) => {
    const servidor = createServer();
    servidor.listen(0, '127.0.0.1', async () => {
      const puerto = (servidor.address() as { port: number }).port;
      const redirectUri = `http://127.0.0.1:${puerto}`;
      const cliente = new OAuth2Client({ clientId, clientSecret, redirectUri });
      const { codeVerifier, codeChallenge } = await cliente.generateCodeVerifierAsync();
      const url = cliente.generateAuthUrl({
        access_type: 'offline',
        prompt: 'consent',
        scope: PERMISOS,
        code_challenge_method: 'S256' as never,
        code_challenge: codeChallenge,
      });
      const tope = setTimeout(() => {
        servidor.close();
        rechazar(new Error('Pasaron 5 minutos sin autorizar en Google. Vuelve a intentarlo.'));
      }, 5 * 60_000);

      servidor.on('request', async (req, res) => {
        const parametros = new URL(req.url ?? '/', redirectUri).searchParams;
        const codigo = parametros.get('code');
        const error = parametros.get('error');
        if (!codigo && !error) {
          res.writeHead(404).end();
          return;
        }
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        res.end(
          error
            ? '<h2>No se autorizó. Puedes cerrar esta pestaña.</h2>'
            : '<h2>Listo: el robot quedó autorizado. Puedes cerrar esta pestaña.</h2>',
        );
        clearTimeout(tope);
        servidor.close();
        if (error) {
          rechazar(new Error(`Google no autorizó: ${error}`));
          return;
        }
        try {
          const { tokens } = await cliente.getToken({ code: codigo!, codeVerifier });
          resolver(tokens);
        } catch (e) {
          rechazar(e);
        }
      });

      avisar('Se abre el navegador para autorizar al robot en Google (Drive solo lectura y Sheets).');
      avisar(`Si no se abre, copia esta dirección en el navegador:\n${url}`);
      abrirEnNavegador(url);
    });
  });
}

function abrirEnNavegador(url: string): void {
  // rundll32 abre la dirección tal cual; con «cmd /c start» los «&» se partirían.
  const hijo = process.platform === 'win32'
    ? spawn('rundll32', ['url.dll,FileProtocolHandler', url], { detached: true, stdio: 'ignore' })
    : spawn('xdg-open', [url], { detached: true, stdio: 'ignore' });
  hijo.on('error', () => undefined);
  hijo.unref();
}
