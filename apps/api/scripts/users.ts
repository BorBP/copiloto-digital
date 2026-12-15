import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import pg from 'pg';
import '../src/env.js';
import {
  hashPassword,
  normalizeUsername,
  validatePassword,
  USER_LIFECYCLE_LOCK,
  type Actor,
} from '../src/auth.js';
import { transaction } from '../src/database.js';

const technicalUsername = 'copiloto-assistant';
const technicalId = '00000000-0000-4000-8000-000000000004';

export interface CreateUserInput {
  username: string;
  displayName: string;
  role: Actor['role'];
  password: string;
}

export function validateCreateUser(input: CreateUserInput): CreateUserInput {
  const username = normalizeUsername(input.username);
  if (!/^[a-z0-9_.-]{3,64}$/.test(username)) {
    throw new Error(
      'COPILOTO_USERNAME debe tener entre 3 y 64 caracteres a-z, 0-9, _, . o -; no contener espacios.',
    );
  }
  if (username === technicalUsername)
    throw new Error('COPILOTO_USERNAME está reservado para la identidad técnica.');
  const displayName = input.displayName.trim();
  if (!displayName || displayName.length > 120) {
    throw new Error('COPILOTO_DISPLAY_NAME debe tener entre 1 y 120 caracteres.');
  }
  if (!['admin', 'atencion', 'cocina'].includes(input.role)) {
    throw new Error('COPILOTO_ROLE debe ser admin, atencion o cocina.');
  }
  validatePassword(input.password);
  return { ...input, username, displayName };
}

export async function createUser(pool: pg.Pool, rawInput: CreateUserInput): Promise<Actor> {
  const input = validateCreateUser(rawInput);
  const passwordHash = await hashPassword(input.password);
  const result = await pool.query<{
    id: string;
    username: string;
    display_name: string;
    role: Actor['role'];
  }>(
    `
    INSERT INTO users(username, display_name, password_hash, role)
    VALUES ($1, $2, $3, $4)
    RETURNING id, username, display_name, role
  `,
    [input.username, input.displayName, passwordHash, input.role],
  );
  const row = result.rows[0]!;
  return { id: row.id, username: row.username, displayName: row.display_name, role: row.role };
}

export function userInputFromEnvironment(env: NodeJS.ProcessEnv): CreateUserInput {
  const required = [
    'COPILOTO_USERNAME',
    'COPILOTO_DISPLAY_NAME',
    'COPILOTO_ROLE',
    'COPILOTO_PASSWORD',
  ] as const;
  for (const variable of required) {
    if (!env[variable]) throw new Error(`Falta la variable ${variable}.`);
  }
  return validateCreateUser({
    username: env['COPILOTO_USERNAME']!,
    displayName: env['COPILOTO_DISPLAY_NAME']!,
    role: env['COPILOTO_ROLE'] as Actor['role'],
    password: env['COPILOTO_PASSWORD']!,
  });
}

export type UserAction = 'reset-password' | 'disable' | 'enable' | 'revoke-sessions';
export async function manageUser(
  pool: pg.Pool,
  action: UserAction,
  rawUsername: string,
  password?: string,
) {
  const username = normalizeUsername(rawUsername);
  if (!/^[a-z0-9_.-]{3,64}$/.test(username) || username === technicalUsername) {
    throw new Error('COPILOTO_USERNAME no es válido para una operación de soporte.');
  }
  if (!['reset-password', 'disable', 'enable', 'revoke-sessions'].includes(action))
    throw new Error('Uso: operación de soporte inválida.');
  const passwordHash = action === 'reset-password' ? await hashPassword(password ?? '') : null;
  return transaction(pool, async (client) => {
    // Serialize admin lifecycle decisions; two concurrent disables cannot remove
    // the last active administrator. Support runs with the administrative DB role.
    await client.query('SET TRANSACTION ISOLATION LEVEL READ COMMITTED');
    await client.query('SELECT pg_advisory_xact_lock($1)', [USER_LIFECYCLE_LOCK]);
    const result = await client.query(
      'SELECT id,username,role,active FROM users WHERE username=$1 FOR UPDATE',
      [username],
    );
    const user = result.rows[0];
    if (!user || user.id === technicalId)
      throw new Error('COPILOTO_USERNAME no corresponde a una cuenta de personal.');
    if (action === 'disable' && user.active && user.role === 'admin') {
      const admins = await client.query(
        "SELECT count(*)::int AS count FROM users WHERE role='admin' AND active=true",
      );
      if (admins.rows[0].count <= 1)
        throw new Error(
          'COPILOTO_USERNAME es el último administrador activo; crea otro antes de desactivarlo.',
        );
    }
    if (action === 'reset-password')
      await client.query('UPDATE users SET password_hash=$2 WHERE id=$1', [user.id, passwordHash]);
    if (action === 'disable' || action === 'enable')
      await client.query('UPDATE users SET active=$2 WHERE id=$1', [user.id, action === 'enable']);
    // Enabling also starts with no legacy sessions. Password reset never silently
    // reactivates a disabled account.
    const revoked = await client.query('DELETE FROM auth_sessions WHERE user_id=$1', [user.id]);
    return { action, username: user.username as string, revokedSessions: revoked.rowCount ?? 0 };
  });
}

async function main(): Promise<void> {
  const action = process.argv[2];
  if (
    !action ||
    !['create', 'reset-password', 'disable', 'enable', 'revoke-sessions'].includes(action) ||
    process.argv.length !== 3
  ) {
    throw new Error(
      'Uso: users.ts create|reset-password|disable|enable|revoke-sessions. Configura los datos mediante COPILOTO_*.',
    );
  }
  const connectionString = process.env['ADMIN_DATABASE_URL'] ?? process.env['DATABASE_URL'];
  if (!connectionString) throw new Error('Falta DATABASE_URL o ADMIN_DATABASE_URL.');
  const pool = new pg.Pool({ connectionString, max: 1, connectionTimeoutMillis: 5000 });
  try {
    if (action === 'create') {
      const user = await createUser(pool, userInputFromEnvironment(process.env));
      console.log(JSON.stringify({ created: true, user }));
    } else {
      if (!process.env['COPILOTO_USERNAME'])
        throw new Error('Falta la variable COPILOTO_USERNAME.');
      console.log(
        JSON.stringify(
          await manageUser(
            pool,
            action as UserAction,
            process.env['COPILOTO_USERNAME'],
            process.env['COPILOTO_PASSWORD'],
          ),
        ),
      );
    }
  } finally {
    await pool.end();
  }
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  void main().catch((error: unknown) => {
    const code =
      typeof error === 'object' && error !== null && 'code' in error ? error.code : undefined;
    if (code === '23505') console.error('El nombre de usuario ya existe.');
    else if (error instanceof Error && /^(COPILOTO_|La contraseña|Falta |Uso:)/.test(error.message))
      console.error(error.message);
    else
      console.error(
        'No se pudo administrar el usuario. Revisa la conexión, las migraciones y la configuración.',
      );
    process.exitCode = 1;
  });
}
