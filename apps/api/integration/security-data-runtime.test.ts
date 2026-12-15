import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import pg from 'pg';
import { configureRuntimeRole } from '../scripts/runtime-role.mjs';

test(
  'reconfiguring an existing runtime role removes stale direct and default privileges',
  {
    skip: !process.env.TEST_DATABASE_URL,
  },
  async (t) => {
    const administrative = new pg.Pool({
      connectionString: process.env.TEST_DATABASE_URL,
      connectionTimeoutMillis: 5000,
    });
    const suffix = randomUUID().replaceAll('-', '');
    const database = 'copiloto_security_' + suffix,
      role = 'copiloto_runtime_' + suffix;
    const password = randomUUID() + randomUUID();
    const databaseUrl = new URL(process.env.TEST_DATABASE_URL!);
    databaseUrl.pathname = '/' + database;
    let databaseCreated = false,
      roleCreated = false,
      fixture: pg.Pool | undefined,
      runtime: pg.Pool | undefined;
    try {
      await administrative.query(`CREATE DATABASE "${database}"`);
      databaseCreated = true;
      execFileSync(
        process.execPath,
        [fileURLToPath(new URL('../scripts/database.mjs', import.meta.url)), 'migrate'],
        {
          env: { ...process.env, DATABASE_URL: databaseUrl.href },
          windowsHide: true,
          stdio: 'pipe',
        },
      );
      fixture = new pg.Pool({ connectionString: databaseUrl.href });
      await fixture.query(`CREATE ROLE "${role}" LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE`);
      roleCreated = true;
      await fixture.query('CREATE SEQUENCE security_old_sequence');
      await fixture.query(`GRANT CREATE ON SCHEMA public TO "${role}"`);
      await fixture.query(`GRANT ALL PRIVILEGES ON ALL TABLES IN SCHEMA public TO "${role}"`);
      await fixture.query(`GRANT ALL PRIVILEGES ON ALL SEQUENCES IN SCHEMA public TO "${role}"`);
      await fixture.query(
        `ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT ALL PRIVILEGES ON TABLES TO "${role}"`,
      );
      await fixture.query(
        `ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT ALL PRIVILEGES ON SEQUENCES TO "${role}"`,
      );
      await configureRuntimeRole({
        ADMIN_DATABASE_URL: databaseUrl.href,
        COPILOTO_RUNTIME_ROLE: role,
        COPILOTO_RUNTIME_PASSWORD: password,
      });
      const runtimeUrl = new URL(databaseUrl);
      runtimeUrl.username = role;
      runtimeUrl.password = password;
      runtime = new pg.Pool({ connectionString: runtimeUrl.href });

      await t.test(
        'a former direct CREATE grant cannot bypass the no-DDL runtime policy',
        async () => {
          await assert.rejects(runtime!.query('CREATE TABLE security_creation_probe(id integer)'), {
            code: '42501',
          });
        },
      );
      await t.test(
        'protected tables and sequences do not retain old destructive grants',
        async () => {
          const table = (
            await runtime!.query(
              "SELECT has_table_privilege(current_user,'users','TRUNCATE') AS truncate,has_table_privilege(current_user,'schema_migrations','TRIGGER') AS trigger",
            )
          ).rows[0];
          assert.deepEqual(table, { truncate: false, trigger: false });
          const sequence = (
            await runtime!.query(
              "SELECT has_sequence_privilege(current_user,'security_old_sequence','UPDATE') AS update",
            )
          ).rows[0];
          assert.equal(sequence.update, false);
          await assert.rejects(runtime!.query('UPDATE users SET active=false'), { code: '42501' });
          await assert.rejects(runtime!.query('UPDATE schema_migrations SET checksum=checksum'), {
            code: '42501',
          });
        },
      );
      await t.test('new owner objects receive only the configured runtime defaults', async () => {
        await fixture!.query('CREATE TABLE security_future_probe(id integer)');
        await fixture!.query('CREATE SEQUENCE security_future_sequence');
        const table = (
          await runtime!.query(
            "SELECT has_table_privilege(current_user,'security_future_probe','TRUNCATE') AS truncate,has_table_privilege(current_user,'security_future_probe','INSERT') AS insert",
          )
        ).rows[0];
        assert.deepEqual(table, { truncate: false, insert: true });
        const sequence = (
          await runtime!.query(
            "SELECT has_sequence_privilege(current_user,'security_future_sequence','UPDATE') AS update,has_sequence_privilege(current_user,'security_future_sequence','USAGE') AS usage",
          )
        ).rows[0];
        assert.deepEqual(sequence, { update: false, usage: true });
      });
    } finally {
      await runtime?.end();
      await fixture?.end();
      assert.match(database, /^copiloto_security_[a-f0-9]{32}$/);
      assert.match(role, /^copiloto_runtime_[a-f0-9]{32}$/);
      if (databaseCreated) await administrative.query(`DROP DATABASE "${database}"`);
      if (roleCreated) await administrative.query(`DROP ROLE "${role}"`);
      await administrative.end();
    }
  },
);
