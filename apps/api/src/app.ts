import { randomUUID } from 'node:crypto';
import Fastify, { type FastifyInstance, type FastifyServerOptions } from 'fastify';
import cors from '@fastify/cors';
import helmet from '@fastify/helmet';
import rateLimit from '@fastify/rate-limit';
import { hasZodFastifySchemaValidationErrors, validatorCompiler, serializerCompiler } from 'fastify-type-provider-zod';
import { getEnv } from './config/index.js';
import databasePlugin, { RequestFinishedError } from './plugins/database.js';
import redisPlugin from './plugins/redis.js';
import queuePlugin from './plugins/queue.js';
import swaggerPlugin from './plugins/swagger.js';
import { closePdfBrowser } from './services/pdf.js';
import { hideFields } from './services/field-access.js';
import { platformRoutes } from './modules/platform/routes.js';
import { platformExchangeRateRoutes } from './modules/platform/exchange-rates.js';
import { platformRateFeedRoutes } from './modules/platform/rate-feed-routes.js';
import { platformCurrencyRoutes } from './modules/platform/currencies.js';
import { organizationRoutes } from './modules/organization/routes.js';
import { identityRoutes } from './modules/identity/routes.js';
import { masterdataRoutes } from './modules/masterdata/routes.js';
import { accountingRoutes } from './modules/accounting/routes.js';
import { auditRoutes } from './modules/audit/routes.js';
import { arApCashRoutes } from './modules/ar-ap-cash/routes.js';
import { salesProcurementInventoryRoutes } from './modules/sales-procurement-inventory/routes.js';
import { assetsTaxPayrollProjectsRoutes } from './modules/assets-tax-payroll-projects/routes.js';
import { consolidationReportingIntegrationsRoutes } from './modules/consolidation-reporting-integrations/routes.js';
import { crmRoutes } from './modules/crm/routes.js';
import { notificationRoutes } from './modules/notifications/routes.js';
import { emailOutboxRoutes } from './modules/notifications/email-outbox.js';
import { attachmentRoutes } from './modules/attachments/routes.js';
import { authenticateToken, noteRoute } from './middleware/auth.js';
import { requireTenantContext } from './middleware/tenant-context.js';
import { databaseRefusal, conflictRefusal, valueTooLargeRefusal } from './utils/database-refusal.js';
import { RequestAnswered } from './middleware/answered.js';
import { RequestValidationError, invalidUuidRefusal, validationIssue } from './utils/request-validation.js';
import { rateLimitKey, rateLimitMax, trustProxySetting } from './utils/rate-limit-key.js';
import { tokenKeys } from './utils/jwt-keys.js';
import {
  BUSINESS_COUNTS_SQL, REPLICATION_SQL, RequestMetrics, businessFamilies, cachedReader, parseRedisInfo, poolFamilies, queueFamilies, redisFamilies,
  renderFamilies, replicationFamilies, routeLabel, scrapeAllowed, withTimeout,
  type BusinessCount, type Family,
} from './services/metrics.js';

export interface BuildAppOptions {
  /** Fastify logger option; defaults to the configured LOG_LEVEL. Tests pass false. */
  logger?: FastifyServerOptions['logger'];
}

/** Database refusals (trigger SQLSTATEs) and the HTTP status each is answered with. */
const DATABASE_REFUSALS: Record<string, number> = { SOD01: 403, SOD02: 409, JST01: 409, JPC01: 409, JDI01: 409, JEI01: 409, JAP01: 409, JIM01: 409, JIM02: 409, JIM03: 409, JIM04: 409, JBL01: 409, JLC01: 400 };

