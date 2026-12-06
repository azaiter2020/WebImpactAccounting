import { FastifyInstance, FastifyRequest, FastifyReply } from 'fastify';
import { z } from 'zod';
import { CurrencyCode } from '@impact-erp/domain';
import { authenticateToken, requirePermission } from '../../middleware/auth.js';
import { requireTenantContext, requireEntityContext } from '../../middleware/tenant-context.js';

const dateSchema = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Invalid date format');
const optionalDateSchema = dateSchema.optional();

const CreateCurrencySchema = z.object({
  code: z.string().length(3).toUpperCase(),
  nameEn: z.string().min(1).max(100),
  nameAr: z.string().max(100).optional(),
  symbol: z.string().max(10).optional(),
  minorUnits: z.number().int().min(0).max(6).default(2),
  precision: z.number().int().min(2).max(10).default(4),
  isActive: z.boolean().default(true),
  isBase: z.boolean().default(false),
});

const UpdateCurrencySchema = z.object({
  nameEn: z.string().min(1).max(100).optional(),
  nameAr: z.string().max(100).optional().nullable(),
  symbol: z.string().max(10).optional().nullable(),
  minorUnits: z.number().int().min(0).max(6).optional(),
  precision: z.number().int().min(2).max(10).optional(),
  isActive: z.boolean().optional(),
});

const CurrencyParamsSchema = z.object({
  code: z.string().length(3),
});

