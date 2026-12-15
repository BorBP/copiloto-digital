import { createRequire } from 'node:module';
import { readFile, mkdir, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const root = fileURLToPath(new URL('../', import.meta.url));
export const demoFile = path.join(root, '.env.demo');
export const demoDatabase = 'copiloto_simulador_demo';
export const demoMarker = 'Copiloto Digital: isolated simulator demonstration v1';
export const requireApi = createRequire(new URL('../apps/api/package.json', import.meta.url));
export const { Pool } = requireApi('pg');
export const { parse } = requireApi('dotenv');
export class DemoError extends Error {}

export const fixedEnvironment = Object.freeze({
  API_HOST: '127.0.0.1',
  API_PORT: '3002',
  COPILOTO_API_URL: 'http://127.0.0.1:3002',
  CHANNELS_WORKER_ENABLED: 'false',
  MARKETPLACES_WORKER_ENABLED: 'false',
  WHATSAPP_ENABLED: 'false',
  WHATSAPP_SEND_ENABLED: 'false',
  UBER_EATS_ENABLED: 'false',
  PEDIDOSYA_ENABLED: 'false',
  LLM_PROVIDER: 'rules',
  LLM_DAILY_CALL_LIMIT: '0',
  LLM_DAILY_TOKEN_LIMIT: '0',
  OPENAI_API_KEY: '',
  OPENAI_MODEL: '',
  WHATSAPP_ACCESS_TOKEN: '',
  WHATSAPP_APP_SECRET: '',
  WHATSAPP_VERIFY_TOKEN: '',
  WHATSAPP_PHONE_NUMBER_ID: '',
  WHATSAPP_GRAPH_VERSION: '',
  ALLOW_DEMO_SEED: 'true',
});

export function localDatabaseUrl(value, requireDemo = false) {
  let url;
  try {
    url = new URL(value);
  } catch {
    throw new DemoError('La conexión de demostración no es una URL PostgreSQL válida.');
  }
  if (
    !['postgres:', 'postgresql:'].includes(url.protocol) ||
    !['localhost', '127.0.0.1', '[::1]'].includes(url.hostname) ||
    !url.username ||
    !url.pathname.slice(1) ||
    url.hash ||
    url.search ||
    url.port !== '55432'
  ) {
    throw new DemoError(
      'La demostración sólo admite PostgreSQL loopback en el puerto 55432, con usuario y base explícitos.',
    );
  }
  if (requireDemo && url.pathname !== '/' + demoDatabase)
    throw new DemoError('La configuración no apunta a la base exclusiva del simulador.');
  return url;
}

export async function readRootConfiguration() {
  try {
    return parse(await readFile(path.join(root, '.env'), 'utf8'));
  } catch {
    throw new DemoError(
      'Prepara primero el .env local del proyecto y su PostgreSQL. No se ha modificado ningún archivo privado.',
    );
  }
}

export function validateDemoConfiguration(config) {
  if (!config || config.DEMO_PROFILE !== 'copiloto_simulador_v1')
    throw new DemoError(
      'Falta el perfil privado de demostración válido. Ejecuta demo-prepare.mjs.',
    );
  const allowed = new Set([
    'DEMO_PROFILE',
    'DATABASE_URL',
    ...Object.keys(fixedEnvironment),
    ...['ATTENTION', 'KITCHEN', 'ADMIN'].flatMap((prefix) => [
      `DEMO_${prefix}_USERNAME`,
      `DEMO_${prefix}_PASSWORD`,
    ]),
  ]);
  if (Object.keys(config).some((key) => !allowed.has(key)))
    throw new DemoError(
      'El perfil contiene variables ajenas a la demostración. Se conservó para revisión.',
    );
  localDatabaseUrl(config.DATABASE_URL, true);
  for (const [key, value] of Object.entries(fixedEnvironment)) {
    if (config[key] !== value)
      throw new DemoError(
        `El perfil de demostración necesita ${key} con su valor seguro inicial. No se inició la API.`,
      );
  }
  for (const [prefix, username] of [
    ['ATTENTION', 'demo_atencion'],
    ['KITCHEN', 'demo_cocina'],
    ['ADMIN', 'demo_admin'],
  ]) {
    if (
      config[`DEMO_${prefix}_USERNAME`] !== username ||
      !/^[a-f0-9]{48}$/.test(config[`DEMO_${prefix}_PASSWORD`] ?? '')
    )
      throw new DemoError(
        'Las cuentas privadas del perfil de demostración no son válidas. Se conservó el archivo para revisión.',
      );
  }
  return config;
}

export async function loadDemoConfiguration() {
  try {
    return validateDemoConfiguration(parse(await readFile(demoFile, 'utf8')));
  } catch (error) {
    if (error instanceof DemoError) throw error;
    throw new DemoError(
      'No se pudo leer .env.demo. Ejecuta primero node scripts/demo-prepare.mjs.',
    );
  }
}

export function childEnvironment(config) {
  validateDemoConfiguration(config);
  // Empty values deliberately prevent src/env from loading real secrets out of
  // the normal .env when the child imports dotenv with override disabled.
  return {
    ...process.env,
    ...config,
    ...fixedEnvironment,
    ADMIN_DATABASE_URL: '',
    UBER_EATS_CLIENT_ID: '',
    UBER_EATS_CLIENT_SECRET: '',
    UBER_EATS_WEBHOOK_SECRET: '',
    PEDIDOSYA_CLIENT_ID: '',
    PEDIDOSYA_CLIENT_SECRET: '',
    PEDIDOSYA_WEBHOOK_SECRET: '',
  };
}

export async function assertDemoMarker(pool) {
  const result = await pool.query(
    "SELECT current_database() AS name,shobj_description(oid,'pg_database') AS marker FROM pg_database WHERE datname=current_database()",
  );
  if (result.rows[0]?.name !== demoDatabase || result.rows[0]?.marker !== demoMarker)
    throw new DemoError(
      'La base no tiene la identidad de demostración esperada; operación cancelada.',
    );
}

export async function safeReport(filename, value) {
  await mkdir(path.join(root, 'tmp'), { recursive: true });
  await writeFile(path.join(root, 'tmp', filename), JSON.stringify(value, null, 2) + '\n', {
    mode: 0o600,
  });
}

export function resolveSimulatorBaseDir(
  env = process.env,
  platform = process.platform,
  homeDir = homedir(),
) {
  // Evita fallos en macOS/Linux donde APPDATA no está definido.
  if (platform === 'win32') return env.APPDATA?.trim() || null;
  if (platform === 'darwin')
    return homeDir ? path.posix.join(homeDir, 'Library', 'Application Support') : null;
  return env.XDG_CONFIG_HOME?.trim() || (homeDir ? path.posix.join(homeDir, '.config') : null);
}

export function reportFailure(error) {
  console.error(
    error instanceof DemoError
      ? error.message
      : 'No se completó la operación de demostración. Revisa PostgreSQL, el build y la API local; no se muestran credenciales.',
  );
  process.exitCode = 1;
}
