import pg from 'pg';
import { isMain, loadRootEnvironment } from './postgres-tools.mjs';

export async function configureRuntimeRole(environment = process.env) {
  const connectionString = environment.ADMIN_DATABASE_URL;
  const role = environment.COPILOTO_RUNTIME_ROLE ?? 'copiloto_runtime';
  const password = environment.COPILOTO_RUNTIME_PASSWORD;
  if (
    !connectionString ||
    !/^[a-z][a-z0-9_]{2,62}$/.test(role) ||
    role.startsWith('pg_') ||
    !password ||
    password.length < 24 ||
    password.length > 128 ||
    password.includes('REPLACE_WITH')
  ) {
    throw new Error(
      'Define ADMIN_DATABASE_URL, un rol simple y COPILOTO_RUNTIME_PASSWORD de 24–128 caracteres.',
    );
  }
  const pool = new pg.Pool({ connectionString, connectionTimeoutMillis: 5000, max: 1 });
  let client;
  try {
    client = await pool.connect();
    await client.query('BEGIN');
    await client.query('SELECT pg_advisory_xact_lock(2701028)');
    const context = (
      await client.query('SELECT current_database() AS database,current_user AS owner')
    ).rows[0];
    if (context.owner === role)
      throw new Error('El rol de ejecución debe ser distinto del administrador.');
    const membership = await client.query(
      `SELECT 1 FROM pg_auth_members WHERE member=(SELECT oid FROM pg_roles WHERE rolname=$1)`,
      [role],
    );
    if (membership.rowCount)
      throw new Error('El rol de ejecución no puede pertenecer a otros roles.');
    const exists = await client.query('SELECT 1 FROM pg_roles WHERE rolname=$1', [role]);
    const owned = await client.query(
      `SELECT 1 FROM pg_database WHERE datdba=(SELECT oid FROM pg_roles WHERE rolname=$1)
      UNION ALL SELECT 1 FROM pg_namespace WHERE nspowner=(SELECT oid FROM pg_roles WHERE rolname=$1)
      UNION ALL SELECT 1 FROM pg_class WHERE relowner=(SELECT oid FROM pg_roles WHERE rolname=$1)`,
      [role],
    );
    if (owned.rowCount)
      throw new Error('El rol de ejecución no puede ser propietario de bases, esquemas u objetos.');
    const quoted = (
      await client.query(
        'SELECT quote_ident($1) AS role,quote_literal($2) AS password,quote_ident(current_database()) AS database',
        [role, password],
      )
    ).rows[0];
    await client.query(
      `${exists.rowCount ? 'ALTER' : 'CREATE'} ROLE ${quoted.role} LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS NOINHERIT PASSWORD ${quoted.password}`,
    );
    await client.query(`REVOKE CREATE ON SCHEMA public FROM PUBLIC`);
    // A reused role can retain direct ACLs even after removing superuser and
    // membership privileges. Reset its own grants before applying the policy.
    await client.query(`REVOKE ALL PRIVILEGES ON SCHEMA public FROM ${quoted.role}`);
    await client.query(`REVOKE CREATE,TEMPORARY ON DATABASE ${quoted.database} FROM PUBLIC`);
    await client.query(
      `REVOKE CREATE,TEMPORARY ON DATABASE ${quoted.database} FROM ${quoted.role}`,
    );
    await client.query(`GRANT CONNECT ON DATABASE ${quoted.database} TO ${quoted.role}`);
    await client.query(`GRANT USAGE ON SCHEMA public TO ${quoted.role}`);
    await client.query(`REVOKE ALL PRIVILEGES ON ALL TABLES IN SCHEMA public FROM ${quoted.role}`);
    await client.query(
      `REVOKE ALL PRIVILEGES ON ALL SEQUENCES IN SCHEMA public FROM ${quoted.role}`,
    );
    await client.query(
      `GRANT SELECT,INSERT,UPDATE,DELETE ON ALL TABLES IN SCHEMA public TO ${quoted.role}`,
    );
    await client.query(`GRANT USAGE,SELECT ON ALL SEQUENCES IN SCHEMA public TO ${quoted.role}`);
    await client.query(
      `REVOKE INSERT,UPDATE,DELETE ON users,schema_migrations FROM ${quoted.role}`,
    );
    await client.query(
      `ALTER DEFAULT PRIVILEGES IN SCHEMA public REVOKE ALL PRIVILEGES ON TABLES FROM ${quoted.role}`,
    );
    await client.query(
      `ALTER DEFAULT PRIVILEGES IN SCHEMA public REVOKE ALL PRIVILEGES ON SEQUENCES FROM ${quoted.role}`,
    );
    await client.query(
      `ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT SELECT,INSERT,UPDATE,DELETE ON TABLES TO ${quoted.role}`,
    );
    await client.query(
      `ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT USAGE,SELECT ON SEQUENCES TO ${quoted.role}`,
    );
    await client.query('COMMIT');
    return { configured: true, role, database: context.database };
  } catch (error) {
    if (client) await client.query('ROLLBACK');
    throw error;
  } finally {
    client?.release();
    await pool.end();
  }
}

if (isMain(import.meta.url)) {
  loadRootEnvironment();
  try {
    console.log(JSON.stringify(await configureRuntimeRole()));
  } catch {
    console.error(
      'No se pudo configurar el rol de ejecución. Revisa conexión administrativa, migraciones y parámetros.',
    );
    process.exitCode = 1;
  }
}
