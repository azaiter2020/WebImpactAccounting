import { RequestAnswered } from '../../middleware/answered.js';
import { FastifyInstance } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { RefusalSchema, refusal } from '../../utils/refusal.js';
import { RATE_USED_SQL } from '../masterdata/rate-usage.js';
import { insertSharedRates, sharedRateProblems } from './shared-rates.js';
import { requirePermission } from '../../middleware/auth.js';
import { requireCurrentAccess } from '../../middleware/tenant-context.js';
import { RATE_LIMIT, SMALLEST_RATE } from '../../utils/decimal.js';

/**
 * The shared exchange rates (exchange_rate.tenant_id NULL): market data every
 * company reads and none can change (migration 20261208200000). Platform
 * operators load them here, a file or feed at a time, on the owner connection:
 * the app role cannot write a row without a tenant.
 */

const RATE_TYPES = ['SPOT', 'CLOSING', 'AVERAGE', 'AGREED', 'HISTORICAL'] as const;
const SOURCES = ['CENTRAL_BANK', 'PROVIDER', 'MANUAL', 'CALCULATED'] as const;
const MAX_RATES = 1000;

const RateRow = z.object({
  fromCurrency: z.string().length(3).toUpperCase(),
  toCurrency: z.string().length(3).toUpperCase(),
  rateType: z.enum(RATE_TYPES),
  rate: z.number().min(SMALLEST_RATE).lt(RATE_LIMIT),
  effectiveAt: z.string().datetime(),
});

const LoadSchema = z.object({
  rates: z.array(RateRow).min(1).max(MAX_RATES),
  source: z.enum(SOURCES),
  /** Where the rates come from: the bulletin, file or feed run. */
  sourceReference: z.string().trim().max(500).optional(),
  isOfficial: z.boolean().default(false),
});

const SharedRate = z.object({
  id: z.guid(),
  fromCurrency: z.string(),
  toCurrency: z.string(),
  rateType: z.string(),
  rate: z.number(),
  effectiveAt: z.string(),
  source: z.string(),
  sourceReference: z.string().nullable(),
  isOfficial: z.boolean(),
  createdAt: z.string(),
});

const ErrorSchema = RefusalSchema;
const Problem = z.object({ index: z.number().int(), error: z.string() });

const COLUMNS = 'id, from_currency, to_currency, rate_type, rate, effective_at, source, source_reference, is_official, created_at';
type RateRow = {
  id: string; from_currency: string; to_currency: string; rate_type: string; rate: string; effective_at: Date | string;
  source: string; source_reference: string | null; is_official: boolean; created_at: Date | string;
};
const rateOut = (r: RateRow) => ({
  id: r.id,
  fromCurrency: r.from_currency.trim(),
  toCurrency: r.to_currency.trim(),
  rateType: r.rate_type,
  rate: Number(r.rate),
  effectiveAt: new Date(r.effective_at).toISOString(),
  source: r.source,
  sourceReference: r.source_reference,
  isOfficial: r.is_official,
  createdAt: new Date(r.created_at).toISOString(),
});

class Refused extends Error {
  constructor(readonly status: 409, readonly body: z.infer<typeof RefusalSchema> & { problems: z.infer<typeof Problem>[] }) {
    super(body.error);
  }
}

