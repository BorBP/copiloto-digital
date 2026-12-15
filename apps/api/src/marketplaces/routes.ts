import type { FastifyInstance, FastifyRequest } from 'fastify';
import {
  marketplaceMappingSchema,
  marketplaceCommandSchema,
  marketplaceReconciliationSchema,
} from '@copiloto/contracts';
import { ApiError } from '../errors.js';
import { fingerprint } from '../database.js';
import type { MarketplaceService } from './service.js';
import {
  normalizePedidosYaOrder,
  parsePedidosYaStatus,
  parseUberWebhook,
  verifyPedidosYaJwt,
  verifyUberSignature,
  MarketplaceProviderError,
} from './providers.js';

declare module 'fastify' {
  interface FastifyRequest {
    marketplaceRawBody?: Buffer;
  }
}
type Auth = { preHandler: (request: FastifyRequest) => Promise<void> };
export function registerMarketplaceRoutes(
  app: FastifyInstance,
  service: MarketplaceService | undefined,
  attention: Auth,
  admin: Auth,
  idParam: (request: FastifyRequest, name?: string) => string,
  pagination: (request: FastifyRequest) => { limit: number; offset: number },
) {
  const markets = () => {
    if (!service) throw new ApiError(503, 'DATABASE_NOT_CONFIGURED', 'Configura PostgreSQL.');
    return service;
  };
  const empty = (request: FastifyRequest) => {
    if (
      request.body !== undefined &&
      (!request.body ||
        typeof request.body !== 'object' ||
        Array.isArray(request.body) ||
        Object.keys(request.body).length)
    )
      throw new ApiError(422, 'VALIDATION_ERROR', 'La operación no recibe campos adicionales.');
  };
  app.get('/marketplaces/status', attention, async () => {
    const current = markets();
    const { uber, pedidosya } = current.config;
    return {
      workerEnabled: current.workerEnabled,
      channels: [
        {
          channel: 'uber_eats',
          environment: uber.environment,
          configured: !!(uber.enabled && uber.clientId && uber.clientSecret && uber.storeId),
        },
        {
          channel: 'pedidosya',
          environment: pedidosya.apiOrigin.includes('.stg.') ? 'sandbox' : 'production',
          configured: !!(
            pedidosya.enabled &&
            pedidosya.webhookSecret &&
            pedidosya.remoteId &&
            pedidosya.username &&
            pedidosya.password
          ),
        },
      ],
      note: 'Configuración no acredita conexión ni activación real. Acuse, aceptación y confirmación interna son acciones separadas.',
    };
  });
  app.get('/marketplaces/events', attention, async (request) => {
    const p = pagination(request);
    return markets().events(p.limit, p.offset);
  });
  app.get('/marketplaces/orders', attention, async (request) => {
    const p = pagination(request);
    return markets().orders(p.limit, p.offset);
  });
  app.get('/marketplaces/mappings', admin, async (request) => {
    const p = pagination(request);
    return markets().mappings(p.limit, p.offset);
  });
  app.post('/marketplaces/mappings', admin, async (request) => {
    const input = marketplaceMappingSchema.safeParse(request.body);
    if (!input.success)
      throw new ApiError(422, 'VALIDATION_ERROR', 'Revisa el vínculo de producto externo.');
    return markets().map(request.actor!, input.data);
  });
  app.post('/marketplaces/events/:id/process', attention, async (request) => {
    empty(request);
    await markets().process(idParam(request));
    return { processed: true };
  });
  app.post('/marketplaces/events/:id/retry', attention, async (request) => {
    empty(request);
    return markets().retryEvent(idParam(request));
  });
  app.post('/marketplaces/orders/:id/import', attention, async (request) => {
    empty(request);
    return markets().retryImport(idParam(request), request.actor!);
  });
  app.get('/marketplaces/orders/:id/commands', attention, async (request) =>
    markets().commands(idParam(request)),
  );
  app.post('/marketplaces/orders/:id/commands', attention, async (request) => {
    const input = marketplaceCommandSchema.safeParse(request.body);
    if (!input.success)
      throw new ApiError(422, 'VALIDATION_ERROR', 'Revisa la acción, clave y motivo.');
    return markets().queueCommand(idParam(request), request.actor!, input.data);
  });
  app.post('/marketplaces/commands/:id/dispatch', attention, async (request) => {
    empty(request);
    return markets().dispatch(idParam(request));
  });
  app.post('/marketplaces/commands/:id/reconcile', admin, async (request) => {
    const input = marketplaceReconciliationSchema.safeParse(request.body);
    if (!input.success)
      throw new ApiError(
        422,
        'VALIDATION_ERROR',
        'Registra el intento, estado verificado y una referencia de evidencia de 10 a 1000 caracteres.',
      );
    return markets().reconcile(idParam(request), request.actor!, input.data);
  });

  void app.register(async (webhook) => {
    webhook.removeContentTypeParser('application/json');
    webhook.addContentTypeParser(
      'application/json',
      { parseAs: 'buffer' },
      (request, body, done) => {
        request.marketplaceRawBody = body as Buffer;
        try {
          done(null, JSON.parse((body as Buffer).toString('utf8')));
        } catch {
          done(new ApiError(400, 'INVALID_JSON', 'El evento no contiene JSON válido.'));
        }
      },
    );
    const providerError = (error: unknown): never => {
      if (error instanceof MarketplaceProviderError)
        throw new ApiError(error.code === 'STORE_MISMATCH' ? 403 : 400, error.code, error.message);
      throw error;
    };
    const pedidosYa = (request: FastifyRequest) => {
      const current = markets();
      const config = current.config.pedidosya;
      if (!config.enabled || !config.webhookSecret || !config.remoteId)
        throw new ApiError(
          503,
          'CHANNEL_NOT_CONFIGURED',
          'Configura la recepción oficial de PedidosYa.',
        );
      if ((request.params as { remoteId: string }).remoteId !== config.remoteId)
        throw new ApiError(403, 'STORE_MISMATCH', 'El evento corresponde a otro local.');
      if (!verifyPedidosYaJwt(request.headers.authorization, config.webhookSecret))
        throw new ApiError(401, 'INVALID_WEBHOOK_SIGNATURE', 'No se pudo autenticar el evento.');
      return {
        current,
        config,
        environment: config.apiOrigin.includes('.stg.')
          ? ('sandbox' as const)
          : ('production' as const),
      };
    };
    webhook.post('/webhooks/uber-eats', { bodyLimit: 512 * 1024 }, async (request, reply) => {
      const current = markets();
      const config = current.config.uber;
      if (!config.enabled || !config.clientSecret || !config.storeId)
        throw new ApiError(
          503,
          'CHANNEL_NOT_CONFIGURED',
          'Configura la recepción oficial de Uber Eats.',
        );
      const signature = request.headers['x-uber-signature'];
      if (
        !request.marketplaceRawBody ||
        typeof signature !== 'string' ||
        !verifyUberSignature(request.marketplaceRawBody, signature, config.clientSecret)
      )
        throw new ApiError(401, 'INVALID_WEBHOOK_SIGNATURE', 'No se pudo autenticar el evento.');
      try {
        const event = parseUberWebhook(request.body, config.storeId);
        if (
          typeof (request.body as { event_type?: unknown }).event_type !== 'string' ||
          !(request.body as { event_type: string }).event_type.startsWith('orders.')
        )
          return reply.code(200).send();
        await current.ingest({ ...event, channel: 'uber_eats', environment: config.environment });
        return reply.code(200).send();
      } catch (error) {
        providerError(error);
      }
    });
    webhook.post(
      '/webhooks/pedidosya/order/:remoteId',
      { bodyLimit: 512 * 1024 },
      async (request, reply) => {
        const { current, config, environment } = pedidosYa(request);
        try {
          const order = normalizePedidosYaOrder(request.body, config.remoteId!, config.currency);
          if (order.providerData?.test === true && environment === 'production')
            throw new ApiError(
              409,
              'ENVIRONMENT_MISMATCH',
              'Un pedido de prueba no puede ingresar como producción.',
            );
          await current.ingest({
            channel: 'pedidosya',
            environment,
            externalEventId: 'order:' + fingerprint(order),
            storeId: order.storeId,
            externalOrderId: order.externalOrderId,
            kind: 'order',
            occurredAt: order.occurredAt,
            order,
          });
          return reply.code(200).send({ remoteResponse: { remoteOrderId: order.externalOrderId } });
        } catch (error) {
          providerError(error);
        }
      },
    );
    webhook.put(
      '/webhooks/pedidosya/remoteId/:remoteId/remoteOrder/:remoteOrderId/posOrderStatus',
      { bodyLimit: 512 * 1024 },
      async (request, reply) => {
        const { current, config, environment } = pedidosYa(request);
        try {
          const event = parsePedidosYaStatus(
            request.body,
            config.remoteId!,
            (request.params as { remoteOrderId: string }).remoteOrderId,
          );
          await current.ingest({ ...event, channel: 'pedidosya', environment });
          return reply.code(200).send();
        } catch (error) {
          providerError(error);
        }
      },
    );
  });
}
