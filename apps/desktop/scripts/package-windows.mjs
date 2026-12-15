import { createHash, randomUUID } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { cp, mkdir, readFile, readdir, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const directory = fileURLToPath(new URL('../', import.meta.url));
const root = path.resolve(directory, '../..');
const require = createRequire(import.meta.url);
const { build, Platform, Arch } = require('electron-builder');
const electron = require('electron');
const packageJson = JSON.parse(await readFile(path.join(directory, 'package.json'), 'utf8'));
const electronVersion = require('electron/package.json').version;
const run = randomUUID().replaceAll('-', '');
const stage = path.join(root, 'tmp', 'packaging', run, 'app');
const output = path.join(root, 'release', `${packageJson.version}-${run.slice(0, 8)}`);
const digest = (bytes) => createHash('sha256').update(bytes).digest('hex');
async function filesManifest(directory, prefix = '') {
  const result = [];
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    const file = path.join(directory, entry.name);
    const relative = prefix + entry.name;
    if (entry.isSymbolicLink())
      throw new Error('El paquete no admite enlaces en los archivos compilados.');
    if (entry.isDirectory()) result.push(...(await filesManifest(file, relative + '/')));
    else if (entry.isFile()) result.push({ file: relative, sha256: digest(await readFile(file)) });
  }
  return result.sort((a, b) => a.file.localeCompare(b.file));
}

try {
  if (process.platform !== 'win32')
    throw new Error('Ejecuta el empaquetado Windows desde Windows.');
  await mkdir(stage, { recursive: true });
  await mkdir(output, { recursive: true });
  await cp(path.join(directory, 'dist'), path.join(stage, 'dist'), {
    recursive: true,
    dereference: false,
  });
  await cp(path.join(directory, 'dist-electron'), path.join(stage, 'dist-electron'), {
    recursive: true,
    dereference: false,
  });
  await writeFile(
    path.join(stage, 'package.json'),
    JSON.stringify(
      {
        name: 'copiloto-digital',
        version: packageJson.version,
        private: true,
        type: 'module',
        main: 'dist-electron/main.js',
        description: 'Gestión de atención y cocina',
        author: 'Equipo Copiloto Digital',
        license: 'UNLICENSED',
      },
      null,
      2,
    ),
  );
  process.env.CSC_IDENTITY_AUTO_DISCOVERY = 'false';
  await build({
    projectDir: directory,
    targets: Platform.WINDOWS.createTarget(['nsis', 'portable'], Arch.x64),
    config: {
      appId: 'cl.copiloto.digital',
      productName: 'Copiloto Digital',
      executableName: 'CopilotoDigital',
      directories: { app: stage, output },
      // Renderer dependencies are already bundled by Vite; the main/preload use
      // only Node/Electron. Exclude builder's automatic dependency collection.
      files: ['dist/**/*', 'dist-electron/**/*', 'package.json', '!node_modules/**/*'],
      electronDist: path.dirname(electron),
      electronVersion,
      asar: true,
      npmRebuild: false,
      artifactName: 'Copiloto-Digital-${version}-${arch}.${ext}',
      win: { signAndEditExecutable: false },
      nsis: {
        artifactName: 'Copiloto-Digital-${version}-${arch}-setup.${ext}',
        oneClick: false,
        perMachine: false,
        allowElevation: false,
        allowToChangeInstallationDirectory: true,
        deleteAppDataOnUninstall: false,
        createDesktopShortcut: true,
      },
      portable: { artifactName: 'Copiloto-Digital-${version}-${arch}-portable.${ext}' },
    },
  });
  const artifacts = [];
  for (const name of await readdir(output)) {
    if (!name.endsWith('.exe')) continue;
    const bytes = await readFile(path.join(output, name));
    artifacts.push({ file: name, bytes: bytes.length, sha256: digest(bytes) });
  }
  if (artifacts.length !== 2) throw new Error('Se esperaban instalador y ejecutable portable.');
  const html = await readFile(path.join(stage, 'dist/index.html'), 'utf8');
  const apiOrigin = html.match(/connect-src 'self' (https?:\/\/[^;\s]+)/)?.[1] ?? null;
  const manifest = {
    version: packageJson.version,
    electronVersion,
    arch: 'x64',
    platform: 'win32',
    generatedAt: new Date().toISOString(),
    signed: false,
    apiOrigin,
    artifacts,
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
    packagedFiles: await filesManifest(stage),
    cleanMachineInstallationVerified: false,
  };
  await writeFile(path.join(output, 'manifest.json'), JSON.stringify(manifest, null, 2) + '\n');
  console.log(
    JSON.stringify({ status: 'packaged', output: path.relative(root, output), ...manifest }),
  );
} catch (error) {
  console.error(error instanceof Error ? error.message : 'No se pudo generar el paquete Windows.');
  process.exit(1);
}
