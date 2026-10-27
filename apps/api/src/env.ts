import { config } from 'dotenv';
import { fileURLToPath } from 'node:url';

// Works from both src/ and dist/, independently of the shell working directory.
config({ path: fileURLToPath(new URL('../../../.env', import.meta.url)), quiet: true });

export function readEnvironment() {
  const port = Number(process.env['API_PORT'] ?? 3001);
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error('API_PORT debe ser un puerto entre 1 y 65535.');
  }
  return {
    port,
    host: process.env['API_HOST'] ?? '127.0.0.1',
    databaseUrl: process.env['DATABASE_URL'],
  };
}
