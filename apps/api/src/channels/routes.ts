import { timingSafeEqual } from 'node:crypto';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { ApiError } from '../errors.js';
import { ChannelService } from './service.js';
import {
  normalizeSimulation,
  normalizeWhatsApp,
  verifyWhatsAppSignature,
  ChannelAdapterError,
} from './adapters.js';

declare module 'fastify' {
  interface FastifyRequest {
    channelRawBody?: Buffer;
  }
}
export function registerChannelRoutes(
  app: FastifyInstance,
  service: ChannelService | undefined,
  attention: { preHandler: (request: FastifyRequest) => Promise<void> },
  idParam: (request: FastifyRequest, name?: string) => string,
  pagination: (request: FastifyRequest) => { limit: number; offset: number },
) {
  const channels = () => {
    if (!service) throw new ApiError(503, 'DATABASE_NOT_CONFIGURED', 'Configura PostgreSQL.');
    return service;
  };
  const emptyBody = (request: FastifyRequest) => {
    if (
      request.body !== undefined &&
      (!request.body ||
        typeof request.body !== 'object' ||
        Array.isArray(request.body) ||
        Object.keys(request.body).length)
    )
      throw new ApiError(422, 'VALIDATION_ERROR', 'La operación no recibe campos adicionales.');
  };
  app.get('/channels/status', attention, async () => {
    const config = channels().config;
    return {
      llm: {
        provider: config.llmProvider,
        model: config.llmProvider === 'rules' ? 'offline-rules' : (config.openaiModel ?? null),
        externalConfigured:
          config.llmProvider === 'openai' && !!config.openaiApiKey && !!config.openaiModel,
        dailyCallLimit: config.dailyCallLimit,
        dailyTokenLimit: config.dailyTokenLimit,
      },
      workerEnabled: config.workerEnabled,
      channels: [
        {
          channel: 'whatsapp',
          receptionConfigured:
            config.whatsappEnabled &&
            !!config.whatsappAppSecret &&
            !!config.whatsappVerifyToken &&
            !!config.whatsappPhoneNumberId,
          sendingConfigured:
            config.whatsappSendEnabled &&
            !!config.whatsappAccessToken &&
            !!config.whatsappPhoneNumberId &&
            !!config.whatsappGraphVersion,
        },
        { channel: 'pedidosya', receptionConfigured: false, sendingConfigured: false },
        { channel: 'uber_eats', receptionConfigured: false, sendingConfigured: false },
      ],
      note: 'Configurado no equivale a conexión verificada. Simulaciones y sugerencias no son envíos reales.',
    };
  });
  app.get('/channels/events', attention, async (request) => {
    const page = pagination(request);
    return channels().listEvents(page.limit, page.offset);
  });
  app.get('/channels/usage', attention, async () => channels().usage());
  app.get('/channels/events/:id', attention, async (request) => channels().event(idParam(request)));
  app.post('/channels/simulate', attention, async (request, reply) => {
    try {
      return reply
        .code(202)
        .send(await channels().ingest(normalizeSimulation(request.body), request.actor));
    } catch (error) {
      if (error instanceof ChannelAdapterError) throw new ApiError(422, error.code, error.message);
      throw error;
    }
  });
  app.post('/channels/events/:id/process', attention, async (request) => {
    emptyBody(request);
    return channels().process(idParam(request));
  });
  app.post('/channels/events/:id/retry', attention, async (request) => {
    emptyBody(request);
    return channels().retry(idParam(request));
  });
  app.get('/conversations/:id/outbound', attention, async (request) => {
    const page = pagination(request);
    return channels().outbound(idParam(request), page.limit, page.offset);
  });
  app.post('/channels/outbound/:id/dispatch', attention, async (request) => {
    const body = request.body ?? {};
    if (
      !body ||
      typeof body !== 'object' ||
      Array.isArray(body) ||
      Object.keys(body).some((key) => key !== 'acknowledgeUncertain') ||
      ('acknowledgeUncertain' in body &&
        typeof (body as Record<string, unknown>).acknowledgeUncertain !== 'boolean')
    )
      throw new ApiError(422, 'VALIDATION_ERROR', 'Revisa la autorización del reintento.');
    return channels().dispatch(
      idParam(request),
      (body as { acknowledgeUncertain?: boolean }).acknowledgeUncertain === true,
    );
  });

  // Encapsulation keeps raw-body parsing away from the existing business API.
  void app.register(async (webhook) => {
    webhook.removeContentTypeParser('application/json');
    webhook.addContentTypeParser(
      'application/json',
      { parseAs: 'buffer' },
      (request, body, done) => {
        request.channelRawBody = body as Buffer;
        try {
          done(null, JSON.parse((body as Buffer).toString('utf8')));
        } catch {
          done(new ApiError(400, 'INVALID_JSON', 'El webhook no contiene JSON válido.'));
        }
      },
    );
    const enabled = () => {
      const service = channels();
      const config = service.config;
      if (
        !config.whatsappEnabled ||
        !config.whatsappAppSecret ||
        !config.whatsappVerifyToken ||
        !config.whatsappPhoneNumberId
      )
        throw new ApiError(
          503,
          'CHANNEL_NOT_CONFIGURED',
          'La recepción real de WhatsApp no está configurada.',
        );
      return { service, config };
    };
    webhook.get('/webhooks/whatsapp', async (request, reply) => {
      const { config } = enabled();
      const query = request.query as Record<string, unknown>;
      const received =
        typeof query['hub.verify_token'] === 'string'
          ? Buffer.from(query['hub.verify_token'])
          : Buffer.alloc(0);
      const expected = Buffer.from(config.whatsappVerifyToken!);
      if (
        query['hub.mode'] !== 'subscribe' ||
        received.length !== expected.length ||
        !timingSafeEqual(received, expected) ||
        typeof query['hub.challenge'] !== 'string' ||
        !/^\d{1,100}$/.test(query['hub.challenge'])
      )
        throw new ApiError(401, 'INVALID_WEBHOOK_VERIFICATION', 'Verificación no válida.');
      return reply.type('text/plain').send(query['hub.challenge']);
    });
    webhook.post('/webhooks/whatsapp', async (request) => {
      const { service, config } = enabled();
      const signature = request.headers['x-hub-signature-256'];
      if (
        !request.channelRawBody ||
        typeof signature !== 'string' ||
        !verifyWhatsAppSignature(request.channelRawBody, signature, config.whatsappAppSecret!)
      )
        throw new ApiError(401, 'INVALID_WEBHOOK_SIGNATURE', 'Firma del webhook no válida.');
      try {
        const normalized = normalizeWhatsApp(request.body, config.whatsappPhoneNumberId!);
        for (const event of normalized.events) await service.ingest(event);
        for (const status of normalized.statuses)
          await service.recordProviderStatus(status.providerMessageId, status.status);
        return {
          received: true,
          events: normalized.events.length,
          statuses: normalized.statuses.length,
        };
      } catch (error) {
        if (error instanceof ChannelAdapterError)
          throw new ApiError(422, error.code, error.message);
        throw error;
      }
    });
  });
}
