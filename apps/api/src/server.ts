import pg from 'pg';
import { createApp } from './app.js';
import { readEnvironment } from './env.js';

const env = readEnvironment();
const pool = env.databaseUrl
  ? new pg.Pool({
      connectionString: env.databaseUrl,
      max: env.dbPoolMax,
      connectionTimeoutMillis: 3000,
      // Supera el statement_timeout de PostgreSQL (10s) para que PG aborte limpiamente antes que el cliente.
      query_timeout: 12000,
    })
  : undefined;

const app = createApp({
  logger: true,
  trustProxy: env.trustProxy,
  demo: env.demoMode,
  ...(env.allowedOrigins ? { allowedOrigins: env.allowedOrigins } : {}),
  ...(pool ? { pool } : {}),
});

pool?.on('error', (error: Error) => {
  app.log.error({ err: error }, 'Idle PostgreSQL connection failed');
});

app.addHook('onClose', async () => {
  await pool?.end();
});

for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.once(signal, () => {
    void app.close().catch((error: unknown) => {
      app.log.error(error);
      process.exitCode = 1;
    });
  });
}

try {
  await app.listen({ host: env.host, port: env.port });
} catch (error) {
  app.log.error(error);
  await app.close();
  process.exitCode = 1;
}
