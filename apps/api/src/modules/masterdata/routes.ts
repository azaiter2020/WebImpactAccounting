import type { FastifyInstance } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { RefusalSchema, refusal, refusalOf } from '../../utils/refusal.js';
import { requirePermission } from '../../middleware/auth.js';
import { requireEntityContext } from '../../middleware/tenant-context.js';
import { IN_USE_SQL, currenciesNotInUse } from './currencies-in-use.js';
import { RATE_USED_ERROR, RATE_USED_SQL } from './rate-usage.js';
import { TAX_CODE_IN_USE_SQL, TAX_CODE_OVERLAP_SQL, TAX_CODE_USED_SQL, datesInOrder, lockedChanges, overlapRefusal, usedRefusal } from './tax-codes.js';
import { isoDate } from '../../utils/request-validation.js';
import { RATE_LIMIT, SMALLEST_RATE, rateText } from '../../utils/decimal.js';
import { lebanonPackRoutes } from './lebanon-pack-routes.js';

const dateSchema = isoDate;

const CurrencyParamsSchema = z.object({
  code: z.string().length(3),
});

const CreateExchangeRateSchema = z.object({
  fromCurrency: z.string().length(3).toUpperCase(),
  toCurrency: z.string().length(3).toUpperCase(),
  rateType: z.enum(['SPOT', 'CLOSING', 'AVERAGE', 'AGREED', 'HISTORICAL']),
  rate: z.number().min(SMALLEST_RATE).lt(RATE_LIMIT),
  effectiveAt: z.string().datetime(),
  source: z.enum(['CENTRAL_BANK', 'PROVIDER', 'MANUAL', 'CALCULATED']),
  sourceReference: z.string().max(500).optional(),
  isOfficial: z.boolean().default(false),
});

const ExchangeRateParamsSchema = z.object({
  id: z.string().uuid(),
});

const ExchangeRateQuerySchema = z.object({
  fromCurrency: z.string().length(3).optional(),
  toCurrency: z.string().length(3).optional(),
  rateType: z.enum(['SPOT', 'CLOSING', 'AVERAGE', 'AGREED', 'HISTORICAL']).optional(),
  effectiveFrom: z.string().datetime().optional(),
  effectiveTo: z.string().datetime().optional(),
  limit: z.coerce.number().min(1).max(100).default(50),
  cursor: z.string().uuid().optional(),
});

const CreateTaxCodeSchema = z.object({
  code: z.string().min(1).max(50),
  nameEn: z.string().min(1).max(255),
  nameAr: z.string().max(255).optional(),
  rate: z.number().min(0).max(100),
  type: z.enum(['VAT', 'WHT', 'INCOME', 'CUSTOM']),
  recoverability: z.enum(['FULL', 'PARTIAL', 'NONE']).optional(),
  calculationBasis: z.string().max(50).optional(),
  effectiveFrom: dateSchema,
  effectiveTo: dateSchema.optional().nullable(),
  reportingBox: z.string().max(50).optional(),
  isActive: z.boolean().default(true),
});

/** A change to a tax code: only the fields given change (no defaults, unlike create). */
const UpdateTaxCodeSchema = z.object({
  code: z.string().min(1).max(50).optional(),
  nameEn: z.string().min(1).max(255).optional(),
  nameAr: z.string().max(255).nullable().optional(),
  rate: z.number().min(0).max(100).optional(),
  type: z.enum(['VAT', 'WHT', 'INCOME', 'CUSTOM']).optional(),
  recoverability: z.enum(['FULL', 'PARTIAL', 'NONE']).nullable().optional(),
  calculationBasis: z.string().max(50).nullable().optional(),
  effectiveFrom: dateSchema.optional(),
  effectiveTo: dateSchema.nullable().optional(),
  reportingBox: z.string().max(50).nullable().optional(),
  isActive: z.boolean().optional(),
  /** Only cleared: the company has checked a code loaded from public sources and accepts it. */
  source: z.null().optional(),
}).refine((b) => Object.values(b).some((v) => v !== undefined), { message: 'Nothing to change' });

