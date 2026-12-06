import Fastify, { FastifyRequest, FastifyReply } from 'fastify';
import { getEnv } from './config/index.js';
import databasePlugin from './plugins/database.js';
import redisPlugin from './plugins/redis.js';
import queuePlugin from './plugins/queue.js';
import swaggerPlugin from './plugins/swagger.js';
import { platformRoutes } from './modules/platform/routes.js';
import { organizationRoutes } from './modules/organization/routes.js';
import { identityRoutes } from './modules/identity/routes.js';
import { masterdataRoutes } from './modules/masterdata/routes.js';
import { accountingRoutes } from './modules/accounting/routes.js';
import { auditRoutes } from './modules/audit/routes.js';
import { authenticateToken } from './middleware/auth.js';
import { requireTenantContext } from './middleware/tenant-context.js';

async function main() {
  const env = getEnv();

  const fastify = Fastify({
    logger: {
      level: env.LOG_LEVEL,
      transport: env.NODE_ENV === 'development' ? {
        target: 'pino-pretty',
        options: { colorize: true, translateTime: 'HH:MM:ss Z', ignore: 'pid,hostname' },
      } : undefined,
    },
    ajv: {
      customOptions: {
        strict: false,
        coerceTypes: 'array',
      },
    },
  });

  // Register plugins
  await fastify.register(databasePlugin);
  await fastify.register(redisPlugin);
  await fastify.register(queuePlugin);
  await fastify.register(swaggerPlugin);

  // Register core middleware
  fastify.decorate('authenticateToken', authenticateToken);
  fastify.decorate('requireTenantContext', requireTenantContext);

  // CORS
  await fastify.register(import('@fastify/cors'), {
    origin: env.CORS_ORIGIN,
    credentials: true,
    methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
    allowedHeaders: ['Content-Type', 'Authorization', 'Idempotency-Key', 'Accept-Language'],
  });

  // Helmet for security headers
  await fastify.register(import('@fastify/helmet'), {
    contentSecurityPolicy: false, // We'll configure CSP separately if needed
  });

  // Rate limiting
  await fastify.register(import('@fastify/rate-limit'), {
    max: env.RATE_LIMIT_MAX,
    timeWindow: env.RATE_LIMIT_WINDOW_MS,
  });

  // Request validation with Zod
  await fastify.register(import('fastify-type-provider-zod'));

  // Health checks
  fastify.get('/health', async () => ({ status: 'healthy', timestamp: new Date().toISOString() }));
  fastify.get('/health/ready', async (request: FastifyRequest, reply: FastifyReply) => {
    try {
      await request.server.pg.query('SELECT 1');
      await request.server.redis.ping();
      return { status: 'ready', checks: { database: true, redis: true, migrations: true } };
    } catch (error) {
      reply.code(503);
      return { status: 'not ready', checks: { database: false, redis: false } };
    }
  });
  fastify.get('/health/startup', async () => ({ status: 'started', timestamp: new Date().toISOString() }));

  // Metrics endpoint
  fastify.get('/metrics', async () => {
    // TODO: Implement Prometheus metrics
    return '# Metrics not yet implemented\n';
  });

  // Register routes
  await fastify.register(platformRoutes, { prefix: '/api/v1/platform' });
  await fastify.register(organizationRoutes, { prefix: '/api/v1' });
  await fastify.register(identityRoutes, { prefix: '/api/v1' });
  await fastify.register(masterdataRoutes, { prefix: '/api/v1' });
  await fastify.register(accountingRoutes, { prefix: '/api/v1' });
  await fastify.register(auditRoutes, { prefix: '/api/v1' });

  // 404 handler
  fastify.setNotFoundHandler((request, reply) => {
    reply.code(404).send({ error: 'Not found', path: request.url });
  });

  // Error handler
  fastify.setErrorHandler((error, request, reply) => {
    request.log.error(error);
    const statusCode = error.statusCode || 500;
    const message = statusCode === 500 ? 'Internal server error' : error.message;
    reply.code(statusCode).send({ error: message });
  });

  try {
    await fastify.listen({ port: env.PORT, host: env.HOST });
    fastify.log.info(`🚀 Server listening on ${env.HOST}:${env.PORT}`);
    if (env.SWAGGER_ENABLED) {
      fastify.log.info(`📚 Swagger documentation available at http://${env.HOST}:${env.PORT}/docs`);
    }
  } catch (err) {
    fastify.log.error(err);
    process.exit(1);
  }
}

main().catch((err) => {
  console.error('Failed to start server:', err);
  process.exit(1);
});