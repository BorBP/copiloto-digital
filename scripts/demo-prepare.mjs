import { randomBytes } from 'node:crypto';
import { access, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import {
  root,
  demoFile,
  demoDatabase,
  demoMarker,
  fixedEnvironment,
  Pool,
  parse,
  DemoError,
  readRootConfiguration,
  localDatabaseUrl,
  validateDemoConfiguration,
  childEnvironment,
  assertDemoMarker,
  reportFailure,
} from './demo-lib.mjs';

async function prepare() {
  const normal = await readRootConfiguration();
  const source = localDatabaseUrl(
    process.env.ADMIN_DATABASE_URL ??
      normal.ADMIN_DATABASE_URL ??
      process.env.DATABASE_URL ??
      normal.DATABASE_URL,
  );
  const databaseUrl = new URL(source);
  databaseUrl.pathname = '/' + demoDatabase;
  await access(path.join(root, 'apps/api/dist/auth.js')).catch(() => {
    throw new DemoError(
      'Falta el build de API. Ejecuta pnpm.cmd build antes de preparar la demostración.',
    );
  });
  let config;
  try {
    config = validateDemoConfiguration(parse(await readFile(demoFile, 'utf8')));
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
    config = {
      DEMO_PROFILE: 'copiloto_simulador_v1',
      DATABASE_URL: databaseUrl.href,
      ...fixedEnvironment,
    };
    for (const [prefix, username] of [
      ['ATTENTION', 'demo_atencion'],
      ['KITCHEN', 'demo_cocina'],
      ['ADMIN', 'demo_admin'],
    ]) {
      config[`DEMO_${prefix}_USERNAME`] = username;
      config[`DEMO_${prefix}_PASSWORD`] = randomBytes(24).toString('hex');
    }
    const contents =
      '# Perfil local exclusivo del simulador. Privado: no subir ni compartir por chat.\n' +
      Object.entries(config)
        .map(([key, value]) => `${key}=${value}`)
        .join('\n') +
      '\n';
    try {
      await writeFile(demoFile, contents, { flag: 'wx', mode: 0o600 });
    } catch (error) {
      if (error.code !== 'EEXIST') throw error;
      config = validateDemoConfiguration(parse(await readFile(demoFile, 'utf8')));
    }
  }
  const configured = localDatabaseUrl(config.DATABASE_URL, true);
  if (
    configured.hostname !== source.hostname ||
    configured.port !== source.port ||
    configured.username !== source.username
  )
    throw new DemoError(
      'El perfil guardado identifica otro clúster/usuario. Se conservó sin cambiar credenciales ni bases.',
    );

  const maintenance = new URL(source);
  maintenance.pathname = '/postgres';
  const admin = new Pool({
    connectionString: maintenance.href,
    max: 1,
    connectionTimeoutMillis: 5000,
    query_timeout: 10000,
  });
  let created = false;
  try {
    await admin.query('SELECT pg_advisory_lock(2701033)');
    const existing = await admin.query(
      "SELECT shobj_description(oid,'pg_database') AS marker FROM pg_database WHERE datname=$1",
      [demoDatabase],
    );
    if (existing.rowCount && existing.rows[0].marker !== demoMarker)
      throw new DemoError(
        'Ya existe una base con ese nombre sin marca de demostración. No se tocará.',
      );
    if (!existing.rowCount) {
      await admin.query('CREATE DATABASE "copiloto_simulador_demo"');
      await admin.query(
        "COMMENT ON DATABASE copiloto_simulador_demo IS 'Copiloto Digital: isolated simulator demonstration v1'",
      );
      created = true;
    }
  } finally {
    try {
      await admin.query('SELECT pg_advisory_unlock(2701033)');
    } finally {
      await admin.end();
    }
  }

  const environment = childEnvironment(config);
  for (const operation of ['migrate', 'seed']) {
    const result = spawnSync(
      process.execPath,
      [path.join(root, 'apps/api/scripts/database.mjs'), operation],
      {
        cwd: root,
        env: environment,
        encoding: 'utf8',
        windowsHide: true,
        shell: false,
        timeout: 60000,
      },
    );
    if (result.error || result.status !== 0)
      throw new DemoError(
        `Falló ${operation} de la base exclusiva de demostración; no se muestran conexiones ni claves.`,
      );
  }
  const { hashPassword, verifyPassword } = await import('../apps/api/dist/auth.js');
  const pool = new Pool({
    connectionString: config.DATABASE_URL,
    max: 1,
    connectionTimeoutMillis: 5000,
    query_timeout: 10000,
  });
  let usersCreated = 0;
  try {
    await assertDemoMarker(pool);
    for (const [prefix, role, displayName] of [
      ['ATTENTION', 'atencion', 'Atención · Demo'],
      ['KITCHEN', 'cocina', 'Cocina · Demo'],
      ['ADMIN', 'admin', 'Administración · Demo'],
    ]) {
      const username = config[`DEMO_${prefix}_USERNAME`];
      const password = config[`DEMO_${prefix}_PASSWORD`];
      const prior = await pool.query(
        'SELECT password_hash,role,active FROM users WHERE username=$1',
        [username],
      );
      if (prior.rowCount) {
        const user = prior.rows[0];
        if (
          !user.active ||
          user.role !== role ||
          !(await verifyPassword(password, user.password_hash))
        )
          throw new DemoError(
            'Una cuenta demo existente no coincide con el perfil privado. No se cambió su contraseña ni actividad.',
          );
      } else {
        await pool.query(
          'INSERT INTO users(username,display_name,role,password_hash) VALUES($1,$2,$3,$4)',
          [username, displayName, role, await hashPassword(password)],
        );
        usersCreated++;
      }
    }
  } finally {
    await pool.end();
  }
  console.log(
    JSON.stringify({
      status: 'prepared',
      database: demoDatabase,
      created,
      usersCreated,
      apiUrl: fixedEnvironment.COPILOTO_API_URL,
      credentialsFile: '.env.demo',
      secretsPrinted: false,
      realProvidersEnabled: false,
      normalEnvironmentModified: false,
    }),
  );
}
await prepare().catch(reportFailure);
