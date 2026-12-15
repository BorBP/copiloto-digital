import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import pg from 'pg';
import { createAuth, hashPassword, USER_LIFECYCLE_LOCK } from '../src/auth.js';
import { manageUser } from '../scripts/users.js';

function signal() {
  let release!: () => void;
  const promise = new Promise<void>((resolve) => {
    release = resolve;
  });
  return { promise, release };
}
function repeatableReadPool(connectionString: string) {
  const pool = new pg.Pool({
    connectionString,
    max: 1,
    connectionTimeoutMillis: 5000,
    options: '-c default_transaction_isolation=repeatable\\ read',
  });
  return pool;
}
async function observeAdvisoryWait(observer: pg.Pool, pid: number) {
  const deadline = Date.now() + 4500;
  while (Date.now() < deadline) {
    const lock = await observer.query(
      "SELECT 1 FROM pg_locks WHERE pid=$1 AND locktype='advisory' AND objid=$2 AND NOT granted AND database=(SELECT oid FROM pg_database WHERE datname=current_database())",
      [pid, USER_LIFECYCLE_LOCK],
    );
    if (lock.rowCount) return;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  assert.fail('The owned backend must reach the expected advisory-lock wait.');
}

test(
  'security: password reset and disable invalidate a login that already read the old credential',
  { skip: !process.env.TEST_DATABASE_URL, timeout: 30000 },
  async (t) => {
    const pool = new pg.Pool({
      connectionString: process.env.TEST_DATABASE_URL,
      connectionTimeoutMillis: 5000,
    });
    const id = randomUUID(),
      username = 'security-' + id,
      oldPassword = 'Synthetic-old-' + id,
      newPassword = 'Synthetic-new-' + id;
    const [oldHash, newHash] = await Promise.all([
      hashPassword(oldPassword),
      hashPassword(newPassword),
    ]);
    t.after(async () => {
      try {
        await pool.query('DELETE FROM auth_sessions WHERE user_id=$1', [id]);
        await pool.query('DELETE FROM users WHERE id=$1', [id]);
      } finally {
        await pool.end();
      }
    });
    await pool.query(
      "INSERT INTO users(id,username,display_name,password_hash,role) VALUES($1,$2,'Synthetic security user',$3,'atencion')",
      [id, username, oldHash],
    );
    for (const mode of ['reset', 'disable'])
      await t.test(mode + ' between credential lookup and session creation', async () => {
        await pool.query('UPDATE users SET password_hash=$2,active=true WHERE id=$1', [
          id,
          oldHash,
        ]);
        let intervened = false;
        const wrapper = {
          query: async (sql: string, params: unknown[]) => {
            const result = await pool.query(sql, params);
            if (
              !intervened &&
              /^\s*SELECT/.test(sql) &&
              sql.includes('FROM users WHERE username')
            ) {
              intervened = true;
              await manageUser(
                pool,
                mode === 'reset' ? 'reset-password' : 'disable',
                username,
                mode === 'reset' ? newPassword : undefined,
              );
            }
            return result;
          },
          connect: pool.connect.bind(pool),
        } as unknown as pg.Pool;
        const result = await createAuth(wrapper).login(username, oldPassword);
        assert.equal(intervened, true);
        assert.equal(
          result === null,
          true,
          'No session may be issued from the stale credential snapshot.',
        );
        assert.equal(
          (
            await pool.query('SELECT count(*)::int AS count FROM auth_sessions WHERE user_id=$1', [
              id,
            ])
          ).rows[0].count,
          0,
        );
      });
    await t.test('disable waits for an issued session to commit and then revokes it', async () => {
      await pool.query('UPDATE users SET active=true,password_hash=$2 WHERE id=$1', [id, oldHash]);
      let reached!: () => void, release!: () => void;
      const beforeCommit = new Promise<void>((resolve) => {
        reached = resolve;
      });
      const resume = new Promise<void>((resolve) => {
        release = resolve;
      });
      const wrapper = {
        query: pool.query.bind(pool),
        connect: async () => {
          const client = await pool.connect();
          return {
            query: async (sql: string, params?: unknown[]) => {
              if (sql === 'COMMIT') {
                reached();
                await resume;
              }
              return client.query(sql, params);
            },
            release: client.release.bind(client),
          };
        },
      } as unknown as pg.Pool;
      const login = createAuth(wrapper).login(username, oldPassword);
      await beforeCommit;
      const disable = manageUser(pool, 'disable', username);
      try {
        let waiting = false;
        for (let attempt = 0; attempt < 100; attempt++) {
          const lock = await pool.query(
            "SELECT 1 FROM pg_locks WHERE locktype='advisory' AND objid=2701027 AND NOT granted AND database=(SELECT oid FROM pg_database WHERE datname=current_database())",
          );
          if (lock.rowCount) {
            waiting = true;
            break;
          }
          await new Promise((resolve) => setTimeout(resolve, 10));
        }
        assert.equal(waiting, true, 'User administration must wait for session finalization.');
      } finally {
        release();
        await Promise.all([login, disable]);
      }
      const issued = await login;
      assert.ok(issued);
      assert.equal(await createAuth(pool).authenticate(issued.token), null);
      assert.equal(
        (
          await pool.query('SELECT count(*)::int AS count FROM auth_sessions WHERE user_id=$1', [
            id,
          ])
        ).rows[0].count,
        0,
      );
    });
    await t.test(
      'reset under a repeatable-read pool waits for login and revokes its newly committed session',
      async () => {
        await pool.query('DELETE FROM auth_sessions WHERE user_id=$1', [id]);
        await pool.query('UPDATE users SET active=true,password_hash=$2 WHERE id=$1', [
          id,
          oldHash,
        ]);
        const rr = repeatableReadPool(process.env.TEST_DATABASE_URL!);
        const reached = signal(),
          resume = signal();
        let reset: ReturnType<typeof manageUser> | undefined;
        const wrapper = {
          query: pool.query.bind(pool),
          connect: async () => {
            const client = await pool.connect();
            return {
              query: async (sql: string, params?: unknown[]) => {
                if (sql === 'COMMIT') {
                  reached.release();
                  await resume.promise;
                }
                return client.query(sql, params);
              },
              release: client.release.bind(client),
            };
          },
        } as unknown as pg.Pool;
        const login = createAuth(wrapper).login(username, oldPassword);
        try {
          const configured = await rr.query('SHOW default_transaction_isolation');
          assert.equal(configured.rows[0].default_transaction_isolation, 'repeatable read');
          const pid = (await rr.query('SELECT pg_backend_pid() AS pid')).rows[0].pid;
          await Promise.race([
            reached.promise,
            login.then(() => {
              throw new Error('Login completed before its commit checkpoint.');
            }),
          ]);
          reset = manageUser(rr, 'reset-password', username, newPassword);
          void reset.catch(() => {});
          await observeAdvisoryWait(pool, pid);
        } finally {
          resume.release();
          await Promise.allSettled([login, reset]);
          await rr.end();
        }
        await reset;
        const issued = await login;
        assert.equal(Boolean(issued), true);
        assert.equal(
          Boolean(await createAuth(pool).authenticate(issued!.token)),
          false,
          'No usable old-password session may survive the completed reset.',
        );
        assert.equal(
          (
            await pool.query('SELECT count(*)::int AS count FROM auth_sessions WHERE user_id=$1', [
              id,
            ])
          ).rows[0].count,
          0,
        );
      },
    );
    await t.test(
      'login under a repeatable-read pool waits for reset and rejects its stale credential',
      async () => {
        await pool.query('DELETE FROM auth_sessions WHERE user_id=$1', [id]);
        await pool.query('UPDATE users SET active=true,password_hash=$2 WHERE id=$1', [
          id,
          oldHash,
        ]);
        const rr = repeatableReadPool(process.env.TEST_DATABASE_URL!);
        const lookupRead = signal(),
          lookupResume = signal(),
          resetCommit = signal(),
          resetResume = signal();
        let read = false,
          reset: ReturnType<typeof manageUser> | undefined;
        const loginPool = {
          query: async (sql: string, params: unknown[]) => {
            const result = await rr.query(sql, params);
            if (!read && sql.includes('FROM users WHERE username')) {
              read = true;
              lookupRead.release();
              await lookupResume.promise;
            }
            return result;
          },
          connect: rr.connect.bind(rr),
        } as unknown as pg.Pool;
        const supportPool = {
          query: pool.query.bind(pool),
          connect: async () => {
            const client = await pool.connect();
            return {
              query: async (sql: string, params?: unknown[]) => {
                if (sql === 'COMMIT') {
                  resetCommit.release();
                  await resetResume.promise;
                }
                return client.query(sql, params);
              },
              release: client.release.bind(client),
            };
          },
        } as unknown as pg.Pool;
        try {
          const configured = await rr.query('SHOW default_transaction_isolation');
          assert.equal(configured.rows[0].default_transaction_isolation, 'repeatable read');
          const pid = (await rr.query('SELECT pg_backend_pid() AS pid')).rows[0].pid;
          const login = createAuth(loginPool).login(username, oldPassword);
          try {
            await Promise.race([
              lookupRead.promise,
              login.then(() => {
                throw new Error('Login completed before the credential checkpoint.');
              }),
            ]);
            reset = manageUser(supportPool, 'reset-password', username, newPassword);
            void reset.catch(() => {});
            await Promise.race([
              resetCommit.promise,
              reset.then(() => {
                throw new Error('Reset completed before its commit checkpoint.');
              }),
            ]);
            lookupResume.release();
            await observeAdvisoryWait(pool, pid);
          } finally {
            lookupResume.release();
            resetResume.release();
            await Promise.allSettled([login, reset]);
          }
          await reset;
          assert.equal(
            (await login) === null,
            true,
            'A repeatable-read connection must not issue a session from its pre-reset snapshot.',
          );
          assert.equal(
            (
              await pool.query(
                'SELECT count(*)::int AS count FROM auth_sessions WHERE user_id=$1',
                [id],
              )
            ).rows[0].count,
            0,
          );
        } finally {
          lookupResume.release();
          resetResume.release();
          await rr.end();
        }
      },
    );
    await pool.query('UPDATE users SET active=true,password_hash=$2 WHERE id=$1', [id, newHash]);
    const result = await createAuth(pool).login(username, newPassword);
    assert.ok(result);
    assert.ok(await createAuth(pool).authenticate(result.token));
  },
);
