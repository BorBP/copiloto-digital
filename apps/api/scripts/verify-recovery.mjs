import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { spawn } from 'node:child_process';
import { writeFile } from 'node:fs/promises';
import net from 'node:net';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import pg from 'pg';
import { assertOwnedRecoveryDatabase, createDump, databaseUrlFor, isMain,
  loadRootEnvironment, newRecoveryDatabase, parseDatabaseUrl, PostgresToolError,
  prepareOutputDirectory, quoteRecoveryDatabase, reportToolFailure, resolvePostgresContainer,
  restoreDump, runCommand, snapshotDigest, verifyCluster, workspaceRoot } from './postgres-tools.mjs';

const tables = ['users', 'auth_sessions', 'products', 'orders', 'order_items', 'order_status_history',
  'api_operations', 'conversations', 'messages', 'app_settings', 'schema_migrations'];

async function withPool(connectionString, callback) {
  const pool = new pg.Pool({ connectionString, max: 1, connectionTimeoutMillis: 5_000, query_timeout: 10_000 });
  pool.on('error', () => {});
  try { return await callback(pool); } finally { await pool.end(); }
}

async function freePort() {
  const server = net.createServer();
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  const address = server.address();
  const port = typeof address === 'object' && address ? address.port : undefined;
  await new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
  if (!port) throw new PostgresToolError('No se pudo reservar un puerto local para la verificación.');
  return port;
}

async function stopServer(server) {
  if (!server || server.child.exitCode !== null || server.child.signalCode !== null) return;
  await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new PostgresToolError('No fue posible cerrar el servidor de verificación.')), 10_000);
    server.child.once('close', () => { clearTimeout(timer); resolve(); });
    server.child.kill('SIGTERM');
  });
}

async function startServer(connectionString) {
  const port = await freePort();
  const child = spawn(process.execPath, [path.join(workspaceRoot, 'apps/api/dist/server.js')], {
    cwd: workspaceRoot, windowsHide: true, shell: false,
    env: { ...process.env, DATABASE_URL: connectionString, API_HOST: '127.0.0.1', API_PORT: String(port) },
    stdio: ['ignore', 'ignore', 'ignore'],
  });
  let failedToSpawn = false;
  child.once('error', () => { failedToSpawn = true; });
  const server = { child, baseUrl: `http://127.0.0.1:${port}` };
  try {
    for (let attempt = 0; attempt < 150; attempt++) {
      if (failedToSpawn || child.exitCode !== null || child.signalCode !== null) {
        throw new PostgresToolError('La API de verificación no pudo iniciar; compila la API y revisa sus migraciones.');
      }
      try {
        const response = await fetch(`${server.baseUrl}/ready`, { signal: AbortSignal.timeout(1_000) });
        if (response.status === 200 && (await response.json()).database === 'connected') return server;
      } catch { /* Startup can briefly refuse connections. */ }
      await delay(100);
    }
    throw new PostgresToolError('La API de verificación no quedó lista dentro del plazo.');
  } catch (error) {
    await stopServer(server);
    throw error;
  }
}

