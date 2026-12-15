import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { execFileSync, spawn } from 'node:child_process';
import { readFile, writeFile } from 'node:fs/promises';
import net from 'node:net';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import pg from 'pg';
import { MarketplaceService } from '../dist/marketplaces/service.js';
import {
  assertOwnedRecoveryDatabase,
  createDump,
  databaseUrlFor,
  isMain,
  loadRootEnvironment,
  newRecoveryDatabase,
  parseDatabaseUrl,
  PostgresToolError,
  prepareOutputDirectory,
  quoteRecoveryDatabase,
  reportToolFailure,
  resolvePostgresContainer,
  restoreDump,
  runCommand,
  snapshotDigest,
  verifyCluster,
  workspaceRoot,
} from './postgres-tools.mjs';

const tables = [
  'users',
  'auth_sessions',
  'products',
  'orders',
  'order_items',
  'order_status_history',
  'api_operations',
  'conversations',
  'messages',
  'app_settings',
  'schema_migrations',
  'channel_events',
  'outbound_messages',
  'llm_runs',
  'channel_receipts',
  'marketplace_events',
  'marketplace_orders',
  'marketplace_product_mappings',
  'marketplace_commands',
  'marketplace_audit',
  'pilot_runs',
  'marketplace_reconciliations',
];

async function withPool(connectionString, callback) {
  const pool = new pg.Pool({
    connectionString,
    max: 1,
    connectionTimeoutMillis: 5_000,
    query_timeout: 10_000,
  });
  pool.on('error', () => {});
  try {
    return await callback(pool);
  } finally {
    await pool.end();
  }
}

async function freePort() {
  const server = net.createServer();
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  const address = server.address();
  const port = typeof address === 'object' && address ? address.port : undefined;
  await new Promise((resolve, reject) =>
    server.close((error) => (error ? reject(error) : resolve())),
  );
  if (!port)
    throw new PostgresToolError('No se pudo reservar un puerto local para la verificación.');
  return port;
}

async function stopServer(server) {
  if (!server || server.child.exitCode !== null || server.child.signalCode !== null) return;
  await new Promise((resolve, reject) => {
    const timer = setTimeout(
      () => reject(new PostgresToolError('No fue posible cerrar el servidor de verificación.')),
      10_000,
    );
    server.child.once('close', () => {
      clearTimeout(timer);
      resolve();
    });
    server.child.kill('SIGTERM');
  });
}

async function startServer(connectionString) {
  const port = await freePort();
  const child = spawn(process.execPath, [path.join(workspaceRoot, 'apps/api/dist/server.js')], {
    cwd: workspaceRoot,
    windowsHide: true,
    shell: false,
    env: {
      ...process.env,
      DATABASE_URL: connectionString,
      API_HOST: '127.0.0.1',
      API_PORT: String(port),
      // Recovery is an offline rules fixture, independent of any local live setup.
      CHANNELS_WORKER_ENABLED: 'false',
      LLM_PROVIDER: 'rules',
      LLM_TIMEOUT_MS: '15000',
      LLM_MAX_OUTPUT_TOKENS: '800',
      LLM_DAILY_CALL_LIMIT: '0',
      LLM_DAILY_TOKEN_LIMIT: '0',
      WHATSAPP_ENABLED: 'false',
      WHATSAPP_SEND_ENABLED: 'false',
      MARKETPLACES_WORKER_ENABLED: 'false',
      UBER_EATS_ENABLED: 'false',
      PEDIDOSYA_ENABLED: 'false',
    },
    stdio: ['ignore', 'ignore', 'ignore'],
  });
  let failedToSpawn = false;
  child.once('error', () => {
    failedToSpawn = true;
  });
  const server = { child, baseUrl: `http://127.0.0.1:${port}` };
  try {
    for (let attempt = 0; attempt < 150; attempt++) {
      if (failedToSpawn || child.exitCode !== null || child.signalCode !== null) {
        throw new PostgresToolError(
          'La API de verificación no pudo iniciar; compila la API y revisa sus migraciones.',
        );
      }
      try {
        const response = await fetch(`${server.baseUrl}/ready`, {
          signal: AbortSignal.timeout(1_000),
        });
        if (response.status === 200 && (await response.json()).database === 'connected')
          return server;
      } catch {
        /* Startup can briefly refuse connections. */
      }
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
    method,
    signal: AbortSignal.timeout(10_000),
    headers: {
      ...(token ? { authorization: `Bearer ${token}` } : {}),
      ...(body ? { 'content-type': 'application/json' } : {}),
    },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
  if (response.status !== status)
    throw new PostgresToolError(
      `La prueba HTTP falló durante ${method} ${route.split('/').slice(0, 2).join('/')}.`,
    );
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
    } finally {
      client.release();
    }
  });
}

