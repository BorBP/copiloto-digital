import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { createServer } from 'vite';
import electronExecutable from 'electron';

const require = createRequire(import.meta.url);
const projectDirectory = fileURLToPath(new URL('..', import.meta.url));

function compileElectron() {
  return new Promise((resolve, reject) => {
    const child = spawn(
      process.execPath,
      [require.resolve('typescript/bin/tsc'), '-p', 'tsconfig.electron.json'],
      {
        cwd: projectDirectory,
        stdio: 'inherit',
      },
    );
    child.on('error', reject);
    child.on('exit', (code) =>
      code === 0 ? resolve() : reject(new Error(`TypeScript finalizó con código ${code}.`)),
    );
  });
}

await compileElectron();
const server = await createServer({ root: projectDirectory });
await server.listen();
server.printUrls();

const electronEnvironment = { ...process.env, COPILOTO_DESKTOP_DEV: '1' };
delete electronEnvironment.ELECTRON_RUN_AS_NODE;
const electron = spawn(electronExecutable, ['.'], {
  cwd: projectDirectory,
  stdio: 'inherit',
  env: electronEnvironment,
});

let closing = false;
async function close(code = 0) {
  if (closing) return;
  closing = true;
  if (electron.exitCode === null) electron.kill();
  await server.close();
  process.exitCode = code;
}

electron.on('error', async (error) => {
  console.error('No se pudo iniciar Electron:', error.message);
  await close(1);
});
electron.on('exit', (code) => void close(code ?? 0));
process.on('SIGINT', () => void close());
process.on('SIGTERM', () => void close());