const CreateExchangeRateSchema = z.object({
  fromCurrency: z.string().length(3),
  toCurrency: z.string().length(3),
  rateType: z.enum(['SPOT', 'CLOSING', 'AVERAGE', 'AGREED', 'HISTORICAL']),
  rate: z.number().positive(),
  effectiveAt: z.string().datetime(),
  source: z.enum(['CENTRAL_BANK', 'PROVIDER', 'MANUAL', 'CALCULATED']),
  sourceReference: z.string().optional(),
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

const UpdateTaxCodeSchema = z.object({
  nameEn: z.string().min(1).max(255).optional(),
  nameAr: z.string().max(255).optional().nullable(),
  rate: z.number().min(0).max(100).optional(),
  recoverability: z.enum(['FULL', 'PARTIAL', 'NONE']).optional().nullable(),
  calculationBasis: z.string().max(50).optional().nullable(),
  effectiveFrom: dateSchema.optional(),
  effectiveTo: dateSchema.optional().nullable(),
  reportingBox: z.string().max(50).optional().nullable(),
  isActive: z.boolean().optional(),
});

const TaxCodeParamsSchema = z.object({
  id: z.string().uuid(),
});

const TaxCodeQuerySchema = z.object({
  type: z.enum(['VAT', 'WHT', 'INCOME', 'CUSTOM']).optional(),
  isActive: z.boolean().optional(),
  effectiveAt: dateSchema.optional(),
  limit: z.coerce.number().min(1).max(100).default(50),
  cursor: z.string().uuid().optional(),
});

export async function masterdataRoutes(fastify: any) {
  fastify.addHook('preHandler', async (request, reply) => {
    await fastify.authenticateToken(request, reply);
    await fastify.requireTenantContext(request, reply);
  });

  // ==================== CURRENCIES ====================

  fastify.post<{
    Body: z.infer<typeof CreateCurrencySchema>;
  }>('/currencies', {
    schema: {
      body: CreateCurrencySchema,
      response: {
        201: z.object({
          code: z.string(),
          nameEn: z.string(),
          nameAr: z.string().nullable(),
          symbol: z.string().nullable(),
          minorUnits: z.number(),
          precision: z.number(),
          isActive: z.boolean(),
          isBase: z.boolean(),
        }),
      },
      tags: ['Currencies'],
      security: [{ bearerAuth: [] }],
    },
    preHandler: [requirePermission('masterdata.currency.create')],
  }, async (request, reply) => {
    const { code, nameEn, nameAr, symbol, minorUnits, precision, isActive, isBase } = request.body;

    const existing = await fastify.pg.query('SELECT code FROM currency WHERE code = $1', [code]);
    if (existing.rows.length > 0) {
      reply.code(400).send({ error: 'Currency code already exists' });
      return;
    }

    // If this is base, unset other base currencies
    if (isBase) {
      await fastify.pg.query('UPDATE currency SET is_base = false WHERE is_base = true');
    }

    const result = await fastify.pg.query(
      `INSERT INTO currency (code, name_en, name_ar, symbol, minor_units, precision, is_active, is_base, created_at, updated_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, NOW(), NOW())
       RETURNING code, name_en, name_ar, symbol, minor_units, precision, is_active, is_base`,
      [code, nameEn, nameAr || null, symbol || null, minorUnits, precision, isActive, isBase]
    );

    const currency = result.rows[0];
    reply.code(201).send(currency);
  });

  fastify.get('/currencies', {
    schema: {
      querystring: z.object({
        isActive: z.boolean().optional(),
        limit: z.coerce.number().min(1).max(100).default(50),
        cursor: z.string().optional(),
      }),
      response: {
        200: z.object({
          currencies: z.array(z.object({
            code: z.string(),
            nameEn: z.string(),
            nameAr: z.string().nullable(),
            symbol: z.string().nullable(),
            minorUnits: z.number(),
            precision: z.number(),
            isActive: z.boolean(),
            isBase: z.boolean(),
          })),
          nextCursor: z.string().nullable(),
        }),
      },
      tags: ['Currencies'],
      security: [{ bearerAuth: [] }],
    },
  }, async (request, reply) => {
    const { isActive, limit, cursor } = request.query;

    let query = 'SELECT code, name_en, name_ar, symbol, minor_units, precision, is_active, is_base FROM currency WHERE 1=1';
    const params: unknown[] = [];

    if (isActive !== undefined) {
      params.push(isActive);
      query += ` AND is_active = $${params.length}`;
    }

    if (cursor) {
      params.push(cursor);
      query += ` AND code > $${params.length}`;
    }

    query += ` ORDER BY code LIMIT $${params.length + 1}`;
    params.push(limit + 1);

    const result = await fastify.pg.query(query, params);
    const currencies = result.rows.slice(0, limit);
    const nextCursor = result.rows.length > limit ? currencies[currencies.length - 1].code : null;

    reply.send({ currencies, nextCursor });
  });

  fastify.get<{
    Params: z.infer<typeof CurrencyParamsSchema>;
  }>('/currencies/:code', {
    schema: {
      params: CurrencyParamsSchema,
      response: {
        200: z.object({
          code: z.string(),
          nameEn: z.string(),
          nameAr: z.string().nullable(),
          symbol: z.string().nullable(),
          minorUnits: z.number(),
          precision: z.number(),
          isActive: z.boolean(),
          isBase: z.boolean(),
        }),
        404: z.object({ error: z.string() }),
      },
      tags: ['Currencies'],
      security: [{ bearerAuth: [] }],
    },
  }, async (request, reply) => {
    const { code } = request.params;

    const result = await fastify.pg.query(
      'SELECT code, name_en, name_ar, symbol, minor_units, precision, is_active, is_base FROM currency WHERE code = $1',
      [code]
    );

    if (result.rows.length === 0) {
      reply.code(404).send({ error: 'Currency not found' });
      return;
    }

    reply.send(result.rows[0]);
  });

  fastify.patch<{
    Params: z.infer<typeof CurrencyParamsSchema>;
    Body: z.infer<typeof UpdateCurrencySchema>;
  }>('/currencies/:code', {
    schema: {
      params: CurrencyParamsSchema,
      body: UpdateCurrencySchema,
      response: {
        200: z.object({
          code: z.string(),
          nameEn: z.string(),
          nameAr: z.string().nullable(),
          symbol: z.string().nullable(),
          minorUnits: z.number(),
          precision: z.number(),
          isActive: z.boolean(),
          isBase: z.boolean(),
        }),
        404: z.object({ error: z.string() }),
      },
      tags: ['Currencies'],
      security: [{ bearerAuth: [] }],
    },
    preHandler: [requirePermission('masterdata.currency.update')],
  }, async (request, reply) => {
    const { code } = request.params;
    const updates = request.body;

    const setParts: string[] = [];
    const params: unknown[] = [];
    let paramIndex = 1;

    if (updates.nameEn !== undefined) {
      setParts.push(`name_en = $${paramIndex++}`);
      params.push(updates.nameEn);
    }
    if (updates.nameAr !== undefined) {
      setParts.push(`name_ar = $${paramIndex++}`);
      params.push(updates.nameAr);
    }
    if (updates.symbol !== undefined) {
      setParts.push(`symbol = $${paramIndex++}`);
      params.push(updates.symbol);
    }
    if (updates.minorUnits !== undefined) {
      setParts.push(`minor_units = $${paramIndex++}`);
      params.push(updates.minorUnits);
    }
    if (updates.precision !== undefined) {
      setParts.push(`precision = $${paramIndex++}`);
      params.push(updates.precision);
    }
    if (updates.isActive !== undefined) {
      setParts.push(`is_active = $${paramIndex++}`);
      params.push(updates.isActive);
    }
    if (updates.isBase !== undefined) {
      setParts.push(`is_base = $${paramIndex++}`);
      params.push(updates.isBase);
      // If setting this as base, unset others
      if (updates.isBase) {
        await fastify.pg.query('UPDATE currency SET is_base = false WHERE is_base = true AND code != $1', [code]);
      }
    }

    if (setParts.length === 0) {
      reply.code(400).send({ error: 'No valid fields to update' });
      return;
    }

    setParts.push(`updated_at = NOW()`);
    params.push(code);

    const query = `UPDATE currency SET ${setParts.join(', ')} WHERE code = $${paramIndex} RETURNING code, name_en, name_ar, symbol, minor_units, precision, is_active, is_base`;
    const result = await fastify.pg.query(query, params);

    if (result.rows.length === 0) {
      reply.code(404).send({ error: 'Currency not found' });
      return;
    }

    reply.send(result.rows[0]);
  });

  // ==================== EXCHANGE RATES ====================

  fastify.post<{
    Body: z.infer<typeof CreateExchangeRateSchema>;
  }>('/exchange-rates', {
    schema: {
      body: CreateExchangeRateSchema,
      response: {
        201: z.object({
          id: z.string().uuid(),
          fromCurrency: z.string(),
          toCurrency: z.string(),
          rateType: z.string(),
          rate: z.number(),
          effectiveAt: z.string(),
          source: z.string(),
        }),
      },
      tags: ['Exchange Rates'],
      security: [{ bearerAuth: [] }],
    },
    preHandler: [requirePermission('masterdata.exchangerate.create')],
  }, async (request, reply) => {
    const { fromCurrency, toCurrency, rateType, rate, effectiveAt, source, sourceReference, isOfficial } = request.body;

    // Validate currencies exist
    const currencies = await fastify.pg.query(
      'SELECT code FROM currency WHERE code IN ($1, $2)',
      [fromCurrency, toCurrency]
    );
    if (currencies.rows.length !== 2) {
      reply.code(400).send({ error: 'One or both currencies not found' });
      return;
    }

    const result = await fastify.pg.query(
      `INSERT INTO exchange_rate (from_currency, to_currency, rate_type, rate, effective_at, source, source_reference, is_official, created_by, created_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, NOW())
       RETURNING id, from_currency, to_currency, rate_type, rate, effective_at, source`,
      [fromCurrency, toCurrency, rateType, rate, effectiveAt, source, sourceReference || null, isOfficial, (request as any).user.userId]
    );

    reply.code(201).send(result.rows[0]);
  });

  fastify.get('/exchange-rates', {
    schema: {
      querystring: ExchangeRateQuerySchema,
      response: {
        200: z.object({
          rates: z.array(z.object({
            id: z.string().uuid(),
            fromCurrency: z.string(),
            toCurrency: z.string(),
            rateType: z.string(),
            rate: z.number(),
            effectiveAt: z.string(),
            source: z.string(),
            sourceReference: z.string().nullable(),
            isOfficial: z.boolean(),
            createdAt: z.string(),
          })),
          nextCursor: z.string().uuid().nullable(),
        }),
      },
      tags: ['Exchange Rates'],
      security: [{ bearerAuth: [] }],
    },
  }, async (request, reply) => {
    const { fromCurrency, toCurrency, rateType, effectiveFrom, effectiveTo, limit, cursor } = request.query;

    let query = `
      SELECT id, from_currency, to_currency, rate_type, rate, effective_at, source, source_reference, is_official, created_at
      FROM exchange_rate
      WHERE 1=1
    `;
    const params: unknown[] = [];

    if (fromCurrency) {
      params.push(fromCurrency);
      query += ` AND from_currency = $${params.length}`;
    }
    if (toCurrency) {
      params.push(toCurrency);
      query += ` AND to_currency = $${params.length}`;
    }
    if (rateType) {
      params.push(rateType);
      query += ` AND rate_type = $${params.length}`;
    }
    if (effectiveFrom) {
      params.push(effectiveFrom);
      query += ` AND effective_at >= $${params.length}`;
    }
    if (effectiveTo) {
      params.push(effectiveTo);
      query += ` AND effective_at <= $${params.length}`;
    }

    if (cursor) {
      params.push(cursor);
      query += ` AND id > $${params.length}`;
    }

    query += ` ORDER BY effective_at DESC, id LIMIT $${params.length + 1}`;
    params.push(limit + 1);

    const result = await fastify.pg.query(query, params);
    const rates = result.rows.slice(0, limit);
    const nextCursor = result.rows.length > limit ? rates[rates.length - 1].id : null;

    reply.send({
      rates: rates.map(r => ({
        id: r.id,
        fromCurrency: r.from_currency,
        toCurrency: r.to_currency,
        rateType: r.rate_type,
        rate: Number(r.rate),
        effectiveAt: r.effective_at,
        source: r.source,
        sourceReference: r.source_reference,
        isOfficial: r.is_official,
        createdAt: r.created_at,
      })),
      nextCursor,
    });
  });

  fastify.get<{
    Params: z.infer<typeof ExchangeRateParamsSchema>;
  }>('/exchange-rates/:id', {
    schema: {
      params: ExchangeRateParamsSchema,
      response: {
        200: z.object({
          id: z.string().uuid(),
          fromCurrency: z.string(),
          toCurrency: z.string(),
          rateType: z.string(),
          rate: z.number(),
          effectiveAt: z.string(),
          source: z.string(),
          sourceReference: z.string().nullable(),
          isOfficial: z.boolean(),
          createdAt: z.string(),
        }),
        404: z.object({ error: z.string() }),
      },
      tags: ['Exchange Rates'],
      security: [{ bearerAuth: [] }],
    },
  }, async (request, reply) => {
    const { id } = request.params;

    const result = await fastify.pg.query(
      'SELECT id, from_currency, to_currency, rate_type, rate, effective_at, source, source_reference, is_official, created_at FROM exchange_rate WHERE id = $1',
      [id]
    );

    if (result.rows.length === 0) {
      reply.code(404).send({ error: 'Exchange rate not found' });
      return;
    }

    const r = result.rows[0];
    reply.send({
      id: r.id,
      fromCurrency: r.from_currency,
      toCurrency: r.to_currency,
      rateType: r.rate_type,
      rate: Number(r.rate),
      effectiveAt: r.effective_at,
      source: r.source,
      sourceReference: r.source_reference,
      isOfficial: r.is_official,
      createdAt: r.created_at,
    });
  });

  // ==================== TAX CODES ====================

  fastify.post<{
    Params: z.infer<typeof CreateTaxCodeSchema>;
  }>('/entities/:entityId/tax-codes', {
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
      reply.code(404).send({ error: 'Legal entity not found' });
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
          taxCodes: z.array(z.object({
            id: z.string().uuid(),
            code: z.string(),
            nameEn: z.string(),
            nameAr: z.string().nullable(),
            rate: z.number(),
            type: z.string(),
            recoverability: z.string().nullable(),
            effectiveFrom: z.string(),
            effectiveTo: z.string().nullable(),
            isActive: z.boolean(),
          })),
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

    let query = 'SELECT id, code, name_en, name_ar, rate, type, recoverability, effective_from, effective_to, is_active FROM tax_code WHERE legal_entity_id = $1';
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

    if (cursor) {
      params.push(cursor);
      query += ` AND id > $${params.length}`;
    }

    query += ` ORDER BY code LIMIT $${params.length + 1}`;
    params.push(limit + 1);

    const result = await fastify.pg.query(query, params);
    const taxCodes = result.rows.slice(0, limit);
    const nextCursor = result.rows.length > limit ? taxCodes[taxCodes.length - 1].id : null;

    reply.send({
      taxCodes: taxCodes.map(t => ({
        id: t.id,
        code: t.code,
        nameEn: t.name_en,
        nameAr: t.name_ar,
        rate: Number(t.rate),
        type: t.type,
        recoverability: t.recoverability,
        effectiveFrom: t.effective_from,
        effectiveTo: t.effective_to,
        isActive: t.is_active,
      })),
      nextCursor,
    });
  });

  fastify.get<{
    Params: z.infer<typeof TaxCodeParamsSchema>;
  }>('/tax-codes/:id', {
    schema: {
      params: TaxCodeParamsSchema,
      response: {
        200: z.object({
          id: z.string().uuid(),
          code: z.string(),
          nameEn: z.string(),
          nameAr: z.string().nullable(),
          rate: z.number(),
          type: z.string(),
          recoverability: z.string().nullable(),
          calculationBasis: z.string().nullable(),
          effectiveFrom: z.string(),
          effectiveTo: z.string().nullable(),
          reportingBox: z.string().nullable(),
          isActive: z.boolean(),
        }),
        404: z.object({ error: z.string() }),
      },
      tags: ['Tax Codes'],
      security: [{ bearerAuth: [] }],
    },
  }, async (request, reply) => {
    const { id } = request.params;

    const result = await fastify.pg.query(
      'SELECT id, code, name_en, name_ar, rate, type, recoverability, calculation_basis, effective_from, effective_to, reporting_box, is_active FROM tax_code WHERE id = $1',
      [id]
    );

    if (result.rows.length === 0) {
      reply.code(404).send({ error: 'Tax code not found' });
      return;
    }

    const t = result.rows[0];
    reply.send({
      id: t.id,
      code: t.code,
      nameEn: t.name_en,
      nameAr: t.name_ar,
      rate: Number(t.rate),
      type: t.type,
      recoverability: t.recoverability,
      calculationBasis: t.calculation_basis,
      effectiveFrom: t.effective_from,
      effectiveTo: t.effective_to,
      reportingBox: t.reporting_box,
      isActive: t.is_active,
    });
  });
}