const TaxCodeSchema = z.object({
  id: z.string().uuid(), code: z.string(), nameEn: z.string(), nameAr: z.string().nullable(), rate: z.number(), type: z.string(),
  recoverability: z.string().nullable(), calculationBasis: z.string().nullable(), effectiveFrom: z.string(), effectiveTo: z.string().nullable(),
  reportingBox: z.string().nullable(), isActive: z.boolean(),
  /** Something names it: what it charged can no longer change. */
  inUse: z.boolean(),
  /** Loaded from public sources and not yet accepted by the company (null: entered or accepted by it). */
  source: z.string().nullable(),
});

const TAX_CODE_COLUMNS = 'id, code, name_en, name_ar, rate, type, recoverability, calculation_basis, '
  + 'effective_from::text AS effective_from, effective_to::text AS effective_to, reporting_box, is_active, source, ' + TAX_CODE_IN_USE_SQL + ' AS in_use';

const taxCodeFromRow = (t: Record<string, unknown>) => ({
  id: t['id'] as string, code: t['code'] as string, nameEn: t['name_en'] as string, nameAr: (t['name_ar'] ?? null) as string | null,
  rate: Number(t['rate']), type: t['type'] as string, recoverability: (t['recoverability'] ?? null) as string | null,
  calculationBasis: (t['calculation_basis'] ?? null) as string | null, effectiveFrom: t['effective_from'] as string,
  effectiveTo: (t['effective_to'] ?? null) as string | null, reportingBox: (t['reporting_box'] ?? null) as string | null, isActive: t['is_active'] as boolean,
  inUse: t['in_use'] === true, source: (t['source'] ?? null) as string | null,
});

const TaxCodeParamsSchema = z.object({
  id: z.string().uuid(),
});

const TaxCodeQuerySchema = z.object({
  type: z.enum(['VAT', 'WHT', 'INCOME', 'CUSTOM']).optional(),
  // In an address every value is text.
  isActive: z.enum(['true', 'false']).transform((v) => v === 'true').optional(),
  effectiveAt: dateSchema.optional(),
  limit: z.coerce.number().min(1).max(100).default(50),
  cursor: z.string().uuid().optional(),
});

type CurrencyRow = {
  code: string; name_en: string; name_ar: string | null; symbol: string | null; minor_units: number; precision: number; is_active: boolean;
  enabled: boolean; entity_currency: boolean; restricted_accounts: number; cash_accounts: number; consolidation_groups: number;
};
type RateRow = {
  id: string; from_currency: string; to_currency: string; rate_type: string; rate: string; effective_at: Date | string; source: string;
  source_reference: string | null; is_official: boolean; shared: boolean; created_at: Date | string;
};

