import { createHash, randomBytes, scrypt, timingSafeEqual } from 'node:crypto';
import type { Pool } from 'pg';
import { transaction } from './database.js';

export type Actor = {
  id: string;
  username: string;
  displayName: string;
  role: 'admin' | 'atencion' | 'cocina';
};

const SCRYPT_N = 32768;
const SCRYPT_R = 8;
const SCRYPT_P = 1;
const KEY_LENGTH = 64;
const SCRYPT_MAXMEM = 64 * 1024 * 1024;
const SESSION_LIFETIME_MS = 8 * 60 * 60 * 1000;
export const USER_LIFECYCLE_LOCK = 2701027;
const TOKEN_PATTERN = /^[A-Za-z0-9_-]{43}$/;
const HASH_PATTERN = /^\$scrypt\$v1\$32768\$8\$1\$([0-9a-f]{32})\$([0-9a-f]{128})$/;

// A fixed, deliberately unusable account hash ensures unknown usernames still
// perform scrypt. It is never inserted in the users table or accepted as login.
const DUMMY_PASSWORD_HASH =
  '$scrypt$v1$32768$8$1$4b18b50838f0ef443cdd41df40a37416$4c236981154f7385f2fac04b555fdcaaa3342cd9b9e251560d05d76de1a0a8a686db866f06fd6655c4074740a98ecd7f204affac73e704a533510488c5af1ae3';

export function validatePassword(password: string): void {
  if (password.length < 12 || password.length > 128) {
    throw new Error('La contraseña debe tener entre 12 y 128 caracteres.');
  }
}

export function normalizeUsername(username: string): string {
  return username.trim().toLowerCase();
}

function derivePassword(password: string, salt: Buffer): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    scrypt(
      password,
      salt,
      KEY_LENGTH,
      {
        N: SCRYPT_N,
        r: SCRYPT_R,
        p: SCRYPT_P,
        maxmem: SCRYPT_MAXMEM,
      },
      (error, derived) => (error ? reject(error) : resolve(derived)),
    );
  });
}

export async function hashPassword(password: string): Promise<string> {
  validatePassword(password);
  const salt = randomBytes(16);
  const derived = await derivePassword(password, salt);
  return `$scrypt$v1$${SCRYPT_N}$${SCRYPT_R}$${SCRYPT_P}$${salt.toString('hex')}$${derived.toString('hex')}`;
}

export async function verifyPassword(password: string, storedHash: string): Promise<boolean> {
  if (password.length < 12 || password.length > 128) return false;
  const match = HASH_PATTERN.exec(storedHash);
  if (!match) return false;
  const actual = await derivePassword(password, Buffer.from(match[1]!, 'hex'));
  return timingSafeEqual(actual, Buffer.from(match[2]!, 'hex'));
}

export function hashSessionToken(token: string): string {
  return createHash('sha256').update(token, 'utf8').digest('hex');
}

// Elimina sesiones vencidas para evitar crecimiento indefinido de auth_sessions.
export async function cleanupExpiredSessions(pool: Pick<Pool, 'query'>): Promise<number> {
  const result = await pool.query('DELETE FROM auth_sessions WHERE expires_at < now()');
  return result.rowCount ?? 0;
}

interface UserRow {
  id: string;
  username: string;
  display_name: string;
  role: Actor['role'];
  active: boolean;
  password_hash: string;
}

function publicActor(row: Pick<UserRow, 'id' | 'username' | 'display_name' | 'role'>): Actor {
  return { id: row.id, username: row.username, displayName: row.display_name, role: row.role };
}

export function createAuth(pool: Pool) {
  return {
    async authenticate(token: string): Promise<Actor | null> {
      if (!TOKEN_PATTERN.test(token)) return null;
      const result = await pool.query<UserRow>(
        `
        SELECT u.id, u.username, u.display_name, u.role
        FROM auth_sessions s JOIN users u ON u.id = s.user_id
        WHERE s.token_hash = $1 AND s.expires_at > now() AND u.active = true
      `,
        [hashSessionToken(token)],
      );
      return result.rows[0] ? publicActor(result.rows[0]) : null;
    },

    async login(
      username: string,
      password: string,
    ): Promise<{ token: string; expiresAt: string; user: Actor } | null> {
      const normalizedUsername = normalizeUsername(username);
      const result = await pool.query<UserRow>(
        `
        SELECT id, username, display_name, role, active, password_hash
        FROM users WHERE username = $1
      `,
        [normalizedUsername],
      );
      const row = result.rows[0];
      const passwordMatches = await verifyPassword(
        password,
        row?.password_hash ?? DUMMY_PASSWORD_HASH,
      );
      if (!row || !row.active || !passwordMatches) return null;

      const token = randomBytes(32).toString('base64url');
      const expiresAt = new Date(Date.now() + SESSION_LIFETIME_MS).toISOString();
      // Revalidate after the KDF under the same transaction lock used by user
      // administration. A separate statement after acquiring the lock sees a
      // completed reset; a reset following this insert revokes the new session.
      // Advisory locking preserves the runtime role's read-only users access.
      // No connection or lock is held while computing scrypt.
      return transaction(pool, async (client) => {
        await client.query('SET TRANSACTION ISOLATION LEVEL READ COMMITTED');
        await client.query('SELECT pg_advisory_xact_lock($1)', [USER_LIFECYCLE_LOCK]);
        const issued = await client.query<
          Pick<UserRow, 'id' | 'username' | 'display_name' | 'role'>
        >(
          `
        WITH checked_user AS MATERIALIZED (
          SELECT id,username,display_name,role FROM users
          WHERE id=$2 AND active=true AND password_hash=$4
        ), issued_session AS (
          INSERT INTO auth_sessions(token_hash,user_id,expires_at)
          SELECT $1,id,$3 FROM checked_user RETURNING user_id
        ) SELECT u.id,u.username,u.display_name,u.role
          FROM checked_user u JOIN issued_session s ON s.user_id=u.id
      `,
          [hashSessionToken(token), row.id, expiresAt, row.password_hash],
        );
        if (!issued.rows[0]) return null;
        return { token, expiresAt, user: publicActor(issued.rows[0]) };
      });
    },

    async logout(token: string): Promise<void> {
      if (!TOKEN_PATTERN.test(token)) return;
      await pool.query('DELETE FROM auth_sessions WHERE token_hash = $1', [
        hashSessionToken(token),
      ]);
    },
  };
}