export async function platformExchangeRateRoutes(app: FastifyInstance) {
  const fastify = app.withTypeProvider<ZodTypeProvider>();
  // As every platform route: the platform_operator role as held now (not the token's copy).
  fastify.addHook('preHandler', async (request, reply) => {
    await fastify.authenticateToken(request, reply);
    await requireCurrentAccess(request, reply);
    if (!request.user!.roles.includes('platform_operator')) {
      reply.code(403).send(refusal('platform_operator_required', 'Platform operator access required'));
      throw new RequestAnswered('Forbidden');
    }
  });

  /**
   * Loads shared rates, all or none. A rate already on file with the same value
   * is left as it is, so a file or feed can be loaded again; one on file with a
   * different value is refused (409): a published rate is corrected by deleting
   * it (if nothing used it) and loading again, not overwritten.
   */
  fastify.post('/', {
    schema: {
      body: LoadSchema,
      response: {
        201: z.object({ created: z.number().int(), unchanged: z.number().int(), rates: z.array(SharedRate) }),
        // A request that fails the body schema gets the validation reply, with no problems.
        400: RefusalSchema.extend({ problems: z.array(Problem).optional() }),
        409: RefusalSchema.extend({ problems: z.array(Problem) }),
      },
      tags: ['Platform'],
      security: [{ bearerAuth: [] }],
    },
    preHandler: [requirePermission('platform.exchangerate.manage')],
  }, async (request, reply) => {
    const { rates, source, sourceReference, isOfficial } = request.body as z.infer<typeof LoadSchema>;

    const problems = await sharedRateProblems(fastify.pg.system, rates);
    if (problems.length > 0) {
      reply.code(400).send({ ...refusal('shared_rates_rows_invalid', `${problems.length} row(s) cannot be loaded; nothing was loaded`, { count: problems.length }), problems });
      return;
    }

    try {
      const outcome = await fastify.pg.system.transaction(async (client) => {
        const { created, unchanged, conflicts } = await insertSharedRates(client, rates, {
          source, sourceReference: sourceReference || null, isOfficial, createdBy: request.user!.userId,
        });
        if (conflicts.length > 0) {
          throw new Refused(409, { ...refusal('shared_rates_conflict', `${conflicts.length} rate(s) differ from the shared rates on file; nothing was loaded`, { count: conflicts.length }), problems: conflicts });
        }
        return { created, unchanged };
      });
      reply.code(201).send({ created: outcome.created.length, unchanged: outcome.unchanged, rates: outcome.created.map(rateOut) });
    } catch (error) {
      if (error instanceof Refused) {
        reply.code(error.status).send(error.body);
        return;
      }
      throw error;
    }
  });

  fastify.get('/', {
    schema: {
      querystring: z.object({
        fromCurrency: z.string().length(3).toUpperCase().optional(),
        toCurrency: z.string().length(3).toUpperCase().optional(),
        rateType: z.enum(RATE_TYPES).optional(),
        limit: z.coerce.number().int().min(1).max(100).default(50),
        cursor: z.guid().optional(),
      }),
      response: { 200: z.object({ rates: z.array(SharedRate), nextCursor: z.guid().nullable() }) },
      tags: ['Platform'],
      security: [{ bearerAuth: [] }],
    },
    preHandler: [requirePermission('platform.exchangerate.manage')],
  }, async (request, reply) => {
    const { fromCurrency, toCurrency, rateType, limit, cursor } = request.query;
    const params: unknown[] = [];
    let sql = `SELECT ${COLUMNS} FROM exchange_rate WHERE tenant_id IS NULL`;
    const where = (clause: string, value: unknown) => {
      params.push(value);
      sql += ` AND ${clause.replace('?', `$${params.length}`)}`;
    };
    if (fromCurrency) where('from_currency = ?', fromCurrency);
    if (toCurrency) where('to_currency = ?', toCurrency);
    if (rateType) where('rate_type = ?', rateType);
    if (cursor) where('(effective_at, id) < (SELECT c.effective_at, c.id FROM exchange_rate c WHERE c.id = ?)', cursor);
    params.push(limit + 1);
    sql += ` ORDER BY effective_at DESC, id DESC LIMIT $${params.length}`;
    const rows = (await fastify.pg.system.query(sql, params)).rows;
    const page = rows.slice(0, limit);
    reply.send({ rates: page.map(rateOut), nextCursor: rows.length > limit ? page[page.length - 1].id : null });
  });

  // Deletes a shared rate loaded by mistake, unless a company's revaluation used it.
  fastify.delete('/:id', {
    schema: {
      params: z.object({ id: z.guid() }),
      response: { 204: z.null(), 404: ErrorSchema, 409: ErrorSchema },
      tags: ['Platform'],
      security: [{ bearerAuth: [] }],
    },
    preHandler: [requirePermission('platform.exchangerate.manage')],
  }, async (request, reply) => {
    const { id } = request.params;
    const outcome = await fastify.pg.system.transaction(async (client) => {
      const found = await client.query('SELECT id FROM exchange_rate WHERE id = $1 AND tenant_id IS NULL FOR UPDATE', [id]);
      if (found.rows.length === 0) return 'missing';
      const used = await client.query(RATE_USED_SQL, [id]);
      if (used.rows.length > 0) return 'used';
      await client.query('DELETE FROM exchange_rate WHERE id = $1', [id]);
      return 'deleted';
    });
    if (outcome === 'missing') {
      reply.code(404).send(refusal('shared_rate_not_found', 'Shared exchange rate not found'));
      return;
    }
    if (outcome === 'used') {
      reply.code(409).send(refusal('shared_rate_used', "A company's FX revaluation or document used this rate: it is kept as their record"));
      return;
    }
    reply.code(204).send(null);
  });
}