export async function masterdataRoutes(app: FastifyInstance) {
  const fastify = app.withTypeProvider<ZodTypeProvider>();
  fastify.addHook('preHandler', async (request, reply) => {
    await fastify.authenticateToken(request, reply);
    await fastify.requireTenantContext(request, reply);
  });
  await lebanonPackRoutes(app);

  // ==================== CURRENCIES ====================
  //
  // The catalogue is the platform's (/api/v1/platform/currencies); a company
  // reads it and chooses the currencies it uses (migration 20261208220000).

  const CurrencySchema = z.object({
    code: z.string(),
    nameEn: z.string(),
    nameAr: z.string().nullable(),
    symbol: z.string().nullable(),
    minorUnits: z.number(),
    precision: z.number(),
    isActive: z.boolean(),
    /** The company uses it: chose it, or it is an entity's base currency. */
    enabled: z.boolean(),
    /** The base currency of one of the company's legal entities: always in use. */
    entityCurrency: z.boolean(),
    /** Active accounts of the company limited to it: it stays in use while there are any. */
    restrictedAccounts: z.number().int(),
    /** Active cash and bank accounts of the company in it: it stays in use while there are any. */
    cashAccounts: z.number().int(),
    /** Active consolidation groups of the company reporting in it: it stays in use while there are any. */
    consolidationGroups: z.number().int(),
  });
  const currencySelect = (tenant: string) => `
    SELECT c.code, c.name_en, c.name_ar, c.symbol, c.minor_units, c.precision, c.is_active,
           (${IN_USE_SQL(tenant)}) AS enabled,
           EXISTS (SELECT 1 FROM legal_entity e WHERE e.tenant_id = ${tenant} AND e.base_currency = c.code) AS entity_currency,
           (SELECT count(*) FROM account a
              JOIN chart_of_accounts coa ON coa.id = a.chart_of_accounts_id
              JOIN legal_entity e ON e.id = coa.legal_entity_id
            WHERE e.tenant_id = ${tenant} AND a.currency_restriction = c.code AND a.is_active)::int AS restricted_accounts,
           (SELECT count(*) FROM cash_account ca WHERE ca.tenant_id = ${tenant} AND ca.currency = c.code AND ca.is_active)::int AS cash_accounts,
           (SELECT count(*) FROM consolidation_group g
            WHERE g.tenant_id = ${tenant} AND g.functional_currency = c.code AND g.status = 'ACTIVE')::int AS consolidation_groups
    FROM currency c`;
  const currencyOut = (c: CurrencyRow) => ({
    code: c.code.trim(),
    nameEn: c.name_en,
    nameAr: c.name_ar,
    symbol: c.symbol,
    minorUnits: c.minor_units,
    precision: c.precision,
    isActive: c.is_active,
    enabled: c.enabled,
    entityCurrency: c.entity_currency,
    restrictedAccounts: c.restricted_accounts,
    cashAccounts: c.cash_accounts,
    consolidationGroups: c.consolidation_groups,
  });

  // The active catalogue, with what the company uses. ?enabled=true: only those (for pickers).
  fastify.get('/currencies', {
    schema: {
      querystring: z.object({
        enabled: z.enum(['true', 'false']).optional(),
        limit: z.coerce.number().int().min(1).max(100).default(100),
        cursor: z.string().length(3).optional(),
      }),
      response: { 200: z.object({ currencies: z.array(CurrencySchema), nextCursor: z.string().nullable() }) },
      tags: ['Currencies'],
      security: [{ bearerAuth: [] }],
    },
    preHandler: [requirePermission('masterdata.currency.read')],
  }, async (request, reply) => {
    const { enabled, limit, cursor } = request.query;
    const params: unknown[] = [request.tenantContext!.tenantId];
    let query = `SELECT * FROM (${currencySelect('$1')} WHERE c.is_active) listed WHERE true`;
    if (enabled !== undefined) {
      params.push(enabled === 'true');
      query += ` AND enabled = $${params.length}`;
    }
    if (cursor) {
      params.push(cursor.toUpperCase());
      query += ` AND code > $${params.length}`;
    }
    params.push(limit + 1);
    query += ` ORDER BY code LIMIT $${params.length}`;
    const rows = (await fastify.pg.query(query, params)).rows;
    const page = rows.slice(0, limit);
    reply.send({ currencies: page.map(currencyOut), nextCursor: rows.length > limit ? page[page.length - 1].code.trim() : null });
  });

  fastify.get('/currencies/:code', {
    schema: {
      params: CurrencyParamsSchema,
      response: { 200: CurrencySchema, 404: RefusalSchema },
      tags: ['Currencies'],
      security: [{ bearerAuth: [] }],
    },
    preHandler: [requirePermission('masterdata.currency.read')],
  }, async (request, reply) => {
    const result = await fastify.pg.query(`${currencySelect('$1')} WHERE c.code = $2`, [request.tenantContext!.tenantId, request.params.code.toUpperCase()]);
    if (result.rows.length === 0) {
      reply.code(404).send(refusal('currency_not_found', 'Currency not found'));
      return;
    }
    reply.send(currencyOut(result.rows[0]));
  });

  // Starts or stops the company using a currency. Stopping hides it from new entries;
  // what was recorded in it stays. An entity's base currency stays in use, and so
  // does a currency an active account takes only (the account would be unusable),
  // an active cash or bank account is in, or an active consolidation group reports in.
  fastify.put('/currencies/:code', {
    schema: {
      params: CurrencyParamsSchema,
      body: z.object({ enabled: z.boolean() }),
      response: { 200: CurrencySchema, 400: RefusalSchema, 404: RefusalSchema, 409: RefusalSchema },
      tags: ['Currencies'],
      security: [{ bearerAuth: [] }],
    },
    preHandler: [requirePermission('masterdata.currency.update')],
  }, async (request, reply) => {
    const tenantId = request.tenantContext!.tenantId;
    const code = request.params.code.toUpperCase();
    const current = (await fastify.pg.query(`${currencySelect('$1')} WHERE c.code = $2`, [tenantId, code])).rows[0];
    if (!current) {
      reply.code(404).send(refusal('currency_not_found', 'Currency not found'));
      return;
    }
    if (request.body.enabled) {
      if (!current.is_active) {
        reply.code(400).send(refusal('currency_left_catalogue', `${code} is no longer in the currency catalogue`, { currency: code }));
        return;
      }
      await fastify.pg.query(
        'INSERT INTO tenant_currency (tenant_id, currency_code, enabled_by) VALUES ($1, $2, $3) ON CONFLICT DO NOTHING',
        [tenantId, code, request.user!.userId]
      );
    } else {
      if (current.entity_currency) {
        reply.code(409).send(refusal('currency_is_entity_base', `${code} is the base currency of one of the company's legal entities: it stays in use`, { currency: code }));
        return;
      }
      if (current.restricted_accounts > 0) {
        const accounts = await fastify.pg.query(
          `SELECT a.code FROM account a
             JOIN chart_of_accounts coa ON coa.id = a.chart_of_accounts_id
             JOIN legal_entity e ON e.id = coa.legal_entity_id
           WHERE e.tenant_id = $1 AND a.currency_restriction = $2 AND a.is_active
           ORDER BY a.code LIMIT 3`,
          [tenantId, code]
        );
        const codes = accounts.rows.map((a: { code: string }) => a.code).join(', ');
        const more = current.restricted_accounts > accounts.rows.length ? ` and ${current.restricted_accounts - accounts.rows.length} more` : '';
        reply.code(409).send(refusal('currency_used_by_accounts', `${code} stays in use: accounts ${codes}${more} take only ${code}. Deactivate them first.`, { currency: code, accounts: `${codes}${more}` }));
        return;
      }
      if (current.cash_accounts > 0) {
        const cash = await fastify.pg.query(
          'SELECT code FROM cash_account WHERE tenant_id = $1 AND currency = $2 AND is_active ORDER BY code LIMIT 3',
          [tenantId, code]
        );
        const codes = cash.rows.map((a: { code: string }) => a.code).join(', ');
        const more = current.cash_accounts > cash.rows.length ? ` and ${current.cash_accounts - cash.rows.length} more` : '';
        reply.code(409).send(refusal('currency_used_by_cash', `${code} stays in use: cash accounts ${codes}${more} are in ${code}. Deactivate them first.`, { currency: code, accounts: `${codes}${more}` }));
        return;
      }
      if (current.consolidation_groups > 0) {
        const groups = await fastify.pg.query(
          `SELECT name FROM consolidation_group WHERE tenant_id = $1 AND functional_currency = $2 AND status = 'ACTIVE' ORDER BY name LIMIT 3`,
          [tenantId, code]
        );
        const names = groups.rows.map((g: { name: string }) => g.name).join(', ');
        const more = current.consolidation_groups > groups.rows.length ? ` and ${current.consolidation_groups - groups.rows.length} more` : '';
        reply.code(409).send(refusal('currency_used_by_groups', `${code} stays in use: consolidation groups ${names}${more} report in ${code}.`, { currency: code, groups: `${names}${more}` }));
        return;
      }
      await fastify.pg.query('DELETE FROM tenant_currency WHERE tenant_id = $1 AND currency_code = $2', [tenantId, code]);
    }
    reply.send(currencyOut((await fastify.pg.query(`${currencySelect('$1')} WHERE c.code = $2`, [tenantId, code])).rows[0]));
  });

  // ==================== EXCHANGE RATES ====================
  //
  // A rate is the tenant's own (entered here) or shared (tenant_id NULL: market
  // data loaded for every tenant). Tenants read both and change only their own
  // (row-level security, migration 20261208200000). Rates are not edited: FX
  // revaluation runs reference the row they used.

  const RateSchema = z.object({
    id: z.string().uuid(),
    fromCurrency: z.string(),
    toCurrency: z.string(),
    rateType: z.string(),
    rate: z.number(),
    effectiveAt: z.string(),
    source: z.string(),
    sourceReference: z.string().nullable(),
    isOfficial: z.boolean(),
    /** Shared market data, not entered by this tenant: read-only here. */
    shared: z.boolean(),
    createdAt: z.string(),
  });
  const RATE_COLUMNS = `id, from_currency, to_currency, rate_type, rate, effective_at, source, source_reference, is_official,
    tenant_id IS NULL AS shared, created_at`;
  const rateOut = (r: RateRow) => ({
    id: r.id,
    fromCurrency: r.from_currency,
    toCurrency: r.to_currency,
    rateType: r.rate_type,
    rate: Number(r.rate),
    effectiveAt: new Date(r.effective_at).toISOString(),
    source: r.source,
    sourceReference: r.source_reference,
    isOfficial: r.is_official,
    shared: r.shared,
    createdAt: new Date(r.created_at).toISOString(),
  });
  const ErrorSchema = RefusalSchema;

  fastify.post('/exchange-rates', {
    schema: {
      body: CreateExchangeRateSchema,
      response: { 201: RateSchema, 400: ErrorSchema, 409: ErrorSchema },
      tags: ['Exchange Rates'],
      security: [{ bearerAuth: [] }],
    },
    preHandler: [requirePermission('masterdata.exchangerate.create')],
  }, async (request, reply) => {
    const { fromCurrency, toCurrency, rateType, rate, effectiveAt, source, sourceReference, isOfficial } = request.body;
    if (fromCurrency === toCurrency) {
      reply.code(400).send(refusal('rate_same_currency', 'A rate is between two different currencies'));
      return;
    }

    const notInUse = await currenciesNotInUse(fastify.pg, request.tenantContext!.tenantId, [fromCurrency, toCurrency]);
    if (notInUse.length > 0) {
      reply.code(400).send(refusal('currency_not_used', `Not a currency this company uses: ${notInUse.join(', ')}`, { currencies: notInUse.join(', ') }));
      return;
    }

    try {
      const result = await fastify.pg.query(
        `INSERT INTO exchange_rate (tenant_id, from_currency, to_currency, rate_type, rate, effective_at, source, source_reference, is_official, created_by, created_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, NOW())
         RETURNING ${RATE_COLUMNS}`,
        [request.tenantContext!.tenantId, fromCurrency, toCurrency, rateType, rateText(rate), effectiveAt, source,
          sourceReference?.trim() || null, isOfficial, request.user!.userId]
      );
      reply.code(201).send(rateOut(result.rows[0]));
    } catch (error) {
      if ((error as { code?: string } | null)?.code === '23505') {
        reply.code(409).send(refusal('rate_exists', `A ${rateType} rate from ${fromCurrency} to ${toCurrency} is already recorded at ${effectiveAt}`, { from: fromCurrency, to: toCurrency, at: String(effectiveAt) }));
        return;
      }
      throw error;
    }
  });

  fastify.get('/exchange-rates', {
    schema: {
      querystring: ExchangeRateQuerySchema,
      response: { 200: z.object({ rates: z.array(RateSchema), nextCursor: z.string().uuid().nullable() }) },
      tags: ['Exchange Rates'],
      security: [{ bearerAuth: [] }],
    },
    preHandler: [requirePermission('masterdata.exchangerate.read')],
  }, async (request, reply) => {
    const { fromCurrency, toCurrency, rateType, effectiveFrom, effectiveTo, limit, cursor } = request.query;
    // Row-level security limits this to the tenant's own and the shared rates.
    let query = `SELECT ${RATE_COLUMNS} FROM exchange_rate WHERE true`;
    const params: unknown[] = [];
    const filter = (sql: string, value: unknown) => {
      params.push(value);
      query += ` AND ${sql.replace('?', `$${params.length}`)}`;
    };
    if (fromCurrency) filter('from_currency = ?', fromCurrency);
    if (toCurrency) filter('to_currency = ?', toCurrency);
    if (rateType) filter('rate_type = ?', rateType);
    if (effectiveFrom) filter('effective_at >= ?', effectiveFrom);
    if (effectiveTo) filter('effective_at <= ?', effectiveTo);
    // Latest first; on the same instant the tenant's own rate before a shared one.
    // The cursor is the last rate's id: the next page starts after its sort key.
    if (cursor) {
      filter(`(effective_at, tenant_id IS NOT NULL, id) <
        (SELECT c.effective_at, c.tenant_id IS NOT NULL, c.id FROM exchange_rate c WHERE c.id = ?)`, cursor);
    }
    query += ` ORDER BY effective_at DESC, (tenant_id IS NOT NULL) DESC, id DESC LIMIT $${params.length + 1}`;
    params.push(limit + 1);

    const result = await fastify.pg.query(query, params);
    const rates = result.rows.slice(0, limit);
    reply.send({
      rates: rates.map(rateOut),
      nextCursor: result.rows.length > limit ? rates[rates.length - 1].id : null,
    });
  });

  fastify.get('/exchange-rates/:id', {
    schema: {
      params: ExchangeRateParamsSchema,
      response: { 200: RateSchema, 404: ErrorSchema },
      tags: ['Exchange Rates'],
      security: [{ bearerAuth: [] }],
    },
    preHandler: [requirePermission('masterdata.exchangerate.read')],
  }, async (request, reply) => {
    const result = await fastify.pg.query(`SELECT ${RATE_COLUMNS} FROM exchange_rate WHERE id = $1`, [request.params.id]);
    if (result.rows.length === 0) {
      reply.code(404).send(refusal('rate_not_found', 'Exchange rate not found'));
      return;
    }
    reply.send(rateOut(result.rows[0]));
  });

  // Removes a rate the tenant entered by mistake, unless a revaluation or a document used it.
  fastify.delete('/exchange-rates/:id', {
    schema: {
      params: ExchangeRateParamsSchema,
      response: { 204: z.null(), 403: ErrorSchema, 404: ErrorSchema, 409: ErrorSchema },
      tags: ['Exchange Rates'],
      security: [{ bearerAuth: [] }],
    },
    preHandler: [requirePermission('masterdata.exchangerate.update')],
  }, async (request, reply) => {
    const found = await fastify.pg.query('SELECT tenant_id IS NULL AS shared FROM exchange_rate WHERE id = $1', [request.params.id]);
    if (found.rows.length === 0) {
      reply.code(404).send(refusal('rate_not_found', 'Exchange rate not found'));
      return;
    }
    if (found.rows[0].shared) {
      reply.code(403).send(refusal('rate_shared', 'This is a shared rate: it cannot be deleted by a company'));
      return;
    }
    const used = await fastify.pg.query(RATE_USED_SQL, [request.params.id]);
    if (used.rows.length > 0) {
      reply.code(409).send(refusal('rate_used', RATE_USED_ERROR));
      return;
    }
    await fastify.pg.query('DELETE FROM exchange_rate WHERE id = $1', [request.params.id]);
    reply.code(204).send(null);
  });

  // ==================== TAX CODES ====================

  fastify.post('/entities/:entityId/tax-codes', {
    schema: {
      params: z.object({ entityId: z.string().uuid() }),
      body: CreateTaxCodeSchema,
      response: {
        201: z.object({
          id: z.string().uuid(),
          code: z.string(),
          nameEn: z.string(),
          nameAr: z.string().nullable(),
          rate: z.number(),
          type: z.string(),
        }),
        400: RefusalSchema,
        404: RefusalSchema,
        409: RefusalSchema,
      },
      tags: ['Tax Codes'],
      security: [{ bearerAuth: [] }],
    },
    preHandler: [requireEntityContext, requirePermission('masterdata.taxcode.create')],
  }, async (request, reply) => {
    const { entityId } = request.params;
    const { code, nameEn, nameAr, rate, type, recoverability, calculationBasis, effectiveFrom, effectiveTo, reportingBox, isActive } = request.body;

    // Verify entity belongs to tenant
    const entityCheck = await fastify.pg.query(
      'SELECT id FROM legal_entity WHERE id = $1 AND tenant_id = $2',
      [entityId, request.tenantContext!.tenantId]
    );
    if (entityCheck.rows.length === 0) {
      reply.code(404).send(refusal('entity_not_found', 'Legal entity not found'));
      return;
    }
    if (!datesInOrder(effectiveFrom, effectiveTo)) {
      reply.code(400).send(refusal('dates_reversed', 'The end date (effective to) is before the start date'));
      return;
    }
    const overlap = await fastify.pg.query(TAX_CODE_OVERLAP_SQL, [entityId, code, effectiveFrom, effectiveTo || null, null]);
    if (overlap.rows.length > 0) {
      reply.code(409).send(refusal('tax_code_overlap', overlapRefusal(code, overlap.rows[0]), { code }));
      return;
    }

    const result = await fastify.pg.query(
      `INSERT INTO tax_code (legal_entity_id, code, name_en, name_ar, rate, type, recoverability, calculation_basis, effective_from, effective_to, reporting_box, is_active, created_at, updated_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, NOW(), NOW())
       RETURNING id, code, name_en, name_ar, rate, type`,
      [entityId, code, nameEn, nameAr || null, rate, type, recoverability || null, calculationBasis || null, effectiveFrom, effectiveTo || null, reportingBox || null, isActive]
    );

    const taxCode = result.rows[0];
    reply.code(201).send({
      id: taxCode.id,
      code: taxCode.code,
      nameEn: taxCode.name_en,
      nameAr: taxCode.name_ar,
      rate: Number(taxCode.rate),
      type: taxCode.type,
    });
  });

  fastify.get('/entities/:entityId/tax-codes', {
    schema: {
      params: z.object({ entityId: z.string().uuid() }),
      querystring: TaxCodeQuerySchema,
      response: {
        200: z.object({
          taxCodes: z.array(TaxCodeSchema),
          nextCursor: z.string().uuid().nullable(),
        }),
      },
      tags: ['Tax Codes'],
      security: [{ bearerAuth: [] }],
    },
    preHandler: [requireEntityContext, requirePermission('masterdata.taxcode.read')],
  }, async (request, reply) => {
    const { entityId } = request.params;
    const { type, isActive, effectiveAt, limit, cursor } = request.query;

    let query = `SELECT ${TAX_CODE_COLUMNS} FROM tax_code WHERE legal_entity_id = $1`;
    const params: unknown[] = [entityId];

    if (type) {
      params.push(type);
      query += ` AND type = $${params.length}`;
    }
    if (isActive !== undefined) {
      params.push(isActive);
      query += ` AND is_active = $${params.length}`;
    }
    if (effectiveAt) {
      params.push(effectiveAt);
      query += ` AND effective_from <= $${params.length} AND (effective_to IS NULL OR effective_to >= $${params.length})`;
    }

    // Pages follow the order (code, start date, id): the cursor is the last row's id.
    if (cursor) {
      params.push(cursor);
      query += ` AND (code, effective_from, id) > (SELECT code, effective_from, id FROM tax_code WHERE id = $${params.length})`;
    }

    query += ` ORDER BY code, effective_from, id LIMIT $${params.length + 1}`;
    params.push(limit + 1);

    const result = await fastify.pg.query(query, params);
    const taxCodes = result.rows.slice(0, limit);
    const nextCursor = result.rows.length > limit ? taxCodes[taxCodes.length - 1].id : null;

    reply.send({
      taxCodes: taxCodes.map(taxCodeFromRow),
      nextCursor,
    });
  });

  fastify.get('/tax-codes/:id', {
    schema: {
      params: TaxCodeParamsSchema,
      response: {
        200: TaxCodeSchema,
        404: RefusalSchema,
      },
      tags: ['Tax Codes'],
      security: [{ bearerAuth: [] }],
    },
    // Row-level security keeps it to the tenant; the permission keeps it to those who read tax codes.
    preHandler: [requirePermission('masterdata.taxcode.read')],
  }, async (request, reply) => {
    const { id } = request.params;

    const result = await fastify.pg.query(`SELECT ${TAX_CODE_COLUMNS} FROM tax_code WHERE id = $1`, [id]);

    if (result.rows.length === 0) {
      reply.code(404).send(refusal('tax_code_not_found', 'Tax code not found'));
      return;
    }

    reply.send(taxCodeFromRow(result.rows[0]));
  });
  // Changes a tax code. A used one keeps what it charged (lockedChanges): end it and add a new version instead.
  fastify.patch('/entities/:entityId/tax-codes/:id', {
    schema: {
      params: z.object({ entityId: z.string().uuid(), id: z.string().uuid() }),
      body: UpdateTaxCodeSchema,
      response: {
        200: TaxCodeSchema,
        400: RefusalSchema,
        404: RefusalSchema,
        409: RefusalSchema,
      },
      tags: ['Tax Codes'],
      security: [{ bearerAuth: [] }],
    },
    preHandler: [requireEntityContext, requirePermission('masterdata.taxcode.update')],
  }, async (request, reply) => {
    const { entityId, id } = request.params;
    const change = request.body;
    const outcome = await fastify.pg.transaction(async (client) => {
      const found = await client.query(
        `SELECT ${TAX_CODE_COLUMNS} FROM tax_code WHERE id = $1 AND legal_entity_id = $2 FOR UPDATE`, [id, entityId]
      );
      if (found.rows.length === 0) return { status: 404 as const, ...refusal('tax_code_not_found', 'Tax code not found') };
      const current = taxCodeFromRow(found.rows[0]);
      const next = { ...current, ...Object.fromEntries(Object.entries(change).filter(([, v]) => v !== undefined)) } as typeof current;
      if (!datesInOrder(next.effectiveFrom, next.effectiveTo)) return { status: 400 as const, ...refusal('dates_reversed', 'The end date (effective to) is before the start date') };
      const locked = lockedChanges(current, change);
      if (locked.length > 0 && (await client.query(TAX_CODE_USED_SQL, [id])).rows.length > 0) {
        return { status: 409 as const, ...refusal('tax_code_used_fixed', usedRefusal(locked)) };
      }
      const overlap = await client.query(TAX_CODE_OVERLAP_SQL, [entityId, next.code, next.effectiveFrom, next.effectiveTo, id]);
      if (overlap.rows.length > 0) return { status: 409 as const, ...refusal('tax_code_overlap', overlapRefusal(next.code, overlap.rows[0]), { code: next.code }) };
      const saved = await client.query(
        `UPDATE tax_code SET code = $2, name_en = $3, name_ar = $4, rate = $5, type = $6, recoverability = $7, calculation_basis = $8,
           effective_from = $9, effective_to = $10, reporting_box = $11, is_active = $12, source = $13, updated_at = NOW()
         WHERE id = $1 RETURNING ${TAX_CODE_COLUMNS}`,
        [id, next.code, next.nameEn, next.nameAr || null, next.rate, next.type, next.recoverability || null, next.calculationBasis || null,
          next.effectiveFrom, next.effectiveTo || null, next.reportingBox || null, next.isActive, next.source]
      );
      return { status: 200 as const, taxCode: taxCodeFromRow(saved.rows[0]) };
    });
    if (outcome.status !== 200) return reply.code(outcome.status).send(refusalOf(outcome));
    return outcome.taxCode;
  });
}