function requireEqual(actual, expected, stage) {
  try {
    assert.deepEqual(actual, expected);
  } catch {
    throw new PostgresToolError(`La verificación detectó diferencias durante ${stage}.`);
  }
}

async function verifyPersisted(server, fixture, expected) {
  const actor = await request(server, 'GET', '/auth/me', { token: fixture.token });
  requireEqual(actor.id, fixture.userId, 'la recuperación de sesión');
  const order = await request(server, 'GET', `/orders/${fixture.orderId}`, {
    token: fixture.token,
  });
  requireEqual(order, expected.order, 'la persistencia del pedido y sus líneas');
  const history = await request(server, 'GET', `/orders/${fixture.orderId}/history`, {
    token: fixture.token,
  });
  requireEqual(history, expected.history, 'la persistencia del historial');
  const replay = await request(server, 'POST', '/orders', {
    token: fixture.token,
    body: fixture.draftBody,
    status: 200,
  });
  requireEqual(replay.id, fixture.orderId, 'el reintento sin duplicación');
  const messages = await request(
    server,
    'GET',
    `/conversations/${fixture.conversationId}/messages`,
    { token: fixture.token },
  );
  requireEqual(messages, expected.messages, 'la recuperación de mensajes y respuesta útil');
  const events = await request(server, 'GET', '/channels/events?limit=100&offset=0', {
    token: fixture.token,
  });
  const event = events.find((item) => item.id === fixture.channelEventId);
  requireEqual(event, expected.channelEvent, 'la persistencia del evento de canal');
  const suggestions = await request(
    server,
    'GET',
    `/conversations/${fixture.channelConversationId}/outbound`,
    { token: fixture.token },
  );
  requireEqual(
    suggestions,
    expected.channelOutbound,
    'la persistencia de la sugerencia manual de canal',
  );
}

