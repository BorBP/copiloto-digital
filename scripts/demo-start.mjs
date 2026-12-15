import { spawn } from 'node:child_process';
import { access } from 'node:fs/promises';
import path from 'node:path';
import net from 'node:net';
import {
  root,
  Pool,
  DemoError,
  loadDemoConfiguration,
  childEnvironment,
  assertDemoMarker,
  reportFailure,
} from './demo-lib.mjs';

async function start() {
  const config = await loadDemoConfiguration();
  await access(path.join(root, 'apps/api/dist/server.js')).catch(() => {
    throw new DemoError('Ejecuta pnpm.cmd build antes de iniciar la API de demostración.');
  });
  const pool = new Pool({
    connectionString: config.DATABASE_URL,
    max: 1,
    connectionTimeoutMillis: 5000,
  });
  try {
    await assertDemoMarker(pool);
  } finally {
    await pool.end();
  }
  const reservation = net.createServer();
  await new Promise((resolve, reject) => {
    reservation.once('error', () =>
      reject(new DemoError('El puerto 3002 ya está ocupado; no se conectará a otra instancia.')),
    );
    reservation.listen(3002, '127.0.0.1', resolve);
  });
  await new Promise((resolve, reject) =>
    reservation.close((error) => (error ? reject(error) : resolve())),
  );
  const child = spawn(process.execPath, [path.join(root, 'apps/api/dist/server.js')], {
    cwd: root,
    env: childEnvironment(config),
    stdio: ['ignore', 'ignore', 'ignore'],
    shell: false,
    windowsHide: true,
  });
  let stopping = false;
  const stop = () => {
    if (!stopping) {
      stopping = true;
      child.kill('SIGTERM');
    }
  };
  for (const signal of ['SIGINT', 'SIGTERM']) process.once(signal, stop);
  child.once('error', () => {
    console.error('No se pudo iniciar la API de demostración.');
    process.exitCode = 1;
  });
  child.once('exit', (code) => {
    for (const signal of ['SIGINT', 'SIGTERM']) process.removeListener(signal, stop);
    if (!stopping && code !== 0) {
      console.error(
        'La API de demostración terminó con error. Comprueba si el puerto 3002 está ocupado.',
      );
      process.exitCode = 1;
    }
  });
  const deadline = Date.now() + 15000;
  while (Date.now() < deadline) {
    if (child.exitCode !== null) return;
    try {
      const response = await fetch(config.COPILOTO_API_URL + '/ready', {
        signal: AbortSignal.timeout(1000),
        redirect: 'error',
      });
      if (response.ok && (await response.json()).database === 'connected') {
        console.log(
          'API de demostración disponible en http://127.0.0.1:3002. Ctrl+C detiene únicamente este proceso.',
        );
        return;
      }
    } catch {
      /* Wait for the owned process to bind. */
    }
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  stop();
  throw new DemoError(
    'La API no quedó lista en 15 segundos. Comprueba build, migraciones y puerto 3002.',
  );
}
await start().catch(reportFailure);
