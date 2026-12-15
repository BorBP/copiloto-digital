import { config } from 'dotenv';
import { fileURLToPath } from 'node:url';

// Funciona tanto desde src/ como desde dist/, sin depender del directorio de trabajo.
config({ path: fileURLToPath(new URL('../../../.env', import.meta.url)), quiet: true });

function parseTrustProxy(raw: string | undefined): boolean | string | string[] {
  const trimmed = raw?.trim();
  if (!trimmed || trimmed.toLowerCase() === 'false') return false;
  if (trimmed.toLowerCase() === 'true') return true;
  // Fastify 5 falla cerrado ante conteos numéricos de saltos por riesgo de spoofing en X-Forwarded-For.
  if (/^\d+$/.test(trimmed)) {
    throw new Error(
      'TRUST_PROXY no admite saltos numéricos en Fastify 5; indica true, false o IP/CIDR confiable (ej. loopback, uniquelocal).',
    );
  }
  const entries = trimmed
    .split(',')
    .map((item) => item.trim())
    .filter(Boolean);
  if (!entries.length) {
    throw new Error('TRUST_PROXY debe indicar un booleano o al menos una IP/CIDR confiable.');
  }
  return entries.length === 1 ? entries[0]! : entries;
}

function parseAllowedOrigins(raw: string | undefined): string[] | undefined {
  const entries = raw
    ?.split(',')
    .map((item) => item.trim())
    .filter(Boolean);
  if (!entries?.length) return undefined;
  for (const entry of entries) {
    if (!URL.canParse(entry) || new URL(entry).origin !== entry)
      throw new Error('ALLOWED_ORIGINS debe listar orígenes exactos, sin comodines ni rutas.');
  }
  return entries;
}

export function readEnvironment() {
  const port = Number(process.env['API_PORT'] ?? 3001);
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error('API_PORT debe ser un puerto entre 1 y 65535.');
  }
  const dbPoolMax = Number(process.env['DB_POOL_MAX'] ?? 10);
  if (!Number.isInteger(dbPoolMax) || dbPoolMax < 1 || dbPoolMax > 100) {
    throw new Error('DB_POOL_MAX debe ser un entero entre 1 y 100.');
  }
  return {
    port,
    host: process.env['API_HOST'] ?? '127.0.0.1',
    databaseUrl: process.env['DATABASE_URL'],
    dbPoolMax,
    trustProxy: parseTrustProxy(process.env['TRUST_PROXY']),
    allowedOrigins: parseAllowedOrigins(process.env['ALLOWED_ORIGINS']),
    demoMode: process.env['DEMO_MODE'] === 'true',
  };
}
