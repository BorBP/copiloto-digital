import { randomBytes } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import type { Pool } from 'pg';
import { roleSchema } from '@copiloto/contracts';
import { z } from 'zod';
import { hashSessionToken, type Actor } from './auth.js';
import { ApiError } from './errors.js';

const SESSION_LIFETIME_MS = 60 * 60 * 1000;
const demoLoginSchema = z.object({ role: roleSchema }).strict();

/**
 * Ingreso sin contraseña a cuentas ficticias. Solo se registra en la demo pública,
 * cuya base es descartable; en cualquier otra instalación la ruta no existe.
 */
export function registerDemoRoutes(app: FastifyInstance, pool: Pool): void {
  app.post('/demo/login', async (request) => {
    const input = demoLoginSchema.safeParse(request.body);
    if (!input.success) throw new ApiError(422, 'VALIDATION_ERROR', 'Elige un rol de la demo.');

    const token = randomBytes(32).toString('base64url');
    const expiresAt = new Date(Date.now() + SESSION_LIFETIME_MS).toISOString();
    const result = await pool.query<{
      id: string;
      username: string;
      display_name: string;
      role: Actor['role'];
    }>(
      `WITH demo_user AS (
         SELECT id,username,display_name,role FROM users
         WHERE username=$3 AND role=$4 AND active=true
       ), issued_session AS (
         INSERT INTO auth_sessions(token_hash,user_id,expires_at)
         SELECT $1,id,$2 FROM demo_user RETURNING user_id
       ) SELECT d.* FROM demo_user d JOIN issued_session s ON s.user_id=d.id`,
      [hashSessionToken(token), expiresAt, `demo_${input.data.role}`, input.data.role],
    );
    const row = result.rows[0];
    if (!row) throw new ApiError(503, 'DEMO_NOT_READY', 'La demo todavía se está preparando.');
    const user: Actor = {
      id: row.id,
      username: row.username,
      displayName: row.display_name,
      role: row.role,
    };
    return { token, expiresAt, user };
  });
}
