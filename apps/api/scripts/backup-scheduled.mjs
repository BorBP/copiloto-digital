import { constants } from 'node:fs';
import {
  copyFile,
  lstat,
  mkdir,
  open,
  readdir,
  realpath,
  unlink,
  writeFile,
} from 'node:fs/promises';
import path from 'node:path';
import { config } from 'dotenv';
import { backup } from './backup.mjs';
import {
  assertInsideWorkspace,
  isMain,
  verifyBackupFile,
  workspaceRoot,
} from './postgres-tools.mjs';

const dumpName = /^copiloto_backup_\d{4}-\d{2}-\d{2}T[0-9TZ-]+_[0-9a-f-]{36}\.dump$/;
const manifestFields = ['format', 'file', 'bytes', 'sha256', 'createdAt'];
const sameManifest = (first, second) =>
  second &&
  typeof second === 'object' &&
  !Array.isArray(second) &&
  Object.keys(second).length === manifestFields.length &&
  manifestFields.every((field) => first[field] === second[field]);

// The persisted manifest is a separate trust boundary from the in-memory
// object returned by pg_dump. Never copy arbitrary manifest bytes offsite.
async function readManifestFile(file, root) {
  try {
    const absolute = assertInsideWorkspace(root, file);
    const canonicalRoot = await realpath(root);
    let current = path.resolve(root);
    const segments = path.relative(current, absolute).split(path.sep);
    for (let index = 0; index < segments.length; index++) {
      current = path.join(current, segments[index]);
      const metadata = await lstat(current);
      if (
        metadata.isSymbolicLink() ||
        (index < segments.length - 1 ? !metadata.isDirectory() : !metadata.isFile())
      )
        throw new Error();
      assertInsideWorkspace(canonicalRoot, await realpath(current));
    }
    const handle = await open(absolute, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
    try {
      const before = await handle.stat();
      if (!before.isFile() || before.size < 1 || before.size > 8192) throw new Error();
      const buffer = Buffer.alloc(8193);
      const { bytesRead } = await handle.read(buffer, 0, buffer.length, 0);
      const after = await handle.stat();
      if (
        bytesRead !== before.size ||
        after.size !== before.size ||
        after.mtimeMs !== before.mtimeMs
      )
        throw new Error();
      const value = JSON.parse(buffer.subarray(0, bytesRead).toString('utf8'));
      if (
        !value ||
        typeof value !== 'object' ||
        Array.isArray(value) ||
        Object.keys(value).length !== manifestFields.length ||
        manifestFields.some((field) => !Object.hasOwn(value, field)) ||
        value.format !== 'postgresql-custom' ||
        typeof value.file !== 'string' ||
        !dumpName.test(value.file) ||
        !Number.isSafeInteger(value.bytes) ||
        value.bytes < 1 ||
        typeof value.sha256 !== 'string' ||
        !/^[0-9a-f]{64}$/.test(value.sha256) ||
        typeof value.createdAt !== 'string' ||
        value.createdAt.length > 64 ||
        !Number.isFinite(Date.parse(value.createdAt))
      )
        throw new Error();
      return Object.fromEntries(manifestFields.map((field) => [field, value[field]]));
    } finally {
      await handle.close();
    }
  } catch {
    throw new Error(
      'El manifest de respaldo no es un archivo regular válido dentro de su carpeta autorizada.',
    );
  }
}

export async function copyAndPruneBackup(
  artifact,
  { destination, retentionDays = 14, projectRoot = workspaceRoot },
) {
  if (
    !path.isAbsolute(destination ?? '') ||
    !Number.isInteger(retentionDays) ||
    retentionDays < 1 ||
    retentionDays > 365
  ) {
    throw new Error('Configura una carpeta absoluta independiente y retención entre 1 y 365 días.');
  }
  const base = path.resolve(destination);
  const sourceRoot = await realpath(projectRoot);
  const destinationRoot = await realpath(base);
  const comparison = path.relative(sourceRoot, destinationRoot);
  const inverse = path.relative(destinationRoot, sourceRoot);
  if (
    !comparison ||
    (!comparison.startsWith('..' + path.sep) &&
      comparison !== '..' &&
      !path.isAbsolute(comparison)) ||
    !inverse ||
    (!inverse.startsWith('..' + path.sep) && inverse !== '..' && !path.isAbsolute(inverse)) ||
    destinationRoot === path.parse(destinationRoot).root ||
    (await lstat(base)).isSymbolicLink()
  ) {
    throw new Error(
      'El destino debe ser una carpeta independiente, no el proyecto, sus padres o sus subcarpetas.',
    );
  }
  const managed = path.join(destinationRoot, 'copiloto-managed');
  await mkdir(managed, { recursive: true });
  if ((await lstat(managed)).isSymbolicLink() || !(await lstat(managed)).isDirectory())
    throw new Error('El destino administrado no admite enlaces.');
  if (path.resolve(artifact.manifestPath) !== path.resolve(artifact.outputPath + '.manifest.json'))
    throw new Error('El manifest debe corresponder al archivo de respaldo.');
  const manifest = await readManifestFile(artifact.manifestPath, projectRoot);
  if (!sameManifest(manifest, artifact.manifest))
    throw new Error('El manifest persistido no coincide con la evidencia del respaldo.');
  await verifyBackupFile(artifact.outputPath, artifact.manifest, { root: projectRoot });
  const name = path.basename(artifact.outputPath);
  if (!dumpName.test(name)) throw new Error('Nombre de respaldo no administrado.');
  const target = path.join(managed, name);
  await copyFile(artifact.outputPath, target, constants.COPYFILE_EXCL);
  await writeFile(`${target}.manifest.json`, JSON.stringify(manifest, null, 2) + '\n', {
    flag: 'wx',
    mode: 0o600,
  });
  const copiedManifest = await readManifestFile(`${target}.manifest.json`, destinationRoot);
  if (!sameManifest(manifest, copiedManifest))
    throw new Error('El manifest de la copia independiente cambió durante la verificación.');
  await verifyBackupFile(target, copiedManifest, { root: destinationRoot });

  // Retention touches only regular, complete pairs with our strict name and a
  // matching manifest, after the new independent copy has been verified.
  let removed = 0;
  const cutoff = Date.now() - retentionDays * 86400000;
  for (const entry of await readdir(managed, { withFileTypes: true })) {
    if (!entry.isFile() || !dumpName.test(entry.name) || entry.name === name) continue;
    const candidate = path.join(managed, entry.name);
    try {
      const metadata = await lstat(`${candidate}.manifest.json`);
      if (!metadata.isFile() || metadata.isSymbolicLink()) continue;
      const manifest = await readManifestFile(`${candidate}.manifest.json`, destinationRoot);
      if (
        manifest.file !== entry.name ||
        !Number.isFinite(Date.parse(manifest.createdAt)) ||
        Date.parse(manifest.createdAt) >= cutoff
      )
        continue;
      await verifyBackupFile(candidate, manifest, { root: destinationRoot });
      await unlink(candidate);
      await unlink(`${candidate}.manifest.json`);
      removed++;
    } catch {
      /* An unverified/foreign artifact is retained for manual review. */
    }
  }
  return { copiedAndVerified: true, retentionDays, removedPairs: removed };
}

export async function scheduledBackup() {
  config({ path: path.join(workspaceRoot, '.env.backup'), quiet: true });
  if (!process.env.BACKUP_COPY_DIRECTORY)
    throw new Error('Configura BACKUP_COPY_DIRECTORY en .env.backup.');
  if (process.env.BACKUP_DATABASE_URL) process.env.DATABASE_URL = process.env.BACKUP_DATABASE_URL;
  if (process.env.BACKUP_POSTGRES_CONTAINER)
    process.env.RECOVERY_POSTGRES_CONTAINER = process.env.BACKUP_POSTGRES_CONTAINER;
  const artifact = await backup();
  const result = await copyAndPruneBackup(artifact, {
    destination: process.env.BACKUP_COPY_DIRECTORY,
    retentionDays: Number(process.env.BACKUP_RETENTION_DAYS ?? '14'),
  });
  console.log(JSON.stringify(result));
}

if (isMain(import.meta.url)) {
  try {
    await scheduledBackup();
  } catch {
    console.error(
      'Respaldo programado falló; no se confirma copia independiente. Revisa configuración, permisos y PostgreSQL.',
    );
    process.exitCode = 1;
  }
}