export async function verifyRecovery() {
  loadRootEnvironment();
  const testUrl = process.env.TEST_DATABASE_URL;
  if (!testUrl)
    throw new PostgresToolError(
      'Define TEST_DATABASE_URL explícitamente con permisos para crear dos bases temporales.',
    );
  parseDatabaseUrl(testUrl);
  const container = await resolvePostgresContainer();
  await verifyCluster({ container, connectionString: testUrl });
  const directory = await prepareOutputDirectory('tmp/recovery');
  const reportId = `${new Date().toISOString().replaceAll(/[:.]/g, '-')}_${randomUUID()}`;
  const reportPath = path.join(directory, `recovery_${reportId}.json`);
  const created = new Set();
  const admin = new pg.Pool({
    connectionString: testUrl,
    max: 1,
    connectionTimeoutMillis: 5_000,
    query_timeout: 10_000,
  });
  admin.on('error', () => {});
  const sourceDatabase = newRecoveryDatabase();
  const restoredDatabase = newRecoveryDatabase();
  const sourceUrl = databaseUrlFor(testUrl, sourceDatabase);
  const restoredUrl = databaseUrlFor(testUrl, restoredDatabase);
  let activeServer;
  let failure;
  const report = {
    formatVersion: 1,
    startedAt: new Date().toISOString(),
    status: 'running',
    sourceCommit: execFileSync('git', ['rev-parse', 'HEAD'], {
      cwd: workspaceRoot,
      encoding: 'utf8',
      windowsHide: true,
    }).trim(),
    sourceWorkingTreeDirty: !!execFileSync('git', ['status', '--porcelain'], {
      cwd: workspaceRoot,
      encoding: 'utf8',
      windowsHide: true,
    }).trim(),
    databases: { source: sourceDatabase, restored: restoredDatabase },
    checks: {},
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
    await runCommand(
      process.execPath,
      [path.join(workspaceRoot, 'apps/api/scripts/database.mjs'), 'migrate'],
      {
        env: { ...process.env, DATABASE_URL: sourceUrl },
        stage: 'las migraciones de la base temporal',
      },
    );
    const { hashPassword } = await import('../dist/auth.js');
    const userId = randomUUID();
    const productId = randomUUID();
    const username = `recovery-${randomUUID()}`;
    const password = randomBytes(32).toString('base64url');
    await withPool(sourceUrl, async (pool) => {
      await pool.query(
        `INSERT INTO users(id,username,display_name,password_hash,role)
        VALUES($1,$2,'Verificación de recuperación',$3,'admin')`,
        [userId, username, await hashPassword(password)],
      );
      await pool.query(
        `INSERT INTO products(id,sku,name,price_clp,available)
        VALUES($1,$2,'Producto de recuperación',2500,true)`,
        [productId, `recovery-${randomUUID()}`],
      );
    });
    activeServer = await startServer(sourceUrl);
    const login = await request(activeServer, 'POST', '/auth/login', {
      body: { username, password },
    });
    const token = login.token;
    if (typeof token !== 'string')
      throw new PostgresToolError('La prueba no obtuvo una sesión válida.');
    const conversation = await request(activeServer, 'POST', '/conversations', {
      token,
      status: 201,
      body: { channel: 'manual', externalCustomerId: `recovery-${randomUUID()}` },
    });
    const inbound = await request(
      activeServer,
      'POST',
      `/conversations/${conversation.id}/messages`,
      {
        token,
        status: 201,
        body: {
          externalMessageId: randomUUID(),
          direction: 'inbound',
          body: '¿Cuál es el precio del producto?',
        },
      },
    );
    const outbound = await request(
      activeServer,
      'POST',
      `/conversations/${conversation.id}/messages`,
      {
        token,
        status: 201,
        body: {
          externalMessageId: randomUUID(),
          direction: 'outbound',
          body: 'El precio del producto de prueba es $2.500.',
        },
      },
    );
    const useful = await request(
      activeServer,
      'POST',
      `/conversations/${conversation.id}/messages/${inbound.id}/useful-response`,
      {
        token,
        body: { responseMessageId: outbound.id },
      },
    );
    if (!useful.firstUsefulResponseAt || useful.usefulResponse?.messageId !== outbound.id) {
      throw new PostgresToolError(
        'La respuesta útil no quedó vinculada al mensaje correspondiente.',
      );
    }
    const draftBody = {
      channel: 'manual',
      conversationId: conversation.id,
      idempotencyKey: randomUUID(),
      deliveryMode: 'retiro',
      items: [{ productId, quantity: 2 }],
      notes: 'Pedido ficticio para verificar recuperación.',
    };
    const draft = await request(activeServer, 'POST', '/orders', {
      token,
      body: draftBody,
      status: 201,
    });
    const order = await request(activeServer, 'POST', `/orders/${draft.id}/confirm`, {
      token,
      body: { idempotencyKey: randomUUID(), expectedVersion: draft.version },
    });
    if (
      order.status !== 'confirmado' ||
      order.confirmedBy !== userId ||
      Number(order.totalClp) !== 5000 ||
      order.conversationId !== conversation.id
    ) {
      throw new PostgresToolError(
        'La confirmación del pedido de recuperación no conservó los datos esperados.',
      );
    }
    const history = await request(activeServer, 'GET', `/orders/${order.id}/history`, { token });
    const messages = await request(
      activeServer,
      'GET',
      `/conversations/${conversation.id}/messages`,
      { token },
    );
    const runId = randomUUID();
    const ingested = await request(activeServer, 'POST', '/channels/simulate', {
      token,
      status: 202,
      body: {
        channel: 'whatsapp',
        mode: 'manual',
        externalEventId: `recovery-${runId}`,
        externalCustomerId: `recovery-customer-${runId}`,
        occurredAt: new Date().toISOString(),
        text: '¿Qué productos hay disponibles?',
      },
    });
    if (ingested.replayed !== false || !ingested.event?.id || !ingested.event?.conversationId) {
      throw new PostgresToolError(
        'La entrada de canal de recuperación no quedó registrada como evento nuevo.',
      );
    }
    const channelEvent = await request(
      activeServer,
      'POST',
      `/channels/events/${ingested.event.id}/process`,
      {
        token,
        body: {},
      },
    );
    if (
      channelEvent.id !== ingested.event.id ||
      channelEvent.status !== 'completed' ||
      channelEvent.orderId !== null
    ) {
      throw new PostgresToolError(
        'La consulta de catálogo de recuperación no se completó sin crear un pedido.',
      );
    }
    const channelOutbound = await request(
      activeServer,
      'GET',
      `/conversations/${ingested.event.conversationId}/outbound`,
      { token },
    );
    if (
      !Array.isArray(channelOutbound) ||
      channelOutbound.length !== 1 ||
      channelOutbound[0].eventId !== channelEvent.id ||
      channelOutbound[0].status !== 'suggested' ||
      channelOutbound[0].mode !== 'manual' ||
      typeof channelOutbound[0].body !== 'string' ||
      !channelOutbound[0].body.trim()
    ) {
      throw new PostgresToolError(
        'La sugerencia manual del canal no conservó su estado e identidad.',
      );
    }
    const channelRunId = await withPool(sourceUrl, async (pool) => {
      const usage = await pool.query(
        'SELECT id,provider,status,reserved_tokens FROM llm_runs WHERE event_id=$1',
        [channelEvent.id],
      );
      if (
        usage.rowCount !== 1 ||
        usage.rows[0].provider !== 'rules' ||
        usage.rows[0].status !== 'completed' ||
        usage.rows[0].reserved_tokens !== 0
      ) {
        throw new PostgresToolError(
          'El registro de ejecución offline del canal no quedó persistido.',
        );
      }
      return usage.rows[0].id;
    });
    const fixture = {
      userId,
      token,
      orderId: order.id,
      conversationId: conversation.id,
      draftBody,
      channelEventId: channelEvent.id,
      channelConversationId: ingested.event.conversationId,
    };
    // An unmatched callback is durable too: it may arrive before its provider
    // message ID can be associated with an outgoing message.
    await withPool(sourceUrl, (pool) =>
      pool.query(
        `INSERT INTO channel_receipts(channel,provider_message_id,status)
      VALUES('whatsapp',$1,'read')`,
        ['recovery-fixture-' + reportId],
      ),
    );
    // Non-empty fixtures in every marketplace table. No external HTTP:
    // a synthetic uncertain result is reconciled by staff and replayed after restore.
    const marketplaceReconciliation = {
      expectedAttempt: 0,
      acceptanceStatus: 'accepted',
      actionApplied: true,
      evidence: 'Verificación sintética de restauración; no aceptación real.',
    };
    const marketplaceFixture = await withPool(sourceUrl, async (pool) => {
      const service = new MarketplaceService(pool, {
        workerEnabled: false,
        transport: {
          fetchOrder: async () => {
            throw new Error('Offline fixture');
          },
          command: async () => {
            throw new Error('Offline fixture');
          },
        },
      });
      const storeId = 'recovery-' + runId;
      const actor = { id: userId, username, displayName: 'Recovery synthetic user', role: 'admin' };
      await service.map(actor, {
        channel: 'uber_eats',
        environment: 'sandbox',
        storeId,
        externalProductId: 'fixture-product',
        kind: 'product',
        productId,
        asNote: false,
      });
      const order = {
        channel: 'uber_eats',
        storeId,
        externalOrderId: 'fixture-order',
        externalStatus: 'CREATED',
        acceptanceStatus: 'pending',
        occurredAt: new Date().toISOString(),
        currency: 'CLP',
        moneyScale: 1,
        deliveryMode: 'retiro',
        totalAmount: 3000,
        notes: 'Recuperación sintética',
        charges: [],
        items: [
          {
            externalProductId: 'fixture-product',
            name: 'Producto sintético',
            quantity: 1,
            unitAmount: 3000,
            lineAmount: 3000,
            notes: '',
            modifiers: [],
          },
        ],
      };
      const saved = await service.ingest({
        channel: 'uber_eats',
        environment: 'sandbox',
        storeId,
        externalOrderId: order.externalOrderId,
        externalEventId: runId,
        kind: 'order',
        occurredAt: order.occurredAt,
        order,
      });
      await service.process(saved.event.id);
      const row = (
        await pool.query('SELECT * FROM marketplace_orders WHERE store_id=$1', [storeId])
      ).rows[0];
      if (!row?.order_id)
        throw new PostgresToolError('El pedido sintético externo no fue importado.');
      const command = await service.queueCommand(row.id, actor, {
        action: 'accept',
        idempotencyKey: randomUUID(),
        reason: '',
      });
      if (command.status !== 'pending')
        throw new PostgresToolError('La orden comercial sintética no quedó pendiente.');
      await pool.query("UPDATE marketplace_commands SET status='uncertain' WHERE id=$1", [
        command.id,
      ]);
      await pool.query("UPDATE marketplace_orders SET acceptance_status='uncertain' WHERE id=$1", [
        row.id,
      ]);
      const reconciled = await service.reconcile(command.id, actor, marketplaceReconciliation);
      if (reconciled.status !== 'sent')
        throw new PostgresToolError('La conciliación sintética no conservó su respuesta.');
      return { marketplaceOrderId: row.id, marketplaceCommandId: command.id };
    });
    const pilot = await request(activeServer, 'POST', '/pilot-runs', {
      token,
      status: 201,
      body: {
        idempotencyKey: randomUUID(),
        name: 'Recuperación de muestra sintética',
        context: 'synthetic',
        from: new Date(Date.now() - 3600000).toISOString(),
        to: new Date(Date.now() + 1000).toISOString(),
        observed: {
          cases: 2,
          minutes: 1,
          queries: 1,
          autoResolvedQueries: 0,
          orders: 2,
          autoEnteredOrders: 1,
          casesWithErrors: 0,
        },
        baseline: null,
        comparable: false,
        easeScores: [],
        cost: null,
        notes: 'Fixture sintética; no resultados de restaurante.',
      },
    });
    const pilotInputPath = path.join(directory, `pilot-input-${pilot.id}.json`);
    const pilotJsonPath = path.join(directory, `pilot-${pilot.id}.json`);
    const pilotCsvPath = path.join(directory, `pilot-${pilot.id}.csv`);
    await writeFile(pilotInputPath, JSON.stringify(pilot.observation), { flag: 'wx', mode: 0o600 });
    const pilotCliEnvironment = {
      ...process.env,
      COPILOTO_API_URL: activeServer.baseUrl,
      COPILOTO_USERNAME: username,
      COPILOTO_PASSWORD: password,
    };
    const pilotCliArgs = ['apps/api/scripts/pilot-report.mjs'];
    const cliReplay = await runCommand(
      process.execPath,
      [...pilotCliArgs, 'record', '--file', pilotInputPath],
      { env: pilotCliEnvironment, stage: 'el registro idempotente del piloto por CLI' },
    );
    requireEqual(JSON.parse(cliReplay).id, pilot.id, 'el reintento del piloto por CLI');
    await runCommand(
      process.execPath,
      [...pilotCliArgs, 'export', '--id', pilot.id, '--output', pilotJsonPath],
      { env: pilotCliEnvironment, stage: 'la exportación JSON del piloto' },
    );
    await runCommand(
      process.execPath,
      [...pilotCliArgs, 'export', '--id', pilot.id, '--format', 'csv', '--output', pilotCsvPath],
      { env: pilotCliEnvironment, stage: 'la exportación CSV del piloto' },
    );
    requireEqual(
      JSON.parse(await readFile(pilotJsonPath, 'utf8')),
      pilot,
      'el snapshot exportado por CLI',
    );
    const csv = await readFile(pilotCsvPath, 'utf8');
    if (
      !csv.includes('Sin medir') ||
      !csv.includes('consultas_sin_respuesta_util_medida') ||
      csv.includes(password) ||
      csv.includes(token)
    )
      throw new PostgresToolError(
        'La exportación del piloto no conserva cobertura o contiene credenciales.',
      );
    report.checks.pilotCliReplaysAndExportsCoverageWithoutCredentials = true;
    const expected = { order, history, messages, channelEvent, channelOutbound };
    report.fixtureIds = {
      userId,
      productId,
      orderId: order.id,
      conversationId: conversation.id,
      inboundMessageId: inbound.id,
      outboundMessageId: outbound.id,
      channelEventId: channelEvent.id,
      channelConversationId: ingested.event.conversationId,
      channelOutboundId: channelOutbound[0].id,
      channelRunId,
      ...marketplaceFixture,
      pilotRunId: pilot.id,
    };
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

    const dump = await createDump({
      container,
      connectionString: sourceUrl,
      outputDirectory: directory,
      prefix: 'copiloto_recovery',
    });
    report.backup = {
      file: path.basename(dump.outputPath),
      manifest: path.basename(dump.manifestPath),
      bytes: dump.manifest.bytes,
      sha256: dump.manifest.sha256,
    };
    // The destination was created empty above. No migrations or restore have run
    // against it; still verify it has no public application tables before restore.
    await withPool(restoredUrl, async (pool) => {
      const existing = await pool.query(
        "SELECT count(*)::int AS count FROM pg_tables WHERE schemaname='public'",
      );
      if (existing.rows[0].count !== 0)
        throw new PostgresToolError('La base destino temporal debe estar vacía para restaurar.');
    });
    const restore = await restoreDump({
      container,
      database: restoredDatabase,
      connectionString: testUrl,
      outputPath: dump.outputPath,
      manifest: dump.manifest,
      created,
    });
    report.checks.backupArtifactChecksumVerified = restore.backupArtifactChecksumVerified;
    const restoredSnapshot = await snapshot(restoredUrl);
    requireEqual(
      restoredSnapshot,
      afterRestart,
      'la restauración por tablas, cantidades y SHA-256',
    );
    report.restoredSnapshot = restoredSnapshot;
    report.checks.restoreMatchesEveryTable = true;
    console.log('Recuperación: respaldo restaurado en la segunda base; tablas y hashes coinciden.');
    activeServer = await startServer(restoredUrl);
    await verifyPersisted(activeServer, fixture, expected);
    const restoredLogin = await request(activeServer, 'POST', '/auth/login', {
      body: { username, password },
    });
    const restoredActor = await request(activeServer, 'GET', '/auth/me', {
      token: restoredLogin.token,
    });
    requireEqual(restoredActor.id, userId, 'el inicio de sesión después de restaurar');
    report.checks.restoredApiAcceptsSessionLoginOrderAndReplay = true;
    report.checks.channelInboxOutboxAndUsagePersist = true;
    const restoredMarketplace = await request(activeServer, 'GET', '/marketplaces/orders', {
      token,
    });
    if (
      !restoredMarketplace.some(
        (row) => row.id === marketplaceFixture.marketplaceOrderId && row.totalAmount === 3000,
      )
    )
      throw new PostgresToolError('El snapshot externo restaurado no coincide.');
    const restoredCommands = await request(
      activeServer,
      'GET',
      `/marketplaces/orders/${marketplaceFixture.marketplaceOrderId}/commands`,
      { token },
    );
    const restoredCommand = restoredCommands.find(
      (row) => row.id === marketplaceFixture.marketplaceCommandId,
    );
    if (restoredCommand?.status !== 'sent')
      throw new PostgresToolError(
        'La operación comercial restaurada no conserva su conciliación sintética.',
      );
    report.checks.marketplaceInboxSnapshotsMappingsCommandsAndAuditPersist = true;
    const replayedReconciliation = await request(
      activeServer,
      'POST',
      `/marketplaces/commands/${marketplaceFixture.marketplaceCommandId}/reconcile`,
      { token, body: marketplaceReconciliation },
    );
    requireEqual(replayedReconciliation, restoredCommand, 'el acuse de conciliación restaurado');
    await withPool(restoredUrl, async (pool) => {
      const audit = (
        await pool.query(
          "SELECT count(*)::int AS count FROM marketplace_audit WHERE marketplace_order_id=$1 AND action='staff_reconciled'",
          [marketplaceFixture.marketplaceOrderId],
        )
      ).rows[0];
      const saved = (
        await pool.query(
          'SELECT count(*)::int AS count FROM marketplace_reconciliations WHERE command_id=$1',
          [marketplaceFixture.marketplaceCommandId],
        )
      ).rows[0];
      if (audit.count !== 1 || saved.count !== 1)
        throw new PostgresToolError('El reintento de conciliación duplicó su evidencia.');
    });
    report.checks.marketplaceReconciliationReplayWithoutDuplicateAudit = true;
    const restoredPilot = await request(activeServer, 'GET', `/pilot-runs/${pilot.id}`, { token });
    requireEqual(
      restoredPilot,
      pilot,
      'la observación y snapshot de métricas del piloto sintético',
    );
    report.checks.pilotObservationAndMetricSnapshotPersist = true;
    report.status = 'passed';
  } catch (error) {
    failure = error;
    report.status = 'failed';
    report.failure =
      error instanceof PostgresToolError
        ? error.message
        : 'Una verificación de recuperación no se completó.';
  } finally {
    let apiStopped = true;
    try {
      await stopServer(activeServer);
    } catch {
      apiStopped = false;
      report.cleanup.failed.push('api_process');
    }
    for (const name of created) {
      if (!apiStopped) {
        report.cleanup.failed.push(name);
        continue;
      }
      try {
        assertOwnedRecoveryDatabase(name, created);
        await admin.query(`DROP DATABASE ${quoteRecoveryDatabase(name, created)}`);
        report.cleanup.dropped.push(name);
      } catch {
        report.cleanup.failed.push(name);
      }
    }
    await admin.end();
    if (report.cleanup.failed.length) {
      report.status = 'failed';
      failure ??= new PostgresToolError(
        'No fue posible completar la limpieza de las bases temporales propias.',
      );
    }
    report.completedAt = new Date().toISOString();
    await writeFile(reportPath, `${JSON.stringify(report, null, 2)}\n`, {
      flag: 'wx',
      mode: 0o600,
    });
    console.log(`Reporte seguro: ${path.relative(workspaceRoot, reportPath)}`);
  }
  if (failure) throw failure;
  console.log('Recuperación verificada: reinicio, respaldo, restauración y API aprobados.');
  return report;
}

if (isMain(import.meta.url)) await verifyRecovery().catch(reportToolFailure);
