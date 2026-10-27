import Fastify from 'fastify';

export interface AppOptions {
  checkDatabase?: () => Promise<void>;
  logger?: boolean;
}

export function createApp(options: AppOptions = {}) {
  const app = Fastify({ logger: options.logger ?? false, bodyLimit: 64 * 1024 });

  app.get('/health', async () => ({
    status: 'ok',
    service: 'copiloto-api',
    version: '0.1.0',
    scope: 'scaffold',
  }));

  app.get('/ready', async (_request, reply) => {
    if (!options.checkDatabase) {
      return reply.code(503).send({ status: 'not_ready', database: 'not_configured' });
    }
    try {
      await options.checkDatabase();
      return { status: 'ready', database: 'connected' };
    } catch (error) {
      app.log.error({ err: error }, 'Database readiness check failed');
      return reply.code(503).send({ status: 'not_ready', database: 'unavailable' });
    }
  });

  return app;
}
