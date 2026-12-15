import path from 'node:path';
import {
  createDump,
  isMain,
  loadRootEnvironment,
  parseDatabaseUrl,
  PostgresToolError,
  prepareOutputDirectory,
  reportToolFailure,
  resolvePostgresContainer,
  workspaceRoot,
} from './postgres-tools.mjs';

export async function backup() {
  loadRootEnvironment();
  if (!process.env.DATABASE_URL)
    throw new PostgresToolError('Define DATABASE_URL para respaldar la base del proyecto.');
  parseDatabaseUrl(process.env.DATABASE_URL);
  const container = await resolvePostgresContainer();
  const directory = await prepareOutputDirectory('tmp/backups');
  const dump = await createDump({
    container,
    connectionString: process.env.DATABASE_URL,
    outputDirectory: directory,
  });
  console.log('Respaldo PostgreSQL creado y verificado con SHA-256.');
  console.log(`Archivo: ${path.relative(workspaceRoot, dump.outputPath)}`);
  console.log(`Manifest: ${path.relative(workspaceRoot, dump.manifestPath)}`);
  return dump;
}

if (isMain(import.meta.url)) await backup().catch(reportToolFailure);