/** Builds the API with all plugins and routes registered, without listening. */
export async function buildApp(options: BuildAppOptions = {}): Promise<FastifyInstance> {
  const env = getEnv();

  const fastify = Fastify({
    logger: options.logger ?? { level: env.LOG_LEVEL },
    // Request ids are UUIDs so they can be stored as the audit correlation id.
    // Client-supplied ids are ignored.
    genReqId: () => randomUUID(),
    requestIdHeader: false,
    // Off unless TRUST_PROXY names the proxies in front (utils/rate-limit-key.ts).
    trustProxy: trustProxySetting(env.TRUST_PROXY),
    // A plugin has this long to start (Fastify's default is 10 s). The queue plugin starts
    // pg-boss and creates its queues; with a busy database, as when many test files start at
    // once, that took longer than 10 s and the app failed to start.
    pluginTimeout: 30_000,
    ajv: {
      customOptions: {
        strict: false,
        coerceTypes: 'array',
      },
    },
  });
  fastify.setValidatorCompiler(validatorCompiler);
  fastify.setSerializerCompiler(serializerCompiler);

  fastify.addHook('onRequest', async (request, reply) => {
    reply.header('x-request-id', request.id);
  });
  // Every route is noted with whether a permission check guards it (middleware/auth.ts).
  fastify.addHook('onRoute', (route) => noteRoute(route));

  // Sensitive fields the reader may not see leave every answer (services/field-access.ts).
  fastify.addHook('preSerialization', (request, _reply, payload, done) => done(null, hideFields(request, payload)));

  // Register plugins
  await fastify.register(databasePlugin);
  await fastify.register(redisPlugin);
  await fastify.register(queuePlugin);
  await fastify.register(swaggerPlugin);
  // The browser that prints PDFs (services/pdf.ts), if one was started.
  fastify.addHook('onClose', closePdfBrowser);

  // Register core middleware
  fastify.decorate('authenticateToken', authenticateToken);
  fastify.decorate('requireTenantContext', requireTenantContext);

  // CORS
  await fastify.register(cors, {
    origin: env.CORS_ORIGIN,
    credentials: true,
    methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
    allowedHeaders: ['Content-Type', 'Authorization', 'Idempotency-Key', 'Accept-Language', 'X-Token-Transport'],
  });

  // Helmet for security headers
  await fastify.register(helmet, {
    contentSecurityPolicy: false, // We'll configure CSP separately if needed
  });

  // Rate limiting
  await fastify.register(rateLimit, {
    max: rateLimitMax(env),
    timeWindow: env.RATE_LIMIT_WINDOW_MS,
    // Per signed-in user; by address only without a valid access token.
    keyGenerator: (request) => rateLimitKey(request, tokenKeys(env), { issuer: env.JWT_ISSUER, audience: env.JWT_AUDIENCE }),
  });

  // Request validation with Zod
  // Health checks
  fastify.get('/health', async () => ({ status: 'healthy', timestamp: new Date().toISOString() }));
  fastify.get('/health/ready', async (request, reply) => {
    try {
      await request.server.pg.query('SELECT 1');
      await request.server.redis.ping();
      return { status: 'ready', checks: { database: true, redis: true, migrations: true } };
    } catch {
      reply.code(503);
      return { status: 'not ready', checks: { database: false, redis: false } };
    }
  });
  fastify.get('/health/startup', async () => ({ status: 'started', timestamp: new Date().toISOString() }));

  // Request rate, errors and duration per route template (services/metrics.ts).
  const requestMetrics = new RequestMetrics();
  // Recorded as the response is sent (onSend), not after it (onResponse): the database plugin's
  // onResponse hook hands the connection back first, and a request must count even if that fails.
  // Synchronous: recording is instant, so there is no reason to hold the write back. (An async hook
  // once let a second answer replace the access checks' 403; see middleware/answered.ts.)
  fastify.addHook('onSend', (request, reply, payload, done) => {
    const route = routeLabel(request.routeOptions?.url);
    if (route !== '/metrics') requestMetrics.record(request.method, route, reply.statusCode, reply.elapsedTime / 1000);
    done(null, payload);
  });

  // Business records by status, counted at most once a minute.
  const businessCounts = cachedReader(async (): Promise<BusinessCount[]> =>
    (await fastify.pg.system.query(BUSINESS_COUNTS_SQL, [])).rows.map((r: Record<string, unknown>) => ({
      kind: String(r['kind']), status: String(r['status']), count: Number(r['count']),
    })), 60_000);

  // Prometheus scrape. With METRICS_TOKEN set, only "Authorization: Bearer <token>" may read it.
  fastify.get('/metrics', async (request, reply) => {
    if (!scrapeAllowed(env.METRICS_TOKEN, request.headers.authorization)) {
      reply.code(401).send({ error: 'A metrics token is required' });
      return;
    }
    const memory = process.memoryUsage();
    const families: Family[] = [
      { name: 'impact_erp_up', help: 'Whether the ERP API process is available.', type: 'gauge', samples: [{ value: 1 }] },
      { name: 'process_uptime_seconds', help: 'Seconds since the API process started.', type: 'gauge', samples: [{ value: Math.round(process.uptime()) }] },
      { name: 'process_resident_memory_bytes', help: 'Resident memory of the API process.', type: 'gauge', samples: [{ value: memory.rss }] },
      { name: 'nodejs_heap_used_bytes', help: 'V8 heap in use.', type: 'gauge', samples: [{ value: memory.heapUsed }] },
      ...requestMetrics.families(),
      ...poolFamilies(fastify.pg.poolStats()),
    ];
    // Queues come from the database: if it can't be read, say so rather than fail the scrape.
    let queuesRead = 1;
    try {
      const { rows } = await fastify.pg.system.query(
        `SELECT name, queued_count, active_count, deferred_count, failed_count, ready_oldest_seconds
           FROM pgboss.queue WHERE name NOT LIKE '\\_\\_pgboss%'`,
        []
      );
      families.push(...queueFamilies(rows.map((r: Record<string, unknown>) => ({
        name: String(r['name']), queued: Number(r['queued_count'] ?? 0), active: Number(r['active_count'] ?? 0),
        deferred: Number(r['deferred_count'] ?? 0), failed: Number(r['failed_count'] ?? 0),
        oldestReadySeconds: r['ready_oldest_seconds'] === null ? null : Number(r['ready_oldest_seconds']),
      }))));
    } catch (error) {
      queuesRead = 0;
      request.log.warn({ err: error }, 'metrics: could not read the job queues');
    }
    let businessRead = 1;
    try {
      families.push(...businessFamilies(await businessCounts()));
    } catch (error) {
      businessRead = 0;
      request.log.warn({ err: error }, 'metrics: could not count the business records');
    }
    // Redis: INFO and a timed PING, each given a second; down or slow reads as redis_up 0.
    try {
      const started = process.hrtime.bigint();
      await withTimeout(fastify.redis.ping(), 1000, 'Redis PING');
      const pingSeconds = Number(process.hrtime.bigint() - started) / 1e9;
      const info = parseRedisInfo(await withTimeout(fastify.redis.info(), 1000, 'Redis INFO'));
      families.push(...redisFamilies(info, pingSeconds));
    } catch (error) {
      families.push(...redisFamilies(null, null));
      request.log.warn({ err: error }, 'metrics: could not read Redis');
    }
    let replicationRead = 1;
    try {
      const row = (await fastify.pg.system.query(REPLICATION_SQL, [])).rows[0] as Record<string, unknown>;
      families.push(...replicationFamilies({
        standby: row['standby'] === true, replicas: Number(row['replicas'] ?? 0),
        maxReplicaLagSeconds: row['max_lag'] === null ? null : Number(row['max_lag']),
        replayDelaySeconds: row['replay_delay'] === null ? null : Number(row['replay_delay']),
      }));
    } catch (error) {
      replicationRead = 0;
      request.log.warn({ err: error }, 'metrics: could not read database replication');
    }
    families.push({ name: 'impact_erp_replication_metrics_up', help: 'Whether database replication could be read for this scrape.', type: 'gauge', samples: [{ value: replicationRead }] });
    families.push({ name: 'impact_erp_business_metrics_up', help: 'Whether the business records could be counted for this scrape.', type: 'gauge', samples: [{ value: businessRead }] });
    families.push({ name: 'impact_erp_queue_metrics_up', help: 'Whether the job queues could be read for this scrape.', type: 'gauge', samples: [{ value: queuesRead }] });
    reply.header('Content-Type', 'text/plain; version=0.0.4; charset=utf-8').send(renderFamilies(families));
  });

  // Error handler. Set before the routes are registered: a plugin keeps the
  // handler in force when it is registered, so one set afterwards never runs.
  fastify.setErrorHandler((error: unknown, request, reply) => {
    // A check already answered the request (middleware/answered.ts): nothing more to send.
    if (error instanceof RequestAnswered) return;
    // The caller went away (or the request was answered) before the handler finished its
    // database work: not a server fault, and usually nobody is left to answer.
    if (error instanceof RequestFinishedError) {
      request.log.info({ url: request.url }, 'request ended before its database work did');
      if (!reply.sent) reply.code(503).send({ error: 'request_ended', message: 'The request ended before its work did.' });
      return;
    }
    // A route's zod schema (validatorCompiler) refused the request: answer as parseRequest does.
    if (hasZodFastifySchemaValidationErrors(error)) {
      const part = (error as { validationContext?: string }).validationContext ?? 'body';
      const invalid = new RequestValidationError(error.validation.map((issue) => validationIssue(
        issue.instancePath.replace(/^\//, '').replace(/\//g, '.') || part,
        issue.keyword, issue.message ?? 'Invalid value', (issue.params ?? {}) as Record<string, unknown>,
      )));
      reply.code(400).send(invalid.reply());
      return;
    }
    // parseRequest: the request did not match its schema.
    if (error instanceof RequestValidationError) {
      reply.code(400).send(error.reply());
      return;
    }
    // Refusals the database raises itself, by SQLSTATE, answered with a code and the
    // values in the message (utils/database-refusal.ts):
    //   SOD01 segregation of duties (migration 20261207130000) — 403
    //   JST01 journal status transition (20261207150000), JPC01 posting to a period that is not open (20261212090000),
    //   JDI01 inactive branch, department, cost or profit centre (20261215160000), JEI01 inactive company (20261215140000),
    //   JAP01 inactive, blocked, out-of-dates or wrong-currency account (20261214210000),
    //   JIM01 changing a posted journal's lines or figures (20261226290000),
    //   JIM02 changing or deleting a posted invoice or its lines (20261226300000),
    //   JIM03 changing a posted receipt or payment (20261226310000),
    //   JIM04 changing a posted credit note, cash transaction (20261226320000), stock movement,
    //   depreciation run or payroll run (20261226330000), JBL01 a posted journal that does not
    //   balance (20261226350000) — 409
    //   JLC01 a journal line naming another company's account or record (20261211120000) — 400
    // Text from the request that Postgres could not read as a uuid (22P02): a client's error.
    const badId = invalidUuidRefusal(error, request.params);
    if (badId) {
      reply.code(400).send(badId.reply());
      return;
    }
    // A value its column cannot hold (22001, 22003): the client's, but worth a look, so a warning.
    const tooLarge = valueTooLargeRefusal(error);
    if (tooLarge) {
      request.log.warn({ err: error }, 'Value refused by the database as too large');
      reply.code(400).send(tooLarge);
      return;
    }
    const conflict = conflictRefusal(error);
    if (conflict) {
      request.log.warn({ err: error }, 'Request refused by a database constraint');
      reply.code(conflict.status).send(conflict.body);
      return;
    }
    const sqlState = typeof error === 'object' && error !== null ? (error as { code?: unknown }).code : undefined;
    if (typeof sqlState === 'string' && sqlState in DATABASE_REFUSALS) {
      reply.code(DATABASE_REFUSALS[sqlState]!).send(databaseRefusal(sqlState, String((error as { message?: unknown }).message)));
      return;
    }
    const statusCode =
      typeof error === 'object' && error !== null && 'statusCode' in error
        ? Number(error.statusCode) || 500
        : 500;
    if (statusCode >= 500) request.log.error(error);
    else request.log.info({ err: error }, 'Request rejected');
    const message =
      statusCode === 500
        ? 'Internal server error'
        : typeof error === 'object' && error !== null && 'message' in error
          ? String(error.message)
          : 'Request failed';
    reply.code(statusCode).send({ error: message });
  });

  // Register routes
  await fastify.register(platformRoutes, { prefix: '/api/v1/platform' });
  await fastify.register(platformExchangeRateRoutes, { prefix: '/api/v1/platform/exchange-rates' });
  await fastify.register(platformRateFeedRoutes, { prefix: '/api/v1/platform/exchange-rate-feed' });
  await fastify.register(platformCurrencyRoutes, { prefix: '/api/v1/platform/currencies' });
  await fastify.register(organizationRoutes, { prefix: '/api/v1' });
  await fastify.register(identityRoutes, { prefix: '/api/v1' });
  await fastify.register(masterdataRoutes, { prefix: '/api/v1' });
  await fastify.register(accountingRoutes, { prefix: '/api/v1' });
  await fastify.register(auditRoutes, { prefix: '/api/v1/audit' });
  await fastify.register(arApCashRoutes, { prefix: '/api/v1' });
  await fastify.register(salesProcurementInventoryRoutes, { prefix: '/api/v1' });
  await fastify.register(assetsTaxPayrollProjectsRoutes, { prefix: '/api/v1' });
  await fastify.register(consolidationReportingIntegrationsRoutes, { prefix: '/api/v1' });
  await fastify.register(crmRoutes, { prefix: '/api/v1' });
  await fastify.register(notificationRoutes, { prefix: '/api/v1' });
  await fastify.register(emailOutboxRoutes, { prefix: '/api/v1' });
  await fastify.register(attachmentRoutes, { prefix: '/api/v1' });

  // 404 handler
  fastify.setNotFoundHandler((request, reply) => {
    reply.code(404).send({ error: 'Not found', path: request.url });
  });


  return fastify;
}
