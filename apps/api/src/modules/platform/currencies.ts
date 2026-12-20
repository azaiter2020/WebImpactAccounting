import { RequestAnswered } from '../../middleware/answered.js';
import { FastifyInstance } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { RefusalSchema, refusal } from '../../utils/refusal.js';
import { requirePermission } from '../../middleware/auth.js';
import { requireCurrentAccess } from '../../middleware/tenant-context.js';

/**
 * The currency catalogue every company reads (migration 20261208220000). Only
 * platform operators maintain it, on the owner connection: the app role cannot
 * write to it. Companies choose from it the currencies they use (/currencies).
 * A currency is never deleted (journals, rates and accounts reference its code);
 * it is deactivated, which takes it out of every company's choice.
 */

const Code = z.string().regex(/^[A-Za-z]{3}$/, 'A three-letter code, such as EUR').transform((c) => c.toUpperCase());

const CreateSchema = z.object({
  code: Code,
  nameEn: z.string().trim().min(1).max(100),
  nameAr: z.string().trim().max(100).optional(),
  symbol: z.string().trim().max(10).optional(),
  minorUnits: z.number().int().min(0).max(6).default(2),
  precision: z.number().int().min(2).max(10).default(4),
  isActive: z.boolean().default(true),
});

const UpdateSchema = z.object({
  nameEn: z.string().trim().min(1).max(100).optional(),
  nameAr: z.string().trim().max(100).nullable().optional(),
  symbol: z.string().trim().max(10).nullable().optional(),
  minorUnits: z.number().int().min(0).max(6).optional(),
  precision: z.number().int().min(2).max(10).optional(),
  isActive: z.boolean().optional(),
});

const CatalogueCurrency = z.object({
  code: z.string(),
  nameEn: z.string(),
  nameAr: z.string().nullable(),
  symbol: z.string().nullable(),
  minorUnits: z.number(),
  precision: z.number(),
  isActive: z.boolean(),
  /** How many companies use it (chose it, or it is an entity's base currency). */
  companies: z.number().int(),
  /** How many legal entities have it as their base currency (it then stays active). */
  entities: z.number().int(),
});

const ErrorSchema = RefusalSchema;

const SELECT = `
  SELECT c.code, c.name_en, c.name_ar, c.symbol, c.minor_units, c.precision, c.is_active,
         (SELECT count(*) FROM (
            SELECT tenant_id FROM tenant_currency WHERE currency_code = c.code
            UNION SELECT tenant_id FROM legal_entity WHERE base_currency = c.code) users)::int AS companies,
         (SELECT count(*) FROM legal_entity WHERE base_currency = c.code)::int AS entities
  FROM currency c`;
type CurrencyRow = {
  code: string; name_en: string; name_ar: string | null; symbol: string | null; minor_units: number; precision: number;
  is_active: boolean; companies: number; entities: number;
};
const out = (c: CurrencyRow) => ({
  code: c.code.trim(),
  nameEn: c.name_en,
  nameAr: c.name_ar,
  symbol: c.symbol,
  minorUnits: c.minor_units,
  precision: c.precision,
  isActive: c.is_active,
  companies: c.companies,
  entities: c.entities,
});

