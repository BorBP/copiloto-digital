import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import pg from 'pg';
import { createAuth } from '../src/auth.js';
import { createUser, manageUser } from '../scripts/users.js';

test(
  'account support revokes sessions and preserves disabled state on password reset',
  { skip: !process.env['TEST_DATABASE_URL'] },
  async () => {
    const pool = new pg.Pool({
      connectionString: process.env['TEST_DATABASE_URL'],
      connectionTimeoutMillis: 5000,
    });
    const username = `support-${randomUUID()}`;
    const password = randomUUID() + randomUUID();
    const nextPassword = randomUUID() + randomUUID();
    let userId: string | undefined;
    try {
      const user = await createUser(pool, {
        username,
        displayName: 'Prueba soporte',
        role: 'atencion',
        password,
      });
      userId = user.id;
      const auth = createAuth(pool);
      const first = await auth.login(username, password);
      assert.ok(first);
      await manageUser(pool, 'reset-password', username, nextPassword);
      assert.equal(await auth.authenticate(first.token), null);
      assert.equal(await auth.login(username, password), null);
      const second = await auth.login(username, nextPassword);
      assert.ok(second);
      await manageUser(pool, 'disable', username);
      assert.equal(await auth.authenticate(second.token), null);
      assert.equal(await auth.login(username, nextPassword), null);
      await manageUser(pool, 'reset-password', username, password);
      assert.equal(
        await auth.login(username, password),
        null,
        'Reset must not reactivate a disabled account',
      );
      await manageUser(pool, 'enable', username);
      const third = await auth.login(username, password);
      assert.ok(third);
      await manageUser(pool, 'revoke-sessions', username);
      assert.equal(await auth.authenticate(third.token), null);
      await assert.rejects(manageUser(pool, 'enable', 'copiloto-assistant'), /COPILOTO_USERNAME/);
    } finally {
      if (userId) {
        await pool.query('DELETE FROM auth_sessions WHERE user_id=$1', [userId]);
        await pool.query('DELETE FROM users WHERE id=$1', [userId]);
      }
      await pool.end();
    }
  },
);
