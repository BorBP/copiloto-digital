import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { Pool } from 'pg';
import {
  availabilityUpdateSchema,
  confirmOrderSchema,
  conversationCreateSchema,
  loginSchema,
  messageCreateSchema,
  simulatedReplySchema,
  orderDraftSchema,
  orderDraftUpdateSchema,
  orderStatusSchema,
  orderTransitionSchema,
  productCreateSchema,
  productUpdateSchema,
  assistantSettingsSchema,
  usefulResponseSchema,
  metricsQuerySchema,
  pilotRunSchema,
  type Role,
} from '@copiloto/contracts';
import { createAuth, normalizeUsername, type Actor } from './auth.js';
import { ApiError } from './errors.js';
import { createProduct, listProducts, updateAvailability, updateProduct } from './catalog.js';
import {
  createOrder,
  updateDraft,
  confirmOrder,
  listOrders,
  readOrder,
  orderHistory,
  transitionOrder,
} from './orders.js';
import {
  createConversation,
  listConversations,
  setConversationMode,
  createMessage,
  listMessages,
  getSettings,
  updateSettings,
  replySimulated,
} from './conversations.js';
import { getMetrics, markUsefulResponse } from './measurements.js';
import { ChannelService, type ChannelOptions } from './channels/service.js';
import { registerChannelRoutes } from './channels/routes.js';
import { MarketplaceService, type MarketOptions } from './marketplaces/service.js';
import { registerMarketplaceRoutes } from './marketplaces/routes.js';
import { createPilotRun, listPilotRuns, readPilotRun } from './pilot.js';

declare module 'fastify' {
  interface FastifyRequest {
    actor: Actor | null;
  }
}

function parse<T>(
  schema: { safeParse: (value: unknown) => { success: true; data: T } | { success: false } },
  value: unknown,
): T {
  const result = schema.safeParse(value);
  if (!result.success)
    throw new ApiError(422, 'VALIDATION_ERROR', 'Revisa los campos enviados y sus valores.');
  return result.data;
}

function idParam(request: FastifyRequest, name = 'id'): string {
  const id = (request.params as Record<string, string | undefined>)[name];
  if (!id || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id)) {
    throw new ApiError(422, 'INVALID_ID', 'El identificador debe ser UUID.');
  }
  return id.toLowerCase();
}

function pagination(request: FastifyRequest) {
  const query = request.query as Record<string, unknown>;
  const number = (value: unknown, fallback: number, min: number, max: number) => {
    if (value === undefined) return fallback;
    if (typeof value !== 'string' || !/^\d+$/.test(value))
      throw new ApiError(422, 'VALIDATION_ERROR', 'Paginación no válida.');
    const parsed = Number(value);
    if (!Number.isSafeInteger(parsed) || parsed < min || parsed > max)
      throw new ApiError(422, 'VALIDATION_ERROR', 'Paginación fuera de rango.');
    return parsed;
  };
  return {
    limit: number(query['limit'], 50, 1, 100),
    offset: number(query['offset'], 0, 0, 1000000),
  };
}

