import { randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
import { mkdir, cp, writeFile, access, readFile } from 'node:fs/promises';
import path from 'node:path';
import { spawn, spawnSync, execFileSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import { root, DemoError, loadDemoConfiguration, reportFailure } from './demo-lib.mjs';

const desktopRequire = createRequire(new URL('../apps/desktop/package.json', import.meta.url));

export async function buildDemoDesktop() {
  const config = await loadDemoConfiguration();
  const main = path.join(root, 'apps/desktop/dist-electron/main.js');
  await access(main).catch(() => {
    throw new DemoError('Falta compilar Electron. Ejecuta primero pnpm.cmd build.');
  });
  const outputRoot = path.join(root, 'tmp/demo-desktop');
  const application = path.join(outputRoot, randomUUID().replaceAll('-', ''), 'app');
  const profile = path.join(outputRoot, 'profile');
  await mkdir(application, { recursive: true });
  await mkdir(path.join(profile, 'session'), { recursive: true });
  const vite = path.join(path.dirname(desktopRequire.resolve('vite/package.json')), 'bin/vite.js');
  const result = spawnSync(
    process.execPath,
    [vite, 'build', '--outDir', path.join(application, 'dist')],
    {
      cwd: path.join(root, 'apps/desktop'),
      env: { ...process.env, VITE_API_URL: config.COPILOTO_API_URL },
      windowsHide: true,
      shell: false,
      encoding: 'utf8',
      timeout: 120000,
      maxBuffer: 1024 * 1024,
    },
  );
  if (result.error || result.status !== 0)
    throw new DemoError(
      'No se pudo compilar el escritorio de demostración; revisa el build del proyecto. El dist habitual no se modificó.',
    );
  const html = await readFile(path.join(application, 'dist/index.html'), 'utf8');
  if (!html.includes("connect-src 'self' " + config.COPILOTO_API_URL))
    throw new DemoError('El escritorio generado no tiene el origen demo esperado. No se abrirá.');
  await cp(path.join(root, 'apps/desktop/dist-electron'), path.join(application, 'dist-electron'), {
    recursive: true,
  });
  await writeFile(
    path.join(application, 'package.json'),
    JSON.stringify(
      {
        name: 'copiloto-digital-demo',
        version: '0.1.0',
        type: 'module',
        main: 'bootstrap.mjs',
        private: true,
      },
      null,
      2,
    ) + '\n',
  );
  await writeFile(
    path.join(application, 'bootstrap.mjs'),
    `import {app} from 'electron';\napp.setName('Copiloto Digital · Demo');\napp.setPath('userData',${JSON.stringify(profile)});\napp.setPath('sessionData',${JSON.stringify(path.join(profile, 'session'))});\nawait import('./dist-electron/main.js');\n`,
  );
  const record = {
    kind: 'copiloto-simulator-demo-desktop',
    apiUrl: config.COPILOTO_API_URL,
    application,
    profile,
    generatedAt: new Date().toISOString(),
    sourceCommit: execFileSync('git', ['rev-parse', 'HEAD'], {
      cwd: root,
      encoding: 'utf8',
      windowsHide: true,
    }).trim(),
    sourceWorkingTreeDirty: !!execFileSync('git', ['status', '--porcelain'], {
      cwd: root,
      encoding: 'utf8',
      windowsHide: true,
    }).trim(),
    usualDesktopDistModified: false,
    operationalProfileUsed: false,
  };
  await writeFile(path.join(outputRoot, 'latest.json'), JSON.stringify(record, null, 2) + '\n');
  return record;
}

async function start() {
  if (process.argv.slice(2).some((arg) => arg !== '--build-only'))
    throw new DemoError('Uso: node scripts/demo-desktop.mjs [--build-only]');
  const record = await buildDemoDesktop();
  if (process.argv.includes('--build-only')) {
    console.log(JSON.stringify(record));
    return;
  }
  try {
    const ready = await fetch(record.apiUrl + '/ready', {
      redirect: 'error',
      signal: AbortSignal.timeout(3000),
    });
    if (!ready.ok || (await ready.json()).database !== 'connected') throw new Error('not ready');
  } catch {
    throw new DemoError(
      'Inicia node scripts/demo-start.mjs antes de abrir el escritorio de demostración.',
    );
  }
  const env = { ...process.env };
  delete env.ELECTRON_RUN_AS_NODE;
  delete env.COPILOTO_DESKTOP_DEV;
  const child = spawn(
    desktopRequire('electron'),
    [record.application, '--user-data-dir=' + record.profile],
    {
      cwd: root,
      env,
      stdio: 'inherit',
      shell: false,
      windowsHide: false,
    },
  );
  const stop = () => child.kill('SIGTERM');
  for (const signal of ['SIGINT', 'SIGTERM']) process.once(signal, stop);
  child.once('error', () => {
    console.error('No se pudo abrir Electron de demostración.');
    process.exitCode = 1;
  });
  child.once('exit', (code) => {
    for (const signal of ['SIGINT', 'SIGTERM']) process.removeListener(signal, stop);
    if (code && code !== 0) {
      console.error('El escritorio de demostración terminó antes de lo esperado.');
      process.exitCode = 1;
    }
  });
  console.log('Copiloto de demostración abierto con API 3002 y perfil separado.');
}

if (process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url)
  await start().catch(reportFailure);
