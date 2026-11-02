import { constants } from 'node:fs';
import { copyFile, lstat, mkdir, readdir, readFile, realpath, unlink } from 'node:fs/promises';
import path from 'node:path';
import { config } from 'dotenv';
import { backup } from './backup.mjs';
import { isMain, verifyBackupFile, workspaceRoot } from './postgres-tools.mjs';

const dumpName = /^copiloto_backup_\d{4}-\d{2}-\d{2}T[0-9TZ-]+_[0-9a-f-]{36}\.dump$/;

export async function copyAndPruneBackup(artifact, { destination, retentionDays = 14, projectRoot = workspaceRoot }) {
  if (!path.isAbsolute(destination ?? '') || !Number.isInteger(retentionDays) || retentionDays < 1 || retentionDays > 365) {
    throw new Error('Configura una carpeta absoluta independiente y retención entre 1 y 365 días.');
  }
  const base = path.resolve(destination);
  const sourceRoot = await realpath(projectRoot);
  const destinationRoot = await realpath(base);
  const comparison = path.relative(sourceRoot, destinationRoot);
  const inverse = path.relative(destinationRoot, sourceRoot);
  if (!comparison || (!comparison.startsWith('..' + path.sep) && comparison !== '..' && !path.isAbsolute(comparison)) ||
      !inverse || (!inverse.startsWith('..' + path.sep) && inverse !== '..' && !path.isAbsolute(inverse)) ||
      destinationRoot === path.parse(destinationRoot).root || (await lstat(base)).isSymbolicLink()) {
    throw new Error('El destino debe ser una carpeta independiente, no el proyecto, sus padres o sus subcarpetas.');
  }
  const managed = path.join(destinationRoot, 'copiloto-managed');
  await mkdir(managed, { recursive: true });
  if ((await lstat(managed)).isSymbolicLink() || !(await lstat(managed)).isDirectory()) throw new Error('El destino administrado no admite enlaces.');
  await verifyBackupFile(artifact.outputPath, artifact.manifest, { root: projectRoot });
  const name = path.basename(artifact.outputPath);
  if (!dumpName.test(name)) throw new Error('Nombre de respaldo no administrado.');
  const target = path.join(managed, name);
  await copyFile(artifact.outputPath, target, constants.COPYFILE_EXCL);
  await copyFile(artifact.manifestPath, `${target}.manifest.json`, constants.COPYFILE_EXCL);
  await verifyBackupFile(target, artifact.manifest, { root: destinationRoot });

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
      const manifest = JSON.parse(await readFile(`${candidate}.manifest.json`, 'utf8'));
      if (manifest.file !== entry.name || !Number.isFinite(Date.parse(manifest.createdAt)) || Date.parse(manifest.createdAt) >= cutoff) continue;
      await verifyBackupFile(candidate, manifest, { root: destinationRoot });
      await unlink(candidate);
      await unlink(`${candidate}.manifest.json`);
      removed++;
    } catch { /* An unverified/foreign artifact is retained for manual review. */ }
  }
  return { copiedAndVerified: true, retentionDays, removedPairs: removed };
}

export async function scheduledBackup() {
  config({ path: path.join(workspaceRoot, '.env.backup'), quiet: true });
  if (!process.env.BACKUP_COPY_DIRECTORY) throw new Error('Configura BACKUP_COPY_DIRECTORY en .env.backup.');
  if (process.env.BACKUP_DATABASE_URL) process.env.DATABASE_URL = process.env.BACKUP_DATABASE_URL;
  if (process.env.BACKUP_POSTGRES_CONTAINER) process.env.RECOVERY_POSTGRES_CONTAINER = process.env.BACKUP_POSTGRES_CONTAINER;
  const artifact = await backup();
  const result = await copyAndPruneBackup(artifact, { destination: process.env.BACKUP_COPY_DIRECTORY,
    retentionDays: Number(process.env.BACKUP_RETENTION_DAYS ?? '14') });
  console.log(JSON.stringify(result));
}

if (isMain(import.meta.url)) {
  try { await scheduledBackup(); }
  catch { console.error('Respaldo programado falló; no se confirma copia independiente. Revisa configuración, permisos y PostgreSQL.'); process.exitCode = 1; }
}
