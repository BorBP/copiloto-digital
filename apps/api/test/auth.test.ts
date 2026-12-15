import assert from 'node:assert/strict';
import test from 'node:test';
import type { Pool } from 'pg';
import {
  createAuth,
  hashPassword,
  hashSessionToken,
  validatePassword,
  verifyPassword,
} from '../src/auth.js';
import { userInputFromEnvironment, validateCreateUser } from '../scripts/users.js';

test('password hashing uses a unique salt, verifies correctly and does not preserve the password', async () => {
  const password = 'Una-clave-de-prueba-2026';
  const first = await hashPassword(password);
  const second = await hashPassword(password);
  assert.notEqual(first, second);
  assert.equal(first.includes(password), false);
  assert.match(first, /^\$scrypt\$v1\$32768\$8\$1\$/);
  assert.equal(await verifyPassword(password, first), true);
  assert.equal(await verifyPassword('Otra-clave-de-prueba-2026', first), false);
  assert.equal(await verifyPassword(password, '$scrypt$v1$999999999$8$1$invalid'), false);
});

test('password creation rejects missing strength boundaries without disclosing content', async () => {
  assert.throws(() => validatePassword('short'), /entre 12 y 128/);
  await assert.rejects(hashPassword('a'.repeat(129)), /entre 12 y 128/);
  assert.equal(await verifyPassword('', 'invalid'), false);
});

test('invalid session tokens never reach PostgreSQL', async () => {
  let calls = 0;
  const pool = {
    query: async () => {
      calls++;
      return { rows: [] };
    },
  } as unknown as Pool;
  const auth = createAuth(pool);
  assert.equal(await auth.authenticate('invalid'), null);
  assert.equal(await auth.authenticate('a'.repeat(10000)), null);
  await auth.logout('');
  assert.equal(calls, 0);
});

test('login normalizes identity, returns only public user fields and stores only a hashed eight-hour token', async () => {
  const password = 'Una-clave-de-prueba-2026';
  const passwordHash = await hashPassword(password);
  const writes: unknown[][] = [];
  const row = {
    id: '10000000-0000-4000-8000-000000000001',
    username: 'boris',
    display_name: 'Boris',
    role: 'admin',
    active: true,
    password_hash: passwordHash,
  };
  const query = async (sql: string, params: unknown[]) => {
    if (sql.trim().startsWith('SELECT') && sql.includes('FROM users')) {
      assert.deepEqual(params, ['boris']);
      return { rows: [row] };
    }
    if (sql.includes('WITH checked_user')) {
      writes.push(params);
      assert.equal(params[3], passwordHash);
      return { rows: [row] };
    }
    return { rows: [] };
  };
  const pool = { query, connect: async () => ({ query, release() {} }) } as unknown as Pool;
  const before = Date.now();
  const result = await createAuth(pool).login(' BORIS ', password);
  assert.ok(result);
  assert.match(result.token, /^[A-Za-z0-9_-]{43}$/);
  assert.deepEqual(result.user, {
    id: row.id,
    username: 'boris',
    displayName: 'Boris',
    role: 'admin',
  });
  assert.equal(JSON.stringify(result).includes(passwordHash), false);
  assert.equal(JSON.stringify(result).includes(password), false);
  assert.equal(writes[0]?.[0], hashSessionToken(result.token));
  assert.notEqual(writes[0]?.[0], result.token);
  assert.ok(Date.parse(result.expiresAt) >= before + 8 * 60 * 60 * 1000);
  assert.ok(Date.parse(result.expiresAt) <= Date.now() + 8 * 60 * 60 * 1000);
});

test('unknown and inactive accounts cannot open sessions', async () => {
  const password = 'Una-clave-de-prueba-2026';
  const passwordHash = await hashPassword(password);
  let writes = 0;
  for (const rows of [
    [],
    [
      {
        id: 'test',
        username: 'inactive',
        display_name: 'Inactive',
        role: 'cocina',
        active: false,
        password_hash: passwordHash,
      },
    ],
  ]) {
    const pool = {
      query: async (sql: string) => {
        if (sql.includes('INSERT')) writes++;
        return { rows };
      },
    } as unknown as Pool;
    assert.equal(await createAuth(pool).login('inactive', password), null);
  }
  assert.equal(writes, 0);
});

test('logout hashes the token before deleting the stored session', async () => {
  const token = 'a'.repeat(43);
  let params: unknown[] = [];
  const pool = {
    query: async (_sql: string, values: unknown[]) => {
      params = values;
      return { rows: [] };
    },
  } as unknown as Pool;
  await createAuth(pool).logout(token);
  assert.deepEqual(params, [hashSessionToken(token)]);
});

test('user creation validates env inputs and supplies no default password', () => {
  assert.throws(() => userInputFromEnvironment({}), /Falta la variable COPILOTO_USERNAME/);
  assert.throws(
    () =>
      userInputFromEnvironment({
        COPILOTO_USERNAME: 'boris',
        COPILOTO_DISPLAY_NAME: 'Boris',
        COPILOTO_ROLE: 'admin',
      }),
    /COPILOTO_PASSWORD/,
  );
  assert.throws(
    () =>
      validateCreateUser({
        username: 'user name',
        displayName: 'Name',
        role: 'admin',
        password: 'Una-clave-segura-2026',
      }),
    /no contener espacios/,
  );
  assert.throws(
    () =>
      validateCreateUser({
        username: 'user',
        displayName: 'Name',
        role: 'owner' as 'admin',
        password: 'Una-clave-segura-2026',
      }),
    /COPILOTO_ROLE/,
  );
  const input = validateCreateUser({
    username: ' BORIS ',
    displayName: ' Boris ',
    role: 'admin',
    password: 'Una-clave-segura-2026',
  });
  assert.equal(input.username, 'boris');
  assert.equal(input.displayName, 'Boris');
});