async function request(server, method, route, { token, body, status = 200 } = {}) {
  const response = await fetch(`${server.baseUrl}${route}`, {
    method, signal: AbortSignal.timeout(10_000),
    headers: { ...(token ? { authorization: `Bearer ${token}` } : {}), ...(body ? { 'content-type': 'application/json' } : {}) },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
  if (response.status !== status) throw new PostgresToolError(`La prueba HTTP falló durante ${method} ${route.split('/').slice(0, 2).join('/')}.`);
  return response.status === 204 ? null : response.json();
}

async function snapshot(connectionString) {
  return withPool(connectionString, async (pool) => {
    const client = await pool.connect();
    try {
      await client.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
      await client.query("SET LOCAL TIME ZONE 'UTC'");
      const result = {};
      for (const table of tables) {
        // Table identifiers come only from the fixed allowlist above.
        const rows = await client.query(`SELECT to_jsonb(t) AS row FROM public."${table}" t`);
        result[table] = snapshotDigest(rows.rows.map((row) => row.row));
      }
      await client.query('COMMIT');
      return result;
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally { client.release(); }
  });
}

function requireEqual(actual, expected, stage) {
  try { assert.deepEqual(actual, expected); }
  catch { throw new PostgresToolError(`La verificación detectó diferencias durante ${stage}.`); }
}

async function verifyPersisted(server, fixture, expected) {
  const actor = await request(server, 'GET', '/auth/me', { token: fixture.token });
  requireEqual(actor.id, fixture.userId, 'la recuperación de sesión');
  const order = await request(server, 'GET', `/orders/${fixture.orderId}`, { token: fixture.token });
  requireEqual(order, expected.order, 'la persistencia del pedido y sus líneas');
  const history = await request(server, 'GET', `/orders/${fixture.orderId}/history`, { token: fixture.token });
  requireEqual(history, expected.history, 'la persistencia del historial');
  const replay = await request(server, 'POST', '/orders', { token: fixture.token, body: fixture.draftBody, status: 200 });
  requireEqual(replay.id, fixture.orderId, 'el reintento sin duplicación');
  const messages = await request(server, 'GET', `/conversations/${fixture.conversationId}/messages`, { token: fixture.token });
  requireEqual(messages, expected.messages, 'la recuperación de mensajes y respuesta útil');
}

export async function verifyRecovery() {
  loadRootEnvironment();
  const testUrl = process.env.TEST_DATABASE_URL;
  if (!testUrl) throw new PostgresToolError('Define TEST_DATABASE_URL explícitamente con permisos para crear dos bases temporales.');
  parseDatabaseUrl(testUrl);
  const container = await resolvePostgresContainer();
  await verifyCluster({ container, connectionString: testUrl });
  const directory = await prepareOutputDirectory('tmp/recovery');
  const reportId = `${new Date().toISOString().replaceAll(/[:.]/g, '-')}_${randomUUID()}`;
  const reportPath = path.join(directory, `recovery_${reportId}.json`);
  const created = new Set();
  const admin = new pg.Pool({ connectionString: testUrl, max: 1, connectionTimeoutMillis: 5_000, query_timeout: 10_000 });
  admin.on('error', () => {});
  const sourceDatabase = newRecoveryDatabase();
  const restoredDatabase = newRecoveryDatabase();
  const sourceUrl = databaseUrlFor(testUrl, sourceDatabase);
  const restoredUrl = databaseUrlFor(testUrl, restoredDatabase);
  let activeServer;
  let failure;
  const report = {
    formatVersion: 1, startedAt: new Date().toISOString(), status: 'running',
    databases: { source: sourceDatabase, restored: restoredDatabase }, checks: {},
    cleanup: { dropped: [], failed: [] },
  };
  try {
    for (const name of [sourceDatabase, restoredDatabase]) {
      // Generated names are checked before CREATE; only successful creations enter
      // the ownership set that authorizes subsequent DROP operations.
      const proposed = new Set([name]);
      await admin.query(`CREATE DATABASE ${quoteRecoveryDatabase(name, proposed)}`);
      created.add(name);
    }
    console.log('Recuperación: dos bases temporales nuevas creadas.');
    await runCommand(process.execPath, [path.join(workspaceRoot, 'apps/api/scripts/database.mjs'), 'migrate'], {
      env: { ...process.env, DATABASE_URL: sourceUrl }, stage: 'las migraciones de la base temporal',
    });
    const { hashPassword } = await import('../dist/auth.js');
    const userId = randomUUID();
    const productId = randomUUID();
    const username = `recovery-${randomUUID()}`;
    const password = randomBytes(32).toString('base64url');
    await withPool(sourceUrl, async (pool) => {
      await pool.query(`INSERT INTO users(id,username,display_name,password_hash,role)
        VALUES($1,$2,'Verificación de recuperación',$3,'atencion')`, [userId, username, await hashPassword(password)]);
      await pool.query(`INSERT INTO products(id,sku,name,price_clp,available)
        VALUES($1,$2,'Producto de recuperación',2500,true)`, [productId, `recovery-${randomUUID()}`]);
    });
    activeServer = await startServer(sourceUrl);
    const login = await request(activeServer, 'POST', '/auth/login', { body: { username, password } });
    const token = login.token;
    if (typeof token !== 'string') throw new PostgresToolError('La prueba no obtuvo una sesión válida.');
    const conversation = await request(activeServer, 'POST', '/conversations', {
      token, status: 201, body: { channel: 'manual', externalCustomerId: `recovery-${randomUUID()}` },
    });
    const inbound = await request(activeServer, 'POST', `/conversations/${conversation.id}/messages`, {
      token, status: 201, body: { externalMessageId: randomUUID(), direction: 'inbound', body: '¿Cuál es el precio del producto?' },
    });
    const outbound = await request(activeServer, 'POST', `/conversations/${conversation.id}/messages`, {
      token, status: 201, body: { externalMessageId: randomUUID(), direction: 'outbound', body: 'El precio del producto de prueba es $2.500.' },
    });
    const useful = await request(activeServer, 'POST', `/conversations/${conversation.id}/messages/${inbound.id}/useful-response`, {
      token, body: { responseMessageId: outbound.id },
    });
    if (!useful.firstUsefulResponseAt || useful.usefulResponse?.messageId !== outbound.id) {
      throw new PostgresToolError('La respuesta útil no quedó vinculada al mensaje correspondiente.');
    }
    const draftBody = { channel: 'manual', conversationId: conversation.id, idempotencyKey: randomUUID(),
      deliveryMode: 'retiro', items: [{ productId, quantity: 2 }], notes: 'Pedido ficticio para verificar recuperación.' };
    const draft = await request(activeServer, 'POST', '/orders', { token, body: draftBody, status: 201 });
    const order = await request(activeServer, 'POST', `/orders/${draft.id}/confirm`, {
      token, body: { idempotencyKey: randomUUID(), expectedVersion: draft.version },
    });
    if (order.status !== 'confirmado' || order.confirmedBy !== userId || Number(order.totalClp) !== 5000 || order.conversationId !== conversation.id) {
      throw new PostgresToolError('La confirmación del pedido de recuperación no conservó los datos esperados.');
    }
    const history = await request(activeServer, 'GET', `/orders/${order.id}/history`, { token });
    const messages = await request(activeServer, 'GET', `/conversations/${conversation.id}/messages`, { token });
    const fixture = { userId, token, orderId: order.id, conversationId: conversation.id, draftBody };
    const expected = { order, history, messages };
    report.fixtureIds = { userId, productId, orderId: order.id, conversationId: conversation.id, inboundMessageId: inbound.id, outboundMessageId: outbound.id };
    report.checks.httpWorkflow = true;
    await stopServer(activeServer);
    activeServer = undefined;
    const beforeRestart = await snapshot(sourceUrl);
    console.log('Recuperación: flujo HTTP real completado; se reinicia el servidor.');
    activeServer = await startServer(sourceUrl);
    await verifyPersisted(activeServer, fixture, expected);
    await stopServer(activeServer);
    activeServer = undefined;
    const afterRestart = await snapshot(sourceUrl);
    requireEqual(afterRestart, beforeRestart, 'el reinicio de la API');
    report.checks.restartPersistsSessionOrderMessagesAndHistory = true;
    report.sourceSnapshot = afterRestart;

    const dump = await createDump({ container, connectionString: sourceUrl, outputDirectory: directory, prefix: 'copiloto_recovery' });
    report.backup = { file: path.basename(dump.outputPath), manifest: path.basename(dump.manifestPath), bytes: dump.manifest.bytes, sha256: dump.manifest.sha256 };
    // The destination was created empty above. No migrations or restore have run
    // against it; still verify it has no public application tables before restore.
    await withPool(restoredUrl, async (pool) => {
      const existing = await pool.query("SELECT count(*)::int AS count FROM pg_tables WHERE schemaname='public'");
      if (existing.rows[0].count !== 0) throw new PostgresToolError('La base destino temporal debe estar vacía para restaurar.');
    });
    const restore = await restoreDump({ container, database: restoredDatabase, connectionString: testUrl,
      outputPath: dump.outputPath, manifest: dump.manifest, created });
    report.checks.backupArtifactChecksumVerified = restore.backupArtifactChecksumVerified;
    const restoredSnapshot = await snapshot(restoredUrl);
    requireEqual(restoredSnapshot, afterRestart, 'la restauración por tablas, cantidades y SHA-256');
    report.restoredSnapshot = restoredSnapshot;
    report.checks.restoreMatchesEveryTable = true;
    console.log('Recuperación: respaldo restaurado en la segunda base; tablas y hashes coinciden.');
    activeServer = await startServer(restoredUrl);
    await verifyPersisted(activeServer, fixture, expected);
    const restoredLogin = await request(activeServer, 'POST', '/auth/login', { body: { username, password } });
    const restoredActor = await request(activeServer, 'GET', '/auth/me', { token: restoredLogin.token });
    requireEqual(restoredActor.id, userId, 'el inicio de sesión después de restaurar');
    report.checks.restoredApiAcceptsSessionLoginOrderAndReplay = true;
    report.status = 'passed';
  } catch (error) {
    failure = error;
    report.status = 'failed';
    report.failure = error instanceof PostgresToolError ? error.message : 'Una verificación de recuperación no se completó.';
  } finally {
    let apiStopped = true;
    try { await stopServer(activeServer); }
    catch { apiStopped = false; report.cleanup.failed.push('api_process'); }
    for (const name of created) {
      if (!apiStopped) { report.cleanup.failed.push(name); continue; }
      try {
        assertOwnedRecoveryDatabase(name, created);
        await admin.query(`DROP DATABASE ${quoteRecoveryDatabase(name, created)}`);
        report.cleanup.dropped.push(name);
      } catch { report.cleanup.failed.push(name); }
    }
    await admin.end();
    if (report.cleanup.failed.length) {
      report.status = 'failed';
      failure ??= new PostgresToolError('No fue posible completar la limpieza de las bases temporales propias.');
    }
    report.completedAt = new Date().toISOString();
    await writeFile(reportPath, `${JSON.stringify(report, null, 2)}\n`, { flag: 'wx', mode: 0o600 });
    console.log(`Reporte seguro: ${path.relative(workspaceRoot, reportPath)}`);
  }
  if (failure) throw failure;
  console.log('Recuperación verificada: reinicio, respaldo, restauración y API aprobados.');
  return report;
}

if (isMain(import.meta.url)) await verifyRecovery().catch(reportToolFailure);