export function registerRoutes(
  app: FastifyInstance,
  database?: Pool,
  channelOptions?: ChannelOptions,
  marketOptions?: MarketOptions,
): void {
  app.decorateRequest('actor', null);
  const pool = () => {
    if (!database)
      throw new ApiError(
        503,
        'DATABASE_NOT_CONFIGURED',
        'Configura PostgreSQL para utilizar esta función.',
      );
    return database;
  };
  const auth = database ? createAuth(database) : undefined;
  const bearer = (request: FastifyRequest) => {
    const match = /^Bearer ([A-Za-z0-9_-]{43})$/.exec(request.headers.authorization ?? '');
    if (!match) throw new ApiError(401, 'UNAUTHORIZED', 'Inicia sesión para continuar.');
    return match[1]!;
  };
  const permit =
    (...roles: Role[]) =>
    async (request: FastifyRequest) => {
      const token = bearer(request);
      pool();
      const actor = await auth!.authenticate(token);
      if (!actor) throw new ApiError(401, 'UNAUTHORIZED', 'La sesión no es válida o ha expirado.');
      if (!roles.includes(actor.role))
        throw new ApiError(403, 'FORBIDDEN', 'Tu rol no permite realizar esta acción.');
      request.actor = actor;
    };
  const all = { preHandler: permit('admin', 'atencion', 'cocina') };
  const attention = { preHandler: permit('admin', 'atencion') };
  const admin = { preHandler: permit('admin') };
  const channels = database ? new ChannelService(database, channelOptions) : undefined;
  registerChannelRoutes(app, channels, attention, idParam, pagination);
  const marketplaces = database ? new MarketplaceService(database, marketOptions) : undefined;
  registerMarketplaceRoutes(app, marketplaces, attention, admin, idParam, pagination);
  if (marketplaces?.workerEnabled) {
    let interval: ReturnType<typeof setInterval>;
    let active: Promise<void> | undefined;
    app.addHook('onReady', async () => {
      interval = setInterval(() => {
        if (active) return;
        active = marketplaces
          .tick()
          .catch(() => {
            app.log.error('El trabajador de marketplaces requiere revisión.');
          })
          .finally(() => {
            active = undefined;
          });
      }, 1000);
      interval.unref();
    });
    app.addHook('onClose', async () => {
      clearInterval(interval);
      await active;
    });
  }
  if (channels?.config.workerEnabled) {
    let interval: ReturnType<typeof setInterval>;
    let active: Promise<void> | undefined;
    app.addHook('onReady', async () => {
      interval = setInterval(() => {
        if (active) return;
        active = channels
          .tick()
          .catch(() => {
            app.log.error('El trabajador de canales requiere revisión.');
          })
          .finally(() => {
            active = undefined;
          });
      }, 1000);
      interval.unref();
    });
    app.addHook('onClose', async () => {
      clearInterval(interval);
      await active;
    });
  }
  const accountFailures = new Map<string, { started: number; count: number }>();
  const ipBursts = new Map<string, { started: number; count: number }>();
  // Acota concurrencia global además de intentos por cuenta e IP para proteger scrypt y PostgreSQL.
  let loginsInFlight = 0;

  app.post('/auth/login', async (request, reply) => {
    pool();
    const now = Date.now();
    for (const [key, value] of ipBursts) if (now - value.started >= 60000) ipBursts.delete(key);
    for (const [key, value] of accountFailures)
      if (now - value.started >= 60000) accountFailures.delete(key);
    const burst = ipBursts.get(request.ip) ?? { started: now, count: 0 };
    if (burst.count >= 30 || (!ipBursts.has(request.ip) && ipBursts.size >= 5000)) {
      reply.header('Retry-After', '60');
      throw new ApiError(
        429,
        'TOO_MANY_ATTEMPTS',
        'Demasiados intentos. Espera un minuto antes de volver a iniciar sesión.',
      );
    }
    burst.count++;
    ipBursts.set(request.ip, burst);
    const input = parse(loginSchema, request.body);
    // Clave por (IP, usuario normalizado) para evitar que los errores de un operador bloqueen todo el NAT del local.
    const accountKey = `${request.ip}\0${normalizeUsername(input.username)}`;
    const failures = accountFailures.get(accountKey) ?? { started: now, count: 0 };
    if (
      failures.count >= 10 ||
      (!accountFailures.has(accountKey) && accountFailures.size >= 5000)
    ) {
      reply.header('Retry-After', '60');
      throw new ApiError(
        429,
        'TOO_MANY_ATTEMPTS',
        'Demasiados intentos. Espera un minuto antes de volver a iniciar sesión.',
      );
    }
    if (loginsInFlight >= 4) {
      reply.header('Retry-After', '1');
      throw new ApiError(
        429,
        'LOGIN_BUSY',
        'El acceso está ocupado. Espera un momento e intenta nuevamente.',
      );
    }
    loginsInFlight++;
    try {
      const session = await auth!.login(input.username, input.password);
      if (!session) {
        failures.count++;
        accountFailures.set(accountKey, failures);
        throw new ApiError(401, 'INVALID_CREDENTIALS', 'Usuario o contraseña incorrectos.');
      }
      accountFailures.delete(accountKey);
      reply.header('Cache-Control', 'no-store');
      return session;
    } finally {
      loginsInFlight--;
    }
  });
  app.get('/auth/me', all, async (request, reply) => {
    reply.header('Cache-Control', 'no-store');
    return request.actor;
  });
  app.post('/auth/logout', all, async (request, reply) => {
    await auth!.logout(bearer(request));
    return reply.code(204).send();
  });
  app.get('/products', all, async (request) => {
    const query = request.query as Record<string, unknown>;
    const paged =
      query['limit'] !== undefined || query['offset'] !== undefined
        ? pagination(request)
        : undefined;
    return listProducts(pool(), paged);
  });
  app.post('/products', admin, async (request, reply) =>
    reply.code(201).send(await createProduct(pool(), parse(productCreateSchema, request.body))),
  );
  app.patch('/products/:id', admin, async (request) =>
    updateProduct(pool(), idParam(request), parse(productUpdateSchema, request.body)),
  );
  app.patch('/products/:id/availability', all, async (request) =>
    updateAvailability(pool(), idParam(request), parse(availabilityUpdateSchema, request.body)),
  );

  app.post('/orders', attention, async (request, reply) => {
    const result = await createOrder(pool(), request.actor!, parse(orderDraftSchema, request.body));
    return reply
      .code(result.replayed ? 200 : 201)
      .header('Idempotent-Replayed', String(result.replayed))
      .send(result.data);
  });
  app.get('/orders', all, async (request) => {
    const query = request.query as Record<string, unknown>;
    const status =
      query['status'] === undefined ? undefined : parse(orderStatusSchema, query['status']);
    return listOrders(pool(), request.actor!, {
      ...pagination(request),
      ...(status ? { status } : {}),
    });
  });
  app.get('/orders/:id', all, async (request) =>
    readOrder(pool(), request.actor!, idParam(request)),
  );
  app.get('/orders/:id/history', all, async (request) =>
    orderHistory(pool(), request.actor!, idParam(request)),
  );
  app.patch('/orders/:id', attention, async (request) =>
    updateDraft(
      pool(),
      request.actor!,
      idParam(request),
      parse(orderDraftUpdateSchema, request.body),
    ),
  );
  app.post('/orders/:id/confirm', attention, async (request, reply) => {
    const result = await confirmOrder(
      pool(),
      request.actor!,
      idParam(request),
      parse(confirmOrderSchema, request.body),
    );
    return reply.header('Idempotent-Replayed', String(result.replayed)).send(result.data);
  });
  app.patch('/orders/:id/status', all, async (request, reply) => {
    const result = await transitionOrder(
      pool(),
      request.actor!,
      idParam(request),
      parse(orderTransitionSchema, request.body),
    );
    return reply.header('Idempotent-Replayed', String(result.replayed)).send(result.data);
  });

  app.get('/conversations', attention, async (request) => {
    const { limit, offset } = pagination(request);
    return listConversations(pool(), limit, offset);
  });
  app.post('/conversations', attention, async (request, reply) => {
    const result = await createConversation(pool(), parse(conversationCreateSchema, request.body));
    return reply.code(result.replayed ? 200 : 201).send(result.data);
  });
  app.post('/conversations/:id/takeover', attention, async (request) =>
    setConversationMode(pool(), request.actor!, idParam(request), 'human'),
  );
  app.post('/conversations/:id/resume', attention, async (request) =>
    setConversationMode(pool(), request.actor!, idParam(request), 'automatic'),
  );
  app.get('/conversations/:id/messages', attention, async (request) => {
    const { limit, offset } = pagination(request);
    return listMessages(pool(), idParam(request), limit, offset);
  });
  app.post('/conversations/:id/messages', attention, async (request, reply) => {
    const result = await createMessage(
      pool(),
      idParam(request),
      parse(messageCreateSchema, request.body),
    );
    return reply
      .code(result.replayed ? 200 : 201)
      .header('Idempotent-Replayed', String(result.replayed))
      .send(result.data);
  });
  app.post('/conversations/:id/reply-simulated', attention, async (request, reply) => {
    const result = await replySimulated(
      pool(),
      request.actor!,
      idParam(request),
      parse(simulatedReplySchema, request.body),
    );
    return reply
      .code(result.replayed ? 200 : 201)
      .header('Idempotent-Replayed', String(result.replayed))
      .send(result);
  });
  app.post('/conversations/:id/messages/:messageId/useful-response', attention, async (request) =>
    markUsefulResponse(
      pool(),
      request.actor!,
      idParam(request),
      idParam(request, 'messageId'),
      parse(usefulResponseSchema, request.body),
    ),
  );
  app.get('/settings/assistant', attention, async () => getSettings(pool()));
  app.patch('/settings/assistant', attention, async (request) =>
    updateSettings(pool(), parse(assistantSettingsSchema, request.body)),
  );
  app.get('/metrics', attention, async (request) =>
    getMetrics(pool(), parse(metricsQuerySchema, request.query)),
  );
  app.get('/pilot-runs', attention, async (request) => {
    const p = pagination(request);
    return listPilotRuns(pool(), p.limit, p.offset);
  });
  app.get('/pilot-runs/:id', attention, async (request) => readPilotRun(pool(), idParam(request)));
  app.post('/pilot-runs', attention, async (request, reply) => {
    const result = await createPilotRun(
      pool(),
      request.actor!,
      parse(pilotRunSchema, request.body),
    );
    return reply
      .code(result.replayed ? 200 : 201)
      .header('Idempotent-Replayed', String(result.replayed))
      .send(result.data);
  });
}
