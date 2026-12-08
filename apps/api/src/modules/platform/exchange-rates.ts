import { FastifyInstance } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { Decimal } from 'decimal.js';
import { requirePermission } from '../../middleware/auth.js';
import { requireCurrentAccess } from '../../middleware/tenant-context.js';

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
  rate: z.number().positive(),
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

const ErrorSchema = z.object({ error: z.string() });
const Problem = z.object({ index: z.number().int(), error: z.string() });

const COLUMNS = 'id, from_currency, to_currency, rate_type, rate, effective_at, source, source_reference, is_official, created_at';
const rateOut = (r: any) => ({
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

/** The stored value of a rate (NUMERIC(19,8)), for comparing a reloaded row with the one on file. */
const stored = (rate: number | string) => new Decimal(rate).toDecimalPlaces(8, Decimal.ROUND_HALF_UP).toFixed(8);
const key = (r: { fromCurrency: string; toCurrency: string; rateType: string; effectiveAt: string }) =>
  `${r.fromCurrency}/${r.toCurrency}/${r.rateType}/${new Date(r.effectiveAt).toISOString()}`;

class Refused extends Error {
  constructor(readonly status: number, readonly body: Record<string, unknown>) {
    super(String(body['error']));
  }
}

export async function platformExchangeRateRoutes(app: FastifyInstance) {
  const fastify = app.withTypeProvider<ZodTypeProvider>();
  // As every platform route: the platform_operator role as held now (not the token's copy).
  fastify.addHook('preHandler', async (request, reply) => {
    await fastify.authenticateToken(request, reply);
    await requireCurrentAccess(request, reply);
    if (!(request as any).user.roles.includes('platform_operator')) {
      reply.code(403).send({ error: 'Platform operator access required' });
      throw new Error('Forbidden');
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
        400: z.object({ error: z.string(), problems: z.array(Problem) }),
        409: z.object({ error: z.string(), problems: z.array(Problem) }),
      },
      tags: ['Platform'],
      security: [{ bearerAuth: [] }],
    },
    preHandler: [requirePermission('platform.exchangerate.manage')],
  }, async (request: any, reply: any) => {
    const { rates, source, sourceReference, isOfficial } = request.body as z.infer<typeof LoadSchema>;

    // Checks that need no database: a pair of two currencies, each rate once in the load.
    const problems: Array<{ index: number; error: string }> = [];
    const seen = new Map<string, number>();
    rates.forEach((r, index) => {
      if (r.fromCurrency === r.toCurrency) problems.push({ index, error: 'A rate is between two different currencies' });
      const k = key(r);
      if (seen.has(k)) problems.push({ index, error: `The same rate as row ${seen.get(k)! + 1} of this load` });
      else seen.set(k, index);
    });
    const codes = [...new Set(rates.flatMap((r) => [r.fromCurrency, r.toCurrency]))];
    const active = new Set((await fastify.pg.system.query(
      'SELECT code FROM currency WHERE code = ANY($1::text[]) AND is_active', [codes]
    )).rows.map((c: any) => c.code.trim()));
    rates.forEach((r, index) => {
      const missing = [r.fromCurrency, r.toCurrency].filter((c) => !active.has(c));
      if (missing.length > 0) problems.push({ index, error: `Not an active currency: ${[...new Set(missing)].join(', ')}` });
    });
    if (problems.length > 0) {
      reply.code(400).send({ error: `${problems.length} row(s) cannot be loaded; nothing was loaded`, problems: sortProblems(problems) });
      return;
    }

    try {
      const outcome = await fastify.pg.system.transaction(async (client) => {
        const created: any[] = [];
        let unchanged = 0;
        const conflicts: Array<{ index: number; error: string }> = [];
        for (const [index, r] of rates.entries()) {
          const inserted = await client.query(
            `INSERT INTO exchange_rate (tenant_id, from_currency, to_currency, rate_type, rate, effective_at, source, source_reference, is_official, created_by, created_at)
             VALUES (NULL, $1, $2, $3, $4, $5, $6, $7, $8, $9, NOW())
             ON CONFLICT ON CONSTRAINT exchange_rate_unique_per_owner DO NOTHING
             RETURNING ${COLUMNS}`,
            [r.fromCurrency, r.toCurrency, r.rateType, r.rate, r.effectiveAt, source, sourceReference || null, isOfficial, request.user.userId]
          );
          if (inserted.rows.length > 0) {
            created.push(inserted.rows[0]);
            continue;
          }
          const existing = (await client.query(
            `SELECT rate::text AS rate FROM exchange_rate
             WHERE tenant_id IS NULL AND from_currency = $1 AND to_currency = $2 AND rate_type = $3 AND effective_at = $4`,
            [r.fromCurrency, r.toCurrency, r.rateType, r.effectiveAt]
          )).rows[0];
          if (existing && stored(existing.rate) === stored(r.rate)) {
            unchanged += 1;
          } else {
            conflicts.push({
              index,
              error: `A shared ${r.rateType} rate ${r.fromCurrency}/${r.toCurrency} at ${new Date(r.effectiveAt).toISOString()} `
                + `is already ${Number(existing?.rate)}, not ${r.rate}`,
            });
          }
        }
        if (conflicts.length > 0) {
          throw new Refused(409, { error: `${conflicts.length} rate(s) differ from the shared rates on file; nothing was loaded`, problems: conflicts });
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
  }, async (request: any, reply: any) => {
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
  }, async (request: any, reply: any) => {
    const { id } = request.params;
    const outcome = await fastify.pg.system.transaction(async (client) => {
      const found = await client.query('SELECT id FROM exchange_rate WHERE id = $1 AND tenant_id IS NULL FOR UPDATE', [id]);
      if (found.rows.length === 0) return 'missing';
      const used = await client.query('SELECT 1 FROM fx_revaluation_line WHERE exchange_rate_id = $1 LIMIT 1', [id]);
      if (used.rows.length > 0) return 'used';
      await client.query('DELETE FROM exchange_rate WHERE id = $1', [id]);
      return 'deleted';
    });
    if (outcome === 'missing') {
      reply.code(404).send({ error: 'Shared exchange rate not found' });
      return;
    }
    if (outcome === 'used') {
      reply.code(409).send({ error: "A company's FX revaluation used this rate: it is kept as the record of that revaluation" });
      return;
    }
    reply.code(204).send(null);
  });
}

function sortProblems(problems: Array<{ index: number; error: string }>) {
  return [...problems].sort((a, b) => a.index - b.index);
}
