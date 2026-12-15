import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import pg from 'pg';
import { configureRuntimeRole } from '../scripts/runtime-role.mjs';
import { createUser, manageUser } from '../scripts/users.js';
import { createAuth } from '../src/auth.js';
import { checkDatabaseReadiness } from '../src/readiness.js';

test(
  'runtime role operates without DDL/user-management rights and last admin remains protected',
  { skip: !process.env['TEST_DATABASE_URL'] },
  async (t) => {
    const administrative = new pg.Pool({
      connectionString: process.env['TEST_DATABASE_URL'],
      connectionTimeoutMillis: 5000,
    });
    const suffix = randomUUID().replaceAll('-', '');
    const database = `copiloto_operations_${suffix}`;
    const role = `copiloto_runtime_${suffix}`;
    const password = randomUUID() + randomUUID();
    const adminUrl = new URL(process.env['TEST_DATABASE_URL']!);
    let created = false,
      configured = false;
    let fixture: pg.Pool | undefined, runtime: pg.Pool | undefined;
    try {
      const privilege = await administrative.query(
        'SELECT rolsuper,rolcreatedb,rolcreaterole FROM pg_roles WHERE rolname=current_user',
      );
      if (
        !privilege.rows[0].rolsuper &&
        !(privilege.rows[0].rolcreatedb && privilege.rows[0].rolcreaterole)
      ) {
        t.skip('This isolated permissions test requires CREATE DATABASE/ROLE on the test cluster.');
        return;
      }
      await administrative.query(`CREATE DATABASE "${database}"`);
      created = true;
      adminUrl.pathname = '/' + database;
      execFileSync(
        process.execPath,
        [fileURLToPath(new URL('../scripts/database.mjs', import.meta.url)), 'migrate'],
        {
          env: { ...process.env, DATABASE_URL: adminUrl.href },
          windowsHide: true,
          stdio: 'pipe',
        },
      );
      fixture = new pg.Pool({ connectionString: adminUrl.href });
      const first = await createUser(fixture, {
        username: `ops-${suffix}`,
        displayName: 'Prueba admin 1',
        role: 'admin',
        password,
      });
      await assert.rejects(manageUser(fixture, 'disable', first.username), /último administrador/);
      const second = await createUser(fixture, {
        username: `ops2-${suffix}`,
        displayName: 'Prueba admin 2',
        role: 'admin',
        password,
      });
      await manageUser(fixture, 'disable', first.username);
      await configureRuntimeRole({
        ADMIN_DATABASE_URL: adminUrl.href,
        COPILOTO_RUNTIME_ROLE: role,
        COPILOTO_RUNTIME_PASSWORD: password,
      });
      configured = true;
      const runtimeUrl = new URL(adminUrl);
      runtimeUrl.username = role;
      runtimeUrl.password = password;
      runtime = new pg.Pool({ connectionString: runtimeUrl.href });
      await checkDatabaseReadiness(runtime);
      const session = await createAuth(runtime).login(second.username, password);
      assert.ok(session);
      await assert.rejects(runtime.query('CREATE TABLE permission_probe(id integer)'), {
        code: '42501',
      });
      await assert.rejects(runtime.query('CREATE TEMP TABLE permission_probe(id integer)'), {
        code: '42501',
      });
      await assert.rejects(
        runtime.query('UPDATE users SET active=false WHERE id=$1', [second.id]),
        { code: '42501' },
      );
      await assert.rejects(
        runtime.query("INSERT INTO schema_migrations(name,checksum) VALUES('999_invalid.sql','0')"),
        { code: '42501' },
      );
      const properties = (
        await runtime.query(
          'SELECT rolsuper,rolcreatedb,rolcreaterole FROM pg_roles WHERE rolname=current_user',
        )
      ).rows[0];
      assert.deepEqual(properties, { rolsuper: false, rolcreatedb: false, rolcreaterole: false });
    } finally {
      await runtime?.end();
      await fixture?.end();
      assert.match(database, /^copiloto_operations_[0-9a-f]{32}$/);
      assert.match(role, /^copiloto_runtime_[0-9a-f]{32}$/);
      if (created) await administrative.query(`DROP DATABASE "${database}"`);
      if (configured) await administrative.query(`DROP ROLE "${role}"`);
      await administrative.end();
    }
  },
);
