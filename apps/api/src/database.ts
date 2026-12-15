import { createHash } from 'node:crypto';
import type { Pool, PoolClient } from 'pg';
import type { Actor } from './auth.js';
import { ApiError } from './errors.js';

export async function transaction<T>(
  pool: Pool,
  work: (client: PoolClient) => Promise<T>,
): Promise<T> {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query("SET LOCAL lock_timeout = '5s'");
    await client.query("SET LOCAL statement_timeout = '10s'");
    const result = await work(client);
    await client.query('COMMIT');
    return result;
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
}

function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  if (value !== null && typeof value === 'object') {
    return `{${Object.entries(value)
      .filter(([, v]) => v !== undefined)
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([k, v]) => `${JSON.stringify(k)}:${canonical(v)}`)
      .join(',')}}`;
  }
  return JSON.stringify(value) ?? 'null';
}

export const fingerprint = (value: unknown): string =>
  createHash('sha256').update(canonical(value)).digest('hex');

// Serialize retries before touching business rows. The response and mutations commit together.
export async function command<T>(
  pool: Pool,
  actor: Actor,
  key: string,
  operation: string,
  input: unknown,
  work: (client: PoolClient) => Promise<T>,
): Promise<{ data: T; replayed: boolean }> {
  return transaction(pool, async (client) => {
    await client.query('SELECT pg_advisory_xact_lock(hashtext($1), hashtext($2))', [actor.id, key]);
    const hash = fingerprint(input);
    const previous = await client.query(
      'SELECT operation,request_hash,response FROM api_operations WHERE actor_id=$1 AND idempotency_key=$2',
      [actor.id, key],
    );
    if (previous.rowCount) {
      const saved = previous.rows[0];
      if (saved.operation !== operation || saved.request_hash !== hash) {
        throw new ApiError(
          409,
          'IDEMPOTENCY_CONFLICT',
          'La clave de operación ya fue usada con otros datos.',
        );
      }
      return { data: saved.response as T, replayed: true };
    }
    const data = await work(client);
    await client.query(
      'INSERT INTO api_operations(actor_id,idempotency_key,operation,request_hash,response) VALUES($1,$2,$3,$4,$5::jsonb)',
      [actor.id, key, operation, hash, JSON.stringify(data)],
    );
    return { data, replayed: false };
  });
}
