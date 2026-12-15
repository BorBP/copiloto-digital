import { createHash, randomUUID } from 'node:crypto';
import { spawn } from 'node:child_process';
import { createReadStream } from 'node:fs';
import { lstat, mkdir, open, realpath, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { config } from 'dotenv';
import pg from 'pg';

export const workspaceRoot = fileURLToPath(new URL('../../../', import.meta.url));
const databaseIdentifier = /^[A-Za-z_][A-Za-z0-9_-]{0,62}$/;
const userIdentifier = /^[A-Za-z_][A-Za-z0-9_.-]{0,62}$/;
const recoveryIdentifier = /^copiloto_recovery_[0-9a-f]{32}$/;

export class PostgresToolError extends Error {}

export function loadRootEnvironment() {
  config({ path: path.join(workspaceRoot, '.env'), quiet: true });
}

export function parseDatabaseUrl(value) {
  let url;
  try {
    url = new URL(value);
  } catch {
    throw new PostgresToolError('Define una URL PostgreSQL válida y una base explícita.');
  }
  if (!['postgres:', 'postgresql:'].includes(url.protocol) || !url.hostname || url.hash) {
    throw new PostgresToolError('Define una URL PostgreSQL válida y una base explícita.');
  }
  let username;
  let database;
  try {
    username = decodeURIComponent(url.username);
    database = decodeURIComponent(url.pathname.slice(1));
  } catch {
    throw new PostgresToolError('La identidad PostgreSQL contiene una codificación inválida.');
  }
  if (!databaseIdentifier.test(database) || !userIdentifier.test(username)) {
    throw new PostgresToolError(
      'Indica usuario y nombre de base PostgreSQL explícitos con identificadores simples.',
    );
  }
  return { url, username, database };
}

export function validateContainer(value) {
  if (typeof value !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9_.-]{0,127}$/.test(value)) {
    throw new PostgresToolError('El contenedor PostgreSQL debe ser un nombre o ID simple.');
  }
  return value;
}

export function assertInsideWorkspace(root, target) {
  const absoluteRoot = path.resolve(root);
  const absoluteTarget = path.resolve(target);
  const relative = path.relative(absoluteRoot, absoluteTarget);
  if (
    !relative ||
    relative === '..' ||
    relative.startsWith(`..${path.sep}`) ||
    path.isAbsolute(relative)
  ) {
    throw new PostgresToolError('La salida debe permanecer dentro de la carpeta del proyecto.');
  }
  return absoluteTarget;
}

// Walk each component rather than traversing an existing symlink/junction before
// validating. Outputs always use our fixed tmp subdirectories and random names.
export async function prepareOutputDirectory(relativeDirectory, root = workspaceRoot) {
  const candidate = assertInsideWorkspace(root, path.resolve(root, relativeDirectory));
  const canonicalRoot = await realpath(root);
  let current = path.resolve(root);
  for (const segment of path.relative(current, candidate).split(path.sep)) {
    current = path.join(current, segment);
    try {
      await mkdir(current);
    } catch (error) {
      if (error?.code !== 'EEXIST') throw error;
    }
    const metadata = await lstat(current);
    if (!metadata.isDirectory() || metadata.isSymbolicLink()) {
      throw new PostgresToolError(
        'La carpeta de salida no puede contener enlaces ni archivos intermedios.',
      );
    }
    assertInsideWorkspace(canonicalRoot, await realpath(current));
  }
  return candidate;
}

export function newRecoveryDatabase() {
  return `copiloto_recovery_${randomUUID().replaceAll('-', '')}`;
}

export function assertOwnedRecoveryDatabase(database, created) {
  if (!recoveryIdentifier.test(database) || !(created instanceof Set) || !created.has(database)) {
    throw new PostgresToolError(
      'Solo se permite operar sobre bases temporales creadas por esta ejecución.',
    );
  }
  return database;
}

export function quoteRecoveryDatabase(database, created) {
  assertOwnedRecoveryDatabase(database, created);
  return `"${database}"`;
}

export function databaseUrlFor(base, database) {
  if (!recoveryIdentifier.test(database))
    throw new PostgresToolError('Nombre temporal de recuperación inválido.');
  const parsed = parseDatabaseUrl(base);
  parsed.url.pathname = `/${database}`;
  return parsed.url.toString();
}

export function canonicalJson(value) {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;
  if (value && typeof value === 'object') {
    return `{${Object.keys(value)
      .sort()
      .map((key) => `${JSON.stringify(key)}:${canonicalJson(value[key])}`)
      .join(',')}}`;
  }
  return JSON.stringify(value);
}

export function snapshotDigest(rows) {
  const normalized = rows.map(canonicalJson).sort();
  return {
    rowCount: normalized.length,
    sha256: createHash('sha256').update(canonicalJson(normalized)).digest('hex'),
  };
}

