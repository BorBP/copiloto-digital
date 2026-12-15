import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import electronExecutable from 'electron';

const environment = { ...process.env };
delete environment.ELECTRON_RUN_AS_NODE;
delete environment.COPILOTO_DESKTOP_DEV;
const child = spawn(electronExecutable, ['.'], {
  cwd: fileURLToPath(new URL('..', import.meta.url)),
  stdio: 'inherit',
  env: environment,
});
child.on('error', (error) => {
  console.error(error.message);
  process.exitCode = 1;
});
child.on('exit', (code) => {
  process.exitCode = code ?? 1;
});
for (const signal of ['SIGINT', 'SIGTERM']) {
  process.on(signal, () => {
    if (child.exitCode === null) child.kill();
  });
}
