import Fastify from 'fastify';
import type { FastifyHttpOptions } from 'fastify';
import type { Server } from 'node:http';
import type { Pool } from 'pg';
import { ApiError } from './errors.js';
import { registerDemoRoutes } from './demo.js';
import { registerRoutes } from './routes.js';
import type { ChannelOptions } from './channels/service.js';
import { checkDatabaseReadiness, DatabaseReadinessError } from './readiness.js';
import type { MarketOptions } from './marketplaces/service.js';

export interface AppOptions {
  pool?: Pool;
  checkDatabase?: () => Promise<void>;
  logger?: boolean;
  trustProxy?: boolean | string | string[];
  allowedOrigins?: string[];
  demo?: boolean;
  channels?: ChannelOptions;
  marketplaces?: MarketOptions;
}

function isPgTimeoutError(error: unknown): boolean {
  if (!(error instanceof Error)) return false;
  return (
    error.message === 'Query read timeout' ||
    error.message.includes('timeout exceeded when trying to connect') ||
    error.message.includes('Connection terminated due to connection timeout')
  );
}

export function createApp(options: AppOptions = {}) {
  const fastifyOptions: FastifyHttpOptions<Server> = {
    logger: options.logger
      ? {
          redact: ['req.headers.authorization', 'req.headers.cookie', 'password', 'token'],
          serializers: {
            req: (request: { method: string; url: string; ip: string }) => ({
              method: request.method,
              url: request.url.split('?')[0],
              remoteAddress: request.ip,
            }),
          },
        }
      : false,
    trustProxy: options.trustProxy ?? false,
    bodyLimit: 64 * 1024,
  };
  const app = Fastify<Server>(fastifyOptions);

  // The renderer is local (file:// -> Origin null), or Vite's fixed development origin.
  // No cookie authentication and no wildcard origin. API clients without Origin are allowed.
  const origins = new Set(options.allowedOrigins ?? ['http://127.0.0.1:5173', 'null']);
  app.addHook('onRequest', async (request, reply) => {
    reply.header('Cache-Control', 'no-store');
    reply.header('X-Content-Type-Options', 'nosniff');
    const origin = request.headers.origin;
    if (!origin) return;
    if (!origins.has(origin))
      throw new ApiError(
        403,
        'ORIGIN_NOT_ALLOWED',
        'El origen de la aplicación no está permitido.',
      );
    reply.header('Access-Control-Allow-Origin', origin).header('Vary', 'Origin');
    reply.header('Access-Control-Expose-Headers', 'Idempotent-Replayed');
    if (request.method === 'OPTIONS') {
      const method = request.headers['access-control-request-method'];
      const requestedHeaders = request.headers['access-control-request-headers'];
      if (
        typeof method !== 'string' ||
        !['GET', 'POST', 'PATCH'].includes(method) ||
        (typeof requestedHeaders === 'string' &&
          requestedHeaders
            .split(',')
            .some((h) => !['authorization', 'content-type'].includes(h.trim().toLowerCase())))
      ) {
        throw new ApiError(403, 'PREFLIGHT_NOT_ALLOWED', 'La solicitud previa no está permitida.');
      }
      return reply
        .header('Access-Control-Allow-Methods', 'GET, POST, PATCH')
        .header('Access-Control-Allow-Headers', 'Authorization, Content-Type')
        .code(204)
        .send();
    }
  });
  app.options('/*', async (_request, reply) => reply.code(204).send());

  app.setErrorHandler((error, request, reply) => {
    let status = 500;
    let code = 'INTERNAL_ERROR';
    let message = 'No fue posible completar la operación.';
    if (error instanceof ApiError) ({ status, code, message } = error);
    else {
      const cause = error as { code?: string; statusCode?: number };
      if (cause.code === '23505') {
        status = 409;
        code = 'DUPLICATE';
        message = 'Ya existe un registro con ese identificador.';
      } else if (['23514', '22003', '22P02'].includes(cause.code ?? '')) {
        status = 422;
        code = 'VALIDATION_ERROR';
        message = 'Uno de los valores no es válido.';
      } else if (cause.code === '23503') {
        status = 409;
        code = 'REFERENCE_CONFLICT';
        message = 'Una referencia del registro no está disponible.';
      } else if (
        [
          'ECONNREFUSED',
          'ECONNRESET',
          'ETIMEDOUT',
          'ENOTFOUND',
          '08001',
          '08003',
          '08006',
          '57P01',
          '55P03',
          '57014',
          '42P01',
          '42703',
        ].includes(cause.code ?? '') ||
        isPgTimeoutError(error)
      ) {
        status = 503;
        code = 'DATABASE_UNAVAILABLE';
        message = 'PostgreSQL no está disponible o necesita migraciones. Intenta nuevamente.';
      } else if (cause.statusCode && cause.statusCode >= 400 && cause.statusCode < 500) {
        status = cause.statusCode;
        code = 'INVALID_REQUEST';
        message = 'La solicitud no es válida.';
      }
      request.log.error({ code: cause.code, status, requestId: request.id }, 'Request failed');
    }
    reply.code(status).send({ code, message, requestId: request.id });
  });
  app.setNotFoundHandler((request, reply) => {
    reply
      .code(404)
      .send({ code: 'NOT_FOUND', message: 'Ruta no encontrada.', requestId: request.id });
  });

  app.get('/health', async () => ({
    status: 'ok',
    service: 'copiloto-api',
    version: '0.1.0',
    scope: 'orders-api',
  }));

  app.get('/ready', async (_request, reply) => {
    const check =
      options.checkDatabase ??
      (options.pool ? () => checkDatabaseReadiness(options.pool!) : undefined);
    if (!check) {
      return reply.code(503).send({ status: 'not_ready', database: 'not_configured' });
    }
    try {
      await check();
      return { status: 'ready', database: 'connected' };
    } catch (error) {
      app.log.error(
        { code: error instanceof DatabaseReadinessError ? error.code : 'DATABASE_UNAVAILABLE' },
        'Database readiness check failed',
      );
      return reply
        .code(503)
        .send(
          error instanceof DatabaseReadinessError
            ? { status: 'not_ready', database: 'connected', schema: 'needs_migration' }
            : { status: 'not_ready', database: 'unavailable' },
        );
    }
  });

  registerRoutes(app, options.pool, options.channels, options.marketplaces);
  if (options.demo && options.pool) registerDemoRoutes(app, options.pool);

  return app;
}