export async function platformCurrencyRoutes(app: FastifyInstance) {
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

  // The whole catalogue, inactive currencies included.
  fastify.get('/', {
    schema: {
      response: { 200: z.object({ currencies: z.array(CatalogueCurrency) }) },
      tags: ['Platform'],
      security: [{ bearerAuth: [] }],
    },
    preHandler: [requirePermission('platform.currency.manage')],
  }, async (_request, reply) => {
    reply.send({ currencies: (await fastify.pg.system.query(`${SELECT} ORDER BY c.code`)).rows.map(out) });
  });

  fastify.post('/', {
    schema: {
      body: CreateSchema,
      response: { 201: CatalogueCurrency, 409: ErrorSchema },
      tags: ['Platform'],
      security: [{ bearerAuth: [] }],
    },
    preHandler: [requirePermission('platform.currency.manage')],
  }, async (request, reply) => {
    const { code, nameEn, nameAr, symbol, minorUnits, precision, isActive } = request.body as z.infer<typeof CreateSchema>;
    const created = await fastify.pg.system.transaction(async (client) => {
      const inserted = await client.query(
        `INSERT INTO currency (code, name_en, name_ar, symbol, minor_units, precision, is_active, is_base, created_at, updated_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, false, NOW(), NOW())
         ON CONFLICT (code) DO NOTHING RETURNING code`,
        [code, nameEn, nameAr || null, symbol || null, minorUnits, precision, isActive]
      );
      if (inserted.rows.length === 0) return null;
      return (await client.query(`${SELECT} WHERE c.code = $1`, [code])).rows[0];
    });
    if (!created) {
      reply.code(409).send(refusal('currency_in_catalogue', `${code} is already in the catalogue`, { currency: code }));
      return;
    }
    reply.code(201).send(out(created));
  });

  /**
   * Changes a currency's names, symbol, decimals or whether it is active.
   * Deactivating takes it out of every company's choice, so a currency that is
   * an entity's base currency stays active; its decimals stay as they are once
   * a company uses it (amounts and revaluation rounding were made with them).
   */
  fastify.patch('/:code', {
    schema: {
      params: z.object({ code: Code }),
      body: UpdateSchema,
      response: { 200: CatalogueCurrency, 400: ErrorSchema, 404: ErrorSchema, 409: ErrorSchema },
      tags: ['Platform'],
      security: [{ bearerAuth: [] }],
    },
    preHandler: [requirePermission('platform.currency.manage')],
  }, async (request, reply) => {
    const { code } = request.params;
    const body = request.body as z.infer<typeof UpdateSchema>;
    const fields: Array<[string, unknown]> = [];
    if (body.nameEn !== undefined) fields.push(['name_en', body.nameEn]);
    if (body.nameAr !== undefined) fields.push(['name_ar', body.nameAr || null]);
    if (body.symbol !== undefined) fields.push(['symbol', body.symbol || null]);
    if (body.minorUnits !== undefined) fields.push(['minor_units', body.minorUnits]);
    if (body.precision !== undefined) fields.push(['precision', body.precision]);
    if (body.isActive !== undefined) fields.push(['is_active', body.isActive]);
    if (fields.length === 0) {
      reply.code(400).send(refusal('no_fields_to_update', 'Nothing to change'));
      return;
    }

    const outcome = await fastify.pg.system.transaction(async (client) => {
      const current = (await client.query(`${SELECT} WHERE c.code = $1 FOR UPDATE OF c`, [code])).rows[0];
      if (!current) return { status: 404, refused: refusal('currency_not_found', 'Currency not found') } as const;
      if (body.isActive === false && current.is_active) {
        const base = await client.query('SELECT 1 FROM legal_entity WHERE base_currency = $1 LIMIT 1', [code]);
        if (base.rows.length > 0) return { status: 409, refused: refusal('currency_is_base', `${code} is the base currency of a legal entity: it stays active`, { currency: code }) } as const;
      }
      const decimalsChange = (body.minorUnits !== undefined && body.minorUnits !== current.minor_units)
        || (body.precision !== undefined && body.precision !== current.precision);
      if (decimalsChange && current.companies > 0) {
        return { status: 409, refused: refusal('currency_decimals_fixed', `${code} is in use by ${current.companies} company(ies): its decimals stay as they are`, { currency: code, companies: Number(current.companies) }) } as const;
      }
      const sets = fields.map(([column], i) => `${column} = $${i + 2}`);
      await client.query(`UPDATE currency SET ${sets.join(', ')}, updated_at = NOW() WHERE code = $1`, [code, ...fields.map(([, v]) => v)]);
      return { status: 200, row: (await client.query(`${SELECT} WHERE c.code = $1`, [code])).rows[0] } as const;
    });
    if (outcome.status !== 200) {
      reply.code(outcome.status).send(outcome.refused);
      return;
    }
    reply.send(out(outcome.row));
  });
}
