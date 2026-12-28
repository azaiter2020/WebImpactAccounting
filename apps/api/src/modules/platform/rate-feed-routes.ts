import { RequestAnswered } from '../../middleware/answered.js';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { refusal, RefusalSchema } from '../../utils/refusal.js';
import { requirePermission } from '../../middleware/auth.js';
import { requireCurrentAccess } from '../../middleware/tenant-context.js';
import { orEmptyBody, isoDate } from '../../utils/request-validation.js';
import {
  FEED_RATE_TYPES, FEED_RUN_COLUMNS, NEVER_FROM_FEED, configuredRateProvider, registeredRateProviders, runRateFeed,
} from './rate-feed.js';
import { businessToday } from '../../utils/business-day.js';

/** When the scheduled feed runs (plugins/queue.ts): weekdays, 18:00 UTC, for that day's rates. */
export const RATE_FEED_SCHEDULE = '0 18 * * 1-5';

const RunSchema = z.object({ rateDate: isoDate.optional() });

/** A feed run as recorded (FEED_RUN_COLUMNS). Loose: extra fields pass through. */
const FeedRunOut = z.object({
  id: z.string(), provider: z.string(), rate_date: z.string(), status: z.string(), rates_created: z.number().int().nullable(), rates_unchanged: z.number().int().nullable(),
  skipped_currencies: z.unknown(), error: z.string().nullable(), source_reference: z.string().nullable(), requested_by: z.string().nullable(),
  started_at: z.union([z.string(), z.date()]), finished_at: z.union([z.string(), z.date()]).nullable(),
}).loose();
const FeedOut = z.object({
  provider: z.object({ name: z.string(), source: z.string(), isOfficial: z.boolean() }).loose().nullable(), problem: z.string().nullable(),
  availableProviders: z.array(z.unknown()), rateTypes: z.array(z.string()), neverFromFeed: z.array(z.object({ currency: z.string(), reason: z.string() }).loose()),
  schedule: z.string(), runs: z.array(FeedRunOut),
}).loose();

/** The configured provider's name, read when asked so a change of setting needs no code. */
export const feedSetting = () => process.env['EXCHANGE_RATE_FEED_PROVIDER'];

/** /api/v1/platform/exchange-rate-feed: the feed's setup and runs, and running it now. Platform operators only. */
export async function platformRateFeedRoutes(fastify: FastifyInstance) {
  fastify.addHook('preHandler', async (request: any, reply: any) => {
    await fastify.authenticateToken(request, reply);
    await requireCurrentAccess(request, reply);
    if (!request.user.roles.includes('platform_operator')) {
      reply.code(403).send(refusal('platform_operator_required', 'Platform operator access required'));
      throw new RequestAnswered('Forbidden');
    }
  });

  function provider() {
    try {
      return { provider: configuredRateProvider(feedSetting()) };
    } catch (error) {
      return { problem: (error as Error).message };
    }
  }

  fastify.get('/', { schema: { response: { 200: FeedOut } }, preHandler: [requirePermission('platform.exchangerate.manage')] }, async () => {
    const { provider: configured, problem } = provider();
    const runs = await fastify.pg.system.query(`SELECT ${FEED_RUN_COLUMNS} FROM exchange_rate_feed_run ORDER BY started_at DESC LIMIT 30`);
    return {
      provider: configured ? { name: configured.name, source: configured.source, isOfficial: configured.isOfficial } : null,
      /** A setting that names no registered provider. */
      problem: problem ?? null,
      availableProviders: registeredRateProviders(),
      rateTypes: FEED_RATE_TYPES,
      neverFromFeed: Object.entries(NEVER_FROM_FEED).map(([currency, reason]) => ({ currency, reason })),
      schedule: RATE_FEED_SCHEDULE,
      runs: runs.rows,
    };
  });

  // Runs the feed now (by default for today, UTC). Recorded as the operator's run.
  fastify.post('/runs', { schema: { body: orEmptyBody(RunSchema), response: { 201: FeedRunOut, 409: RefusalSchema } }, preHandler: [requirePermission('platform.exchangerate.manage')] }, async (request: any, reply: any) => {
    const body = (request.body as z.output<typeof RunSchema>);
    const { provider: configured, problem } = provider();
    if (!configured) {
      return reply.code(409).send(problem
        ? refusal('rate_feed_misconfigured', problem)
        : refusal('rate_feed_not_set_up', 'No exchange-rate source is set up: the feed has nothing to ask (EXCHANGE_RATE_FEED_PROVIDER)'));
    }
    const run = await runRateFeed(fastify.pg.system, configured, {
      rateDate: body.rateDate ?? businessToday(), requestedBy: request.user.userId,
    });
    reply.code(201).send(run);
  });
}