export async function runCommand(
  executable,
  args,
  { cwd = workspaceRoot, env = process.env, stage = 'operación externa', timeoutMs = 120_000 } = {},
) {
  if (
    typeof executable !== 'string' ||
    !Array.isArray(args) ||
    args.some((value) => typeof value !== 'string')
  ) {
    throw new PostgresToolError('Los argumentos de proceso deben ser cadenas separadas.');
  }
  return new Promise((resolve, reject) => {
    const child = spawn(executable, args, {
      cwd,
      env,
      shell: false,
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let stdout = '';
    let settled = false;
    const finish = (error, result) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (error) reject(error);
      else resolve(result);
    };
    // Never forward subprocess stderr; it could contain connection information.
    child.stdout.on('data', (chunk) => {
      if (stdout.length < 1_000_000) stdout += chunk.toString();
    });
    child.stderr.on('data', () => {});
    const timer = setTimeout(() => {
      child.kill();
      finish(new PostgresToolError(`Tiempo agotado durante ${stage}.`));
    }, timeoutMs);
    child.on('error', () => finish(new PostgresToolError(`No fue posible iniciar ${stage}.`)));
    child.on('close', (code) =>
      code === 0
        ? finish(null, stdout.trim())
        : finish(new PostgresToolError(`Falló ${stage}; revisa el servicio y sus permisos.`)),
    );
  });
}

export async function resolvePostgresContainer(environment = process.env) {
  if (environment.RECOVERY_POSTGRES_CONTAINER)
    return validateContainer(environment.RECOVERY_POSTGRES_CONTAINER);
  const id = await runCommand('docker', ['compose', 'ps', '-q', 'postgres'], {
    stage: 'la detección del contenedor PostgreSQL',
  });
  return validateContainer(id);
}

export async function verifyCluster({ container, connectionString }) {
  validateContainer(container);
  const { username, database } = parseDatabaseUrl(connectionString);
  const pool = new pg.Pool({
    connectionString,
    max: 1,
    connectionTimeoutMillis: 5_000,
    query_timeout: 5_000,
  });
  pool.on('error', () => {}); // Subsequent queries fail through the sanitized path.
  let expected;
  try {
    const result = await pool.query(
      'SELECT system_identifier::text AS identity FROM pg_control_system()',
    );
    expected = result.rows[0]?.identity;
  } catch {
    throw new PostgresToolError(
      'No se pudo verificar el clúster de la URL PostgreSQL; revisa acceso y permiso a pg_control_system().',
    );
  } finally {
    await pool.end();
  }
  const actual = await runCommand(
    'docker',
    [
      'exec',
      container,
      'psql',
      '-X',
      '-A',
      '-t',
      '-U',
      username,
      '-d',
      database,
      '-c',
      'SELECT system_identifier::text FROM pg_control_system()',
    ],
    { stage: 'la identificación del clúster PostgreSQL' },
  );
  assertClusterIdentity(expected, actual);
}

export function assertClusterIdentity(expected, actual) {
  if (
    typeof expected !== 'string' ||
    !/^\d+$/.test(expected) ||
    !/^\d+$/.test(actual) ||
    expected !== actual
  ) {
    throw new PostgresToolError(
      'El contenedor y la URL no identifican el mismo clúster PostgreSQL; operación cancelada.',
    );
  }
}

export async function createDump({
  container,
  connectionString,
  outputDirectory,
  prefix = 'copiloto_backup',
}) {
  validateContainer(container);
  const { username, database } = parseDatabaseUrl(connectionString);
  await verifyCluster({ container, connectionString });
  if (!/^copiloto_(backup|recovery)$/.test(prefix))
    throw new PostgresToolError('Prefijo de respaldo inválido.');
  const directory = assertInsideWorkspace(workspaceRoot, outputDirectory);
  const canonicalDirectory = await realpath(directory);
  assertInsideWorkspace(await realpath(workspaceRoot), canonicalDirectory);
  const name = `${prefix}_${new Date().toISOString().replaceAll(/[:.]/g, '-')}_${randomUUID()}.dump`;
  const outputPath = assertInsideWorkspace(workspaceRoot, path.join(directory, name));
  const containerPath = `/tmp/${prefix}_${randomUUID().replaceAll('-', '')}.dump`;
  // Reserve this unique output; docker cp can only replace the file we created.
  const reserved = await open(outputPath, 'wx', 0o600);
  await reserved.close();
  await runCommand(
    'docker',
    ['exec', container, 'pg_dump', '-U', username, '-d', database, '-Fc', '-f', containerPath],
    { stage: 'pg_dump' },
  );
  await runCommand('docker', ['cp', `${container}:${containerPath}`, outputPath], {
    stage: 'la copia del respaldo',
  });
  const checksum = createHash('sha256');
  for await (const chunk of createReadStream(outputPath)) checksum.update(chunk);
  const metadata = await stat(outputPath);
  if (metadata.size === 0) throw new PostgresToolError('El respaldo está vacío.');
  const manifest = {
    format: 'postgresql-custom',
    createdAt: new Date().toISOString(),
    file: name,
    bytes: metadata.size,
    sha256: checksum.digest('hex'),
  };
  const manifestPath = `${outputPath}.manifest.json`;
  await writeFile(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`, {
    flag: 'wx',
    mode: 0o600,
  });
  return { outputPath, manifestPath, containerPath, manifest };
}

export async function verifyBackupFile(outputPath, manifest, { root = workspaceRoot } = {}) {
  try {
    const absolutePath = assertInsideWorkspace(root, outputPath);
    if (
      !manifest ||
      manifest.format !== 'postgresql-custom' ||
      manifest.file !== path.basename(absolutePath) ||
      !Number.isSafeInteger(manifest.bytes) ||
      manifest.bytes < 1 ||
      !/^[0-9a-f]{64}$/.test(manifest.sha256)
    ) {
      throw new PostgresToolError(
        'El manifest del respaldo no es válido o no corresponde al archivo.',
      );
    }
    const canonicalRoot = await realpath(root);
    let current = path.resolve(root);
    const segments = path.relative(current, absolutePath).split(path.sep);
    for (let index = 0; index < segments.length; index++) {
      current = path.join(current, segments[index]);
      const metadata = await lstat(current);
      if (
        metadata.isSymbolicLink() ||
        (index < segments.length - 1 ? !metadata.isDirectory() : !metadata.isFile())
      ) {
        throw new PostgresToolError(
          'El respaldo debe ser un archivo regular sin enlaces en su ruta.',
        );
      }
      assertInsideWorkspace(canonicalRoot, await realpath(current));
    }
    const handle = await open(absolutePath, 'r');
    try {
      const before = await handle.stat();
      if (!before.isFile() || before.size !== manifest.bytes)
        throw new PostgresToolError('El tamaño del respaldo no coincide con su manifest.');
      const checksum = createHash('sha256');
      for await (const chunk of handle.createReadStream({ autoClose: false }))
        checksum.update(chunk);
      const after = await handle.stat();
      const sha256 = checksum.digest('hex');
      if (
        after.size !== before.size ||
        after.mtimeMs !== before.mtimeMs ||
        sha256 !== manifest.sha256
      ) {
        throw new PostgresToolError(
          'La integridad SHA-256 del archivo de respaldo no coincide con su manifest.',
        );
      }
      return { outputPath: absolutePath, bytes: after.size, sha256 };
    } finally {
      await handle.close();
    }
  } catch (error) {
    if (error instanceof PostgresToolError) throw error;
    throw new PostgresToolError(
      'No fue posible validar el archivo regular de respaldo dentro del proyecto.',
    );
  }
}

export async function restoreDump({
  container,
  database,
  connectionString,
  outputPath,
  manifest,
  created,
}) {
  validateContainer(container);
  assertOwnedRecoveryDatabase(database, created);
  const { username } = parseDatabaseUrl(connectionString);
  // Recovery exercises the actual host artifact. It never reuses the original
  // pg_dump file that remained in the container before docker cp.
  const verified = await verifyBackupFile(outputPath, manifest);
  const containerPath = `/tmp/copiloto_recovery_${randomUUID().replaceAll('-', '')}.dump`;
  await runCommand('docker', ['cp', verified.outputPath, `${container}:${containerPath}`], {
    stage: 'la copia del respaldo verificado al contenedor',
  });
  const containerChecksum = await runCommand(
    'docker',
    ['exec', container, 'sha256sum', containerPath],
    { stage: 'la comprobación SHA-256 del respaldo en el contenedor' },
  );
  if (containerChecksum.split(/\s+/)[0] !== verified.sha256) {
    throw new PostgresToolError(
      'La copia del respaldo en el contenedor no coincide con el SHA-256 del archivo local.',
    );
  }
  await runCommand(
    'docker',
    [
      'exec',
      container,
      'pg_restore',
      '--exit-on-error',
      '--no-owner',
      '--no-acl',
      '-U',
      username,
      '-d',
      database,
      containerPath,
    ],
    { stage: 'pg_restore' },
  );
  return { backupArtifactChecksumVerified: true };
}

export function isMain(moduleUrl) {
  return (
    !!process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(moduleUrl))
  );
}

export function reportToolFailure(error) {
  console.error(
    error instanceof PostgresToolError
      ? error.message
      : 'La operación no se completó; revisa PostgreSQL, Docker y la configuración local.',
  );
  process.exitCode = 1;
}
