import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import pg from 'pg';
import '../src/env.js';
import { hashPassword, normalizeUsername, validatePassword, type Actor } from '../src/auth.js';

export interface CreateUserInput {
  username: string;
  displayName: string;
  role: Actor['role'];
  password: string;
}

export function validateCreateUser(input: CreateUserInput): CreateUserInput {
  const username = normalizeUsername(input.username);
  if (!/^[a-z0-9_.-]{3,64}$/.test(username)) {
    throw new Error('COPILOTO_USERNAME debe tener entre 3 y 64 caracteres a-z, 0-9, _, . o -; no contener espacios.');
  }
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
  const result = await pool.query<{ id: string; username: string; display_name: string; role: Actor['role'] }>(`
    INSERT INTO users(username, display_name, password_hash, role)
    VALUES ($1, $2, $3, $4)
    RETURNING id, username, display_name, role
  `, [input.username, input.displayName, passwordHash, input.role]);
  const row = result.rows[0]!;
  return { id: row.id, username: row.username, displayName: row.display_name, role: row.role };
}

export function userInputFromEnvironment(env: NodeJS.ProcessEnv): CreateUserInput {
  const required = ['COPILOTO_USERNAME', 'COPILOTO_DISPLAY_NAME', 'COPILOTO_ROLE', 'COPILOTO_PASSWORD'] as const;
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

async function main(): Promise<void> {
  if (process.argv[2] !== 'create' || process.argv.length !== 3) {
    throw new Error('Uso: tsx scripts/users.ts create. Configura los datos mediante COPILOTO_*.');
  }
  const input = userInputFromEnvironment(process.env);
  if (!process.env['DATABASE_URL']) throw new Error('Falta DATABASE_URL.');
  const pool = new pg.Pool({ connectionString: process.env['DATABASE_URL'], max: 1, connectionTimeoutMillis: 5000 });
  try {
    const user = await createUser(pool, input);
    console.log(JSON.stringify({ created: true, user }));
  } finally {
    await pool.end();
  }
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  void main().catch((error: unknown) => {
    const code = typeof error === 'object' && error !== null && 'code' in error ? error.code : undefined;
    if (code === '23505') console.error('El nombre de usuario ya existe.');
    else if (error instanceof Error && /^(COPILOTO_|La contraseña|Falta |Uso:)/.test(error.message)) console.error(error.message);
    else console.error('No se pudo crear el usuario. Revisa la conexión, las migraciones y la configuración.');
    process.exitCode = 1;
  });
}
