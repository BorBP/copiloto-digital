import { randomBytes, randomUUID } from 'node:crypto';
import { spawn, spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import net from 'node:net';
import { openSync, closeSync } from 'node:fs';
import { copyFile, lstat, mkdir, writeFile } from 'node:fs/promises';
import { setTimeout as delay } from 'node:timers/promises';

const root = fileURLToPath(new URL('../../', import.meta.url));
const apiRequire = createRequire(new URL('../../apps/api/package.json', import.meta.url));
const desktopRequire = createRequire(new URL('../../apps/desktop/package.json', import.meta.url));
const ownedDatabasePattern = /^copiloto_system_[0-9a-f]{32}$/;

class SystemEnvironmentError extends Error {
  constructor(message, code = 'SYSTEM_ENVIRONMENT_ERROR', status) {
    super(message);
    this.code = code;
    if (status !== undefined) this.status = status;
  }
}

function testConnectionUrl() {
  // Intentionally does not load .env or fall back to the development database.
  if (!process.env.TEST_DATABASE_URL)
    throw new SystemEnvironmentError(
      'Define TEST_DATABASE_URL explícitamente para la prueba integral.',
    );
  let url;
  try {
    url = new URL(process.env.TEST_DATABASE_URL);
  } catch {
    throw new SystemEnvironmentError(
      'TEST_DATABASE_URL no contiene una conexión PostgreSQL válida.',
    );
  }
  if (
    !['postgres:', 'postgresql:'].includes(url.protocol) ||
    !url.hostname ||
    !url.username ||
    !url.pathname.slice(1) ||
    url.hash
  )
    throw new SystemEnvironmentError(
      'TEST_DATABASE_URL necesita usuario y base PostgreSQL explícitos.',
    );
  return url;
}

async function workspaceDirectory(...parts) {
  let current = root;
  for (const part of parts) {
    if (!/^[a-zA-Z0-9_-]+$/.test(part))
      throw new SystemEnvironmentError('Ruta temporal de prueba no válida.');
    current = path.join(current, part);
    let info;
    try {
      info = await lstat(current);
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
      await mkdir(current);
      info = await lstat(current);
    }
    if (info.isSymbolicLink() || !info.isDirectory())
      throw new SystemEnvironmentError(
        'La ruta de artefactos no admite enlaces ni archivos intermedios.',
      );
  }
  return current;
}

async function freePort() {
  const server = net.createServer();
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  const address = server.address();
  await new Promise((resolve, reject) =>
    server.close((error) => (error ? reject(error) : resolve())),
  );
  if (!address || typeof address === 'string')
    throw new SystemEnvironmentError('No se pudo reservar un puerto para la API de prueba.');
  return address.port;
}

function runNode(args, cwd, env, logfile) {
  const descriptor = openSync(logfile, 'a');
  try {
    const result = spawnSync(process.execPath, args, {
      cwd,
      env,
      windowsHide: true,
      shell: false,
      stdio: ['ignore', descriptor, descriptor],
      timeout: 60000,
    });
    if (result.error || result.status !== 0)
      throw new SystemEnvironmentError(
        'Falló un comando de preparación; consultar el log local de la prueba.',
      );
  } finally {
    closeSync(descriptor);
  }
}

async function stopChild(child) {
  if (!child || child.exitCode !== null || child.signalCode !== null) return;
  await new Promise((resolve, reject) => {
    let timer;
    let forceTimer;
    const done = () => {
      clearTimeout(timer);
      clearTimeout(forceTimer);
      resolve();
    };
    child.once('close', done);
    timer = setTimeout(() => {
      // Both signals address only the ChildProcess created by this environment.
      try {
        child.kill('SIGKILL');
      } catch {
        /* El proceso ya puede haber terminado. */
      }
      forceTimer = setTimeout(() => {
        child.removeListener('close', done);
        reject(
          new SystemEnvironmentError('No fue posible detener un proceso propio de la prueba.'),
        );
      }, 3000);
    }, 10000);
    try {
      child.kill('SIGTERM');
    } catch {
      clearTimeout(timer);
      child.removeListener('close', done);
      reject(new SystemEnvironmentError('No fue posible detener un proceso propio de la prueba.'));
    }
  });
}

async function bounded(work, milliseconds, message) {
  let timer;
  try {
    return await Promise.race([
      work,
      new Promise((_, reject) => {
        timer = setTimeout(() => reject(new SystemEnvironmentError(message)), milliseconds);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

export async function createSystemEnvironment(options = {}) {
  if (
    !options ||
    typeof options !== 'object' ||
    Array.isArray(options) ||
    Object.keys(options).some((key) => !['recordVideo', 'hidden'].includes(key)) ||
    ['recordVideo', 'hidden'].some(
      (key) => options[key] !== undefined && typeof options[key] !== 'boolean',
    )
  )
    throw new SystemEnvironmentError(
      'Las opciones del entorno deben ser banderas de grabación o ventana oculta.',
    );
  const sourceUrl = testConnectionUrl();
  const { Pool } = apiRequire('pg');
  const admin = new Pool({
    connectionString: sourceUrl.href,
    max: 1,
    connectionTimeoutMillis: 5000,
    query_timeout: 10000,
  });
  admin.on('error', () => {});
  const identifier = randomUUID().replaceAll('-', '');
  const databaseName = `copiloto_system_${identifier}`;
  const owned = new Set();
  const databaseUrl = new URL(sourceUrl.href);
  databaseUrl.pathname = '/' + databaseName;
  let pool;
  let apiChild;
  let electronApp;
  let desktopAppDir;
  let desktopProfile;
  let artifactsDir;
  let apiUrl;
  let apiEnvironment;
  let closeResult;
  let closing;
  let stage = 'crear el entorno';

  async function stopApi() {
    const child = apiChild;
    await stopChild(child);
    if (apiChild === child) apiChild = undefined;
  }

  async function startApi() {
    if (apiChild && apiChild.exitCode === null && apiChild.signalCode === null) return;
    const descriptor = openSync(path.join(artifactsDir, 'api.log'), 'a');
    let failed = false;
    try {
      apiChild = spawn(process.execPath, [path.join(root, 'apps/api/dist/server.js')], {
        cwd: root,
        env: apiEnvironment,
        windowsHide: true,
        shell: false,
        stdio: ['ignore', descriptor, descriptor],
      });
      apiChild.once('error', () => {
        failed = true;
      });
    } finally {
      closeSync(descriptor);
    }
    const deadline = Date.now() + 5000;
    while (Date.now() < deadline) {
      if (failed || apiChild.exitCode !== null || apiChild.signalCode !== null) break;
      try {
        const response = await fetch(apiUrl + '/ready', {
          signal: AbortSignal.timeout(500),
          redirect: 'error',
        });
        if (response.ok && (await response.json()).database === 'connected') return;
      } catch {
        /* The owned server may still be binding its socket. */
      }
      await delay(100);
    }
    await stopApi();
    throw new SystemEnvironmentError('La API aislada no quedó lista en cinco segundos.');
  }

  async function restartApi() {
    await stopApi();
    await startApi();
  }

  async function closeDesktop() {
    if (!electronApp) return;
    // Test teardown owns this entire Electron instance. Destroying its windows
    // bypasses a dirty editor's intentional beforeunload/close guard, while the
    // production application retains its normal protection.
    try {
      await bounded(
        electronApp.evaluate(({ BrowserWindow }) => {
          for (const window of BrowserWindow.getAllWindows()) window.destroy();
        }),
        5000,
        'No fue posible destruir las ventanas propias de prueba.',
      );
    } catch {
      /* A previously closed/disconnected application needs no IPC. */
    }
    try {
      await bounded(electronApp.close(), 15000, 'No fue posible cerrar Electron de prueba.');
    } catch {
      await stopChild(electronApp.process());
    }
    electronApp = undefined;
  }

  async function launchDesktop() {
    const electronEnv = { ...process.env };
    for (const key of [
      'ELECTRON_RUN_AS_NODE',
      'COPILOTO_DESKTOP_DEV',
      'DATABASE_URL',
      'TEST_DATABASE_URL',
      'OPENAI_API_KEY',
      'WHATSAPP_ACCESS_TOKEN',
      'WHATSAPP_APP_SECRET',
      'WHATSAPP_VERIFY_TOKEN',
      'COPILOTO_PASSWORD',
    ])
      delete electronEnv[key];
    const { _electron } = desktopRequire('playwright');
    try {
      electronApp = await _electron.launch({
        executablePath: desktopRequire('electron'),
        args: [
          desktopAppDir,
          '--user-data-dir=' + desktopProfile,
          ...(options.hidden
            ? ['--disable-backgrounding-occluded-windows', '--disable-renderer-backgrounding']
            : []),
        ],
        ...(options.recordVideo
          ? { recordVideo: { dir: artifactsDir, size: { width: 1280, height: 850 } } }
          : {}),
        env: electronEnv,
        chromiumSandbox: true,
        timeout: 30000,
      });
    } catch (error) {
      let diagnostic = String(error?.message ?? 'Electron launch failed.');
      const privateValues = [
        sourceUrl.href,
        sourceUrl.password,
        ...Object.entries(process.env)
          .filter(([key]) => /(?:TOKEN|SECRET|PASSWORD|API_KEY|DATABASE_URL)/i.test(key))
          .map(([, value]) => value),
      ];
      for (const value of privateValues)
        if (typeof value === 'string' && value.length > 3)
          diagnostic = diagnostic.replaceAll(value, '[oculto]');
      await writeFile(path.join(artifactsDir, 'electron-launch.log'), diagnostic + '\n');
      throw error;
    }
    const page = await electronApp.firstWindow({ timeout: 30000 });
    await page.waitForLoadState('domcontentloaded');
    if (options.hidden)
      await electronApp.evaluate(({ BrowserWindow }) => {
        for (const window of BrowserWindow.getAllWindows()) {
          window.webContents.setBackgroundThrottling(false);
          window.hide();
        }
      });
    return { electronApp, page };
  }

  async function restartDesktop() {
    await closeDesktop();
    return launchDesktop();
  }

  async function request(method, route, body, token) {
    if (typeof route !== 'string' || !route.startsWith('/') || route.startsWith('//'))
      throw new SystemEnvironmentError('La ruta de prueba debe pertenecer a la API local.');
    const target = new URL(route, apiUrl);
    if (target.origin !== apiUrl)
      throw new SystemEnvironmentError('La ruta de prueba debe pertenecer a la API local.');
    let response;
    try {
      response = await fetch(target, {
        method,
        redirect: 'error',
        signal: AbortSignal.timeout(20000),
        headers: {
          ...(token ? { Authorization: `Bearer ${token}` } : {}),
          ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
        },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      });
    } catch {
      throw new SystemEnvironmentError(
        'La API aislada no respondió a la solicitud de prueba.',
        'SYSTEM_API_UNAVAILABLE',
      );
    }
    if (response.status === 204) return undefined;
    let result;
    try {
      result = await response.json();
    } catch {
      throw new SystemEnvironmentError(
        'La API aislada devolvió una respuesta no válida.',
        'SYSTEM_INVALID_RESPONSE',
        response.status,
      );
    }
    if (!response.ok) {
      const code =
        typeof result?.code === 'string' && /^[A-Z_]{1,100}$/.test(result.code)
          ? result.code
          : 'HTTP_ERROR';
      throw new SystemEnvironmentError(
        `La solicitud de prueba fue rechazada: HTTP ${response.status}, ${code}.`,
        code,
        response.status,
      );
    }
    return result;
  }

  async function cleanup() {
    const result = {
      databaseDropped: false,
      electronClosed: true,
      apiStopped: true,
      poolClosed: true,
      adminClosed: true,
      failures: [],
    };
    if (electronApp) {
      try {
        await closeDesktop();
      } catch {
        result.electronClosed = false;
        result.failures.push('electron_process');
      }
    }
    try {
      await stopApi();
    } catch {
      result.apiStopped = false;
      result.failures.push('api_process');
    }
    if (pool) {
      try {
        await bounded(pool.end(), 10000, 'No fue posible cerrar las conexiones propias de prueba.');
      } catch {
        result.poolClosed = false;
        result.failures.push('test_pool');
      }
    }
    if (owned.has(databaseName)) {
      // Never drop an existing user database or force other sessions closed.
      if (!ownedDatabasePattern.test(databaseName) || !result.apiStopped || !result.poolClosed)
        result.failures.push('database_cleanup_precondition');
      else {
        try {
          await admin.query(`DROP DATABASE "${databaseName}"`);
          owned.delete(databaseName);
          result.databaseDropped = true;
        } catch {
          result.failures.push('owned_database');
        }
      }
    }
    try {
      await bounded(
        admin.end(),
        10000,
        'No fue posible cerrar la conexión administrativa de prueba.',
      );
    } catch {
      result.adminClosed = false;
      result.failures.push('admin_pool');
    }
    return result;
  }

  async function close() {
    if (closeResult) return closeResult;
    if (!closing)
      closing = cleanup().then((result) => {
        closeResult = result;
        return result;
      });
    return closing;
  }

  try {
    artifactsDir = await workspaceDirectory('tmp', 'system', identifier);
    const appDir = await workspaceDirectory('tmp', 'system', identifier, 'app');
    const electronDir = await workspaceDirectory(
      'tmp',
      'system',
      identifier,
      'app',
      'dist-electron',
    );
    const profile = await workspaceDirectory('tmp', 'system', identifier, 'profile');
    desktopAppDir = appDir;
    desktopProfile = profile;
    const rendererDir = path.join(appDir, 'dist');
    const port = await freePort();
    apiUrl = `http://127.0.0.1:${port}`;
    apiEnvironment = {
      ...process.env,
      DATABASE_URL: databaseUrl.href,
      API_HOST: '127.0.0.1',
      API_PORT: String(port),
      CHANNELS_WORKER_ENABLED: 'false',
      LLM_PROVIDER: 'rules',
      LLM_TIMEOUT_MS: '15000',
      LLM_MAX_OUTPUT_TOKENS: '800',
      MARKETPLACES_WORKER_ENABLED: 'false',
      UBER_EATS_ENABLED: 'false',
      PEDIDOSYA_ENABLED: 'false',
      LLM_DAILY_CALL_LIMIT: '0',
      LLM_DAILY_TOKEN_LIMIT: '0',
      WHATSAPP_ENABLED: 'false',
      WHATSAPP_SEND_ENABLED: 'false',
      ALLOW_DEMO_SEED: 'true',
    };
    stage = 'crear la base aislada';
    if (!ownedDatabasePattern.test(databaseName))
      throw new SystemEnvironmentError('El nombre de la base aislada no es válido.');
    await admin.query(`CREATE DATABASE "${databaseName}"`);
    owned.add(databaseName);
    stage = 'aplicar migraciones y semilla';
    for (const operation of ['migrate', 'seed'])
      runNode(
        [path.join(root, 'apps/api/scripts/database.mjs'), operation],
        root,
        apiEnvironment,
        path.join(artifactsDir, 'database.log'),
      );
    pool = new Pool({
      connectionString: databaseUrl.href,
      max: 5,
      connectionTimeoutMillis: 5000,
      query_timeout: 10000,
    });
    pool.on('error', () => {});
    stage = 'crear usuarios sintéticos';
    const { hashPassword } = await import(new URL('../../apps/api/dist/auth.js', import.meta.url));
    const users = {};
    for (const role of ['admin', 'atencion', 'cocina']) {
      const user = {
        id: randomUUID(),
        username: `system-${identifier.slice(0, 16)}-${role}`,
        password: 'System-' + randomBytes(20).toString('base64url'),
        role,
      };
      await pool.query(
        'INSERT INTO users(id,username,display_name,password_hash,role) VALUES($1,$2,$3,$4,$5)',
        [
          user.id,
          user.username,
          `Prueba integral · ${role}`,
          await hashPassword(user.password),
          role,
        ],
      );
      users[role] = user;
    }
    stage = 'iniciar la API aislada';
    await startApi();
    stage = 'compilar el renderer aislado';
    const vite = path.join(
      path.dirname(desktopRequire.resolve('vite/package.json')),
      'bin/vite.js',
    );
    // The output is new and owned by this run; normal dist and any running user
    // application remain untouched. Vite receives the actual API origin for CSP.
    runNode(
      [vite, 'build', '--outDir', rendererDir],
      path.join(root, 'apps/desktop'),
      { ...apiEnvironment, CI: 'true', VITE_API_URL: apiUrl },
      path.join(artifactsDir, 'renderer-build.log'),
    );
    await copyFile(
      path.join(root, 'apps/desktop/dist-electron/main.js'),
      path.join(electronDir, 'main.js'),
    );
    await copyFile(
      path.join(root, 'apps/desktop/dist-electron/preload.cjs'),
      path.join(electronDir, 'preload.cjs'),
    );
    await writeFile(
      path.join(appDir, 'package.json'),
      JSON.stringify({
        name: `copiloto-system-${identifier}`,
        version: '0.1.0',
        type: 'module',
        main: 'dist-electron/main.js',
      }),
    );
    stage = 'abrir Electron aislado';
    const { page } = await launchDesktop();
    return {
      pool,
      apiUrl,
      users,
      electronApp,
      page,
      artifactsDir,
      request,
      stopApi,
      restartApi,
      restartDesktop,
      close,
    };
  } catch {
    const cleanup = await close();
    const error = new SystemEnvironmentError(
      `No se pudo ${stage}; consultar los logs locales de la prueba.`,
    );
    error.cleanup = cleanup;
    if (artifactsDir) error.artifactsDir = artifactsDir;
    throw error;
  }
}
