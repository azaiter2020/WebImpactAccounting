import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { decimal } from '../../utils/decimal.js';
import { requireAnyPermission, requirePermission } from '../../middleware/auth.js';
import { requireEntityContext } from '../../middleware/tenant-context.js';
import { lockIdempotencyKey } from '../../services/idempotency.js';
import { refusal } from '../../utils/refusal.js';
import { isoDate } from '../../utils/request-validation.js';
import { elementProblem } from '../assets-tax-payroll-projects/payroll-calc.js';
import { readPayrollSettings, savePayrollSettings } from '../assets-tax-payroll-projects/payroll-settings.js';
import {
  LEBANON_ANNUAL_LEAVE, LEBANON_END_OF_SERVICE, LEBANON_MATERNITY, LEBANON_MINIMUM_WAGE, LEBANON_NOTICE, LEBANON_SICK_LEAVE, LEBANON_PACK_DOCUMENT, LEBANON_PACK_VERSION, LEBANON_PAYROLL_ITEMS, LEBANON_TAX_CODES, fromLbp, payrollItemsIn, sourceNote,
} from './lebanon-pack.js';

/**
 * Loads the Lebanese tax codes and payroll items from public sources into a company
 * (lebanon-pack.ts). Each row carries its source until the company accepts it; a code
 * the company already has is left as it is. Loading tax codes needs
 * masterdata.taxcode.create, payroll items payroll.element.manage, annual leave payroll.leave.manage,
 * the minimum wage payroll.accounts.manage:
 * the same as setting them by hand.
 */

type Req<P> = FastifyRequest<{ Params: P }> & { tenantContext?: { tenantId: string; userId: string } };
type Params = { entityId: string };

const TaxCodesLoad = z.object({ effectiveFrom: isoDate }).strict();
const PayrollItemsLoad = z.object({
  /** LBP for one unit of the company's currency, typed by the company (PD-005); not used when the company keeps LBP. */
  lbpPerUnit: decimal('positive', 8).nullable().optional(),
}).strict();

const MinimumWageLoaded = z.object({
  /** False: the company already had a minimum wage, left as it is. */
  set: z.boolean(),
  minimumMonthlyWage: z.string().nullable(),
  source: z.string().nullable(),
});

const LoadedSchema = z.object({ created: z.array(z.string()), skipped: z.array(z.string()) });

const AnnualLeaveLoad = z.object({
  /** Who has served the minimum by this date gets the days. */
  asOf: isoDate,
}).strict();
const LeaveLoadedSchema = z.object({
  /** Employee numbers given the days. */
  set: z.array(z.string()),
  /** Already had an entitlement: left as it is. */
  kept: z.array(z.string()),
  /** Not yet served the minimum on the date: nothing set. */
  tooNew: z.array(z.string()),
});

/** What the pack answers: its rules as data, each tax code and payroll item marked present when the company has it. Loose. */
const coded = z.object({ code: z.string(), present: z.boolean() }).loose();
const PackOut = z.object({
  version: z.string(), document: z.unknown(), reviewed: z.boolean(), companyCurrency: z.string(), packCurrency: z.string(),
  taxCodes: z.array(coded), payrollItems: z.array(coded),
  annualLeave: z.unknown(), notice: z.unknown(), sickLeave: z.unknown(), endOfService: z.unknown(), maternity: z.unknown(),
  minimumWage: z.object({ present: z.boolean() }).loose(),
}).loose();

const currencyOf = async (pg: FastifyInstance['pg'], entityId: string) =>
  String(((await pg.query('SELECT base_currency FROM legal_entity WHERE id = $1', [entityId])).rows[0] as { base_currency: string }).base_currency).trim();

export async function lebanonPackRoutes(fastify: FastifyInstance) {
  fastify.get<{ Params: Params }>('/entities/:entityId/rule-packs/lebanon', {
    schema: { response: { 200: PackOut } },
    preHandler: [requireEntityContext, requireAnyPermission('masterdata.taxcode.read', 'payroll.run.read')],
  }, async (request: Req<Params>) => {
    const { entityId } = request.params;
    const taxHave = new Set((await fastify.pg.query(
      'SELECT DISTINCT upper(code) AS code FROM tax_code WHERE legal_entity_id = $1 AND upper(code) = ANY($2::text[])',
      [entityId, LEBANON_TAX_CODES.map((t) => t.code)]
    )).rows.map((r: { code: string }) => r.code));
    const itemHave = new Set((await fastify.pg.query(
      'SELECT upper(code) AS code FROM payroll_element WHERE legal_entity_id = $1 AND upper(code) = ANY($2::text[])',
      [entityId, LEBANON_PAYROLL_ITEMS.map((i) => i.code)]
    )).rows.map((r: { code: string }) => r.code));
    return {
      version: LEBANON_PACK_VERSION, document: LEBANON_PACK_DOCUMENT, reviewed: false,
      companyCurrency: await currencyOf(fastify.pg, entityId), packCurrency: 'LBP',
      taxCodes: LEBANON_TAX_CODES.map((t) => ({ ...t, present: taxHave.has(t.code) })),
      payrollItems: LEBANON_PAYROLL_ITEMS.map((i) => ({ ...i, present: itemHave.has(i.code) })),
      annualLeave: LEBANON_ANNUAL_LEAVE,
      notice: LEBANON_NOTICE,
      sickLeave: LEBANON_SICK_LEAVE,
      endOfService: LEBANON_END_OF_SERVICE,
      maternity: LEBANON_MATERNITY,
      minimumWage: { ...LEBANON_MINIMUM_WAGE, present: (await readPayrollSettings(fastify.pg as never, entityId)).minimumMonthlyWage !== null },
    };
  });

  fastify.post<{ Params: Params }>('/entities/:entityId/rule-packs/lebanon/tax-codes', {
    schema: { body: TaxCodesLoad, response: { 200: LoadedSchema, 201: LoadedSchema } },
    preHandler: [requireEntityContext, requirePermission('masterdata.taxcode.create')],
  }, async (request: Req<Params>, reply) => {
    const { entityId } = request.params;
    const { effectiveFrom } = request.body as z.output<typeof TaxCodesLoad>;
    const result = await fastify.pg.transaction(async (client) => {
      const created: string[] = [];
      const skipped: string[] = [];
      for (const t of LEBANON_TAX_CODES) {
        await lockIdempotencyKey(client, 'tax-code', entityId, t.code);
        const have = await client.query('SELECT 1 FROM tax_code WHERE legal_entity_id = $1 AND upper(code) = upper($2) LIMIT 1', [entityId, t.code]);
        if (have.rows.length) { skipped.push(t.code); continue; }
        await client.query(
          `INSERT INTO tax_code (legal_entity_id, code, name_en, name_ar, rate, type, recoverability, effective_from, is_active, source, created_at, updated_at)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, true, $9, NOW(), NOW())`,
          [entityId, t.code, t.nameEn, t.nameAr, t.rate, t.type, t.recoverability, effectiveFrom, sourceNote(t.reference)]
        );
        created.push(t.code);
      }
      return { created, skipped };
    });
    return reply.code(result.created.length ? 201 : 200).send(result);
  });

  // Gives the labour-law annual leave to active employees with no entitlement who have served the minimum.
  fastify.post<{ Params: Params }>('/entities/:entityId/rule-packs/lebanon/annual-leave', {
    schema: { body: AnnualLeaveLoad, response: { 200: LeaveLoadedSchema } },
    preHandler: [requireEntityContext, requirePermission('payroll.leave.manage')],
  }, async (request: Req<Params>) => {
    const { entityId } = request.params;
    const { asOf } = request.body as z.output<typeof AnnualLeaveLoad>;
    return fastify.pg.transaction(async (client) => {
      const rows = (await client.query(
        `SELECT id, employee_number, annual_leave_days IS NOT NULL AS has_entitlement,
                contract_start_date <= ($2::date - make_interval(months => $3::int)) AS served
           FROM payroll_employee
          WHERE legal_entity_id = $1 AND employment_status = 'ACTIVE'
          ORDER BY employee_number FOR UPDATE`,
        [entityId, asOf, LEBANON_ANNUAL_LEAVE.minimumServiceMonths]
      )).rows as Array<{ id: string; employee_number: string; has_entitlement: boolean; served: boolean }>;
      const set: string[] = [];
      const kept: string[] = [];
      const tooNew: string[] = [];
      for (const r of rows) {
        if (r.has_entitlement) { kept.push(r.employee_number); continue; }
        if (!r.served) { tooNew.push(r.employee_number); continue; }
        await client.query('UPDATE payroll_employee SET annual_leave_days = $2, updated_at = now() WHERE id = $1', [r.id, LEBANON_ANNUAL_LEAVE.days]);
        set.push(r.employee_number);
      }
      return { set, kept, tooNew };
    });
  });

  // Sets the company's minimum monthly wage from the pack, converted like the payroll items; one already set is kept.
  fastify.post<{ Params: Params }>('/entities/:entityId/rule-packs/lebanon/minimum-wage', {
    schema: { body: PayrollItemsLoad, response: { 200: MinimumWageLoaded, 201: MinimumWageLoaded } },
    preHandler: [requireEntityContext, requirePermission('payroll.accounts.manage')],
  }, async (request: Req<Params>, reply) => {
    const { entityId } = request.params;
    const body = request.body as z.output<typeof PayrollItemsLoad>;
    const currency = await currencyOf(fastify.pg, entityId);
    const lbpPerUnit = currency === 'LBP' ? null : body.lbpPerUnit ?? null;
    if (currency !== 'LBP' && lbpPerUnit === null) {
      return reply.code(400).send(refusal('rule_pack_rate_required',
        `The company keeps its books in ${currency}: type how many LBP make one ${currency}, so the pack's LBP amounts can be converted`, { currency }));
    }
    const { tenantId, userId } = request.tenantContext!;
    const result = await fastify.pg.transaction(async (client) => {
      await lockIdempotencyKey(client, 'payroll-settings', entityId, 'minimum-wage');
      const now = await readPayrollSettings(client as never, entityId);
      if (now.minimumMonthlyWage !== null) return { set: false, ...now };
      const saved = await savePayrollSettings(client as never, entityId, tenantId, userId,
        fromLbp(LEBANON_MINIMUM_WAGE.amount, lbpPerUnit), sourceNote(LEBANON_MINIMUM_WAGE.reference));
      return { set: true, ...saved };
    });
    return reply.code(result.set ? 201 : 200).send(result);
  });

  fastify.post<{ Params: Params }>('/entities/:entityId/rule-packs/lebanon/payroll-items', {
    schema: { body: PayrollItemsLoad, response: { 200: LoadedSchema, 201: LoadedSchema } },
    preHandler: [requireEntityContext, requirePermission('payroll.element.manage')],
  }, async (request: Req<Params>, reply) => {
    const { entityId } = request.params;
    const body = request.body as z.output<typeof PayrollItemsLoad>;
    const currency = await currencyOf(fastify.pg, entityId);
    const lbpPerUnit = currency === 'LBP' ? null : body.lbpPerUnit ?? null;
    if (currency !== 'LBP' && lbpPerUnit === null) {
      return reply.code(400).send(refusal('rule_pack_rate_required',
        `The company keeps its books in ${currency}: type how many LBP make one ${currency}, so the pack's LBP amounts can be converted`, { currency }));
    }
    const items = payrollItemsIn(lbpPerUnit);
    for (const item of items) {
      const problem = elementProblem({ ...item, preTax: false });
      if (problem) throw new Error(`Lebanon pack item ${item.code}: ${problem.problem}`);
    }
    const { tenantId, userId } = request.tenantContext!;
    const result = await fastify.pg.transaction(async (client) => {
      const created: string[] = [];
      const skipped: string[] = [];
      for (const i of items) {
        await lockIdempotencyKey(client, 'payroll-element', entityId, i.code.toUpperCase());
        if ((await client.query('SELECT 1 FROM payroll_element WHERE legal_entity_id = $1 AND upper(code) = upper($2)', [entityId, i.code])).rows.length) {
          skipped.push(i.code);
          continue;
        }
        await client.query(
          `INSERT INTO payroll_element (tenant_id, legal_entity_id, code, name, name_ar, kind, calculation, amount, rate, ceiling, brackets,
             pre_tax, applies_to_all, sort_order, created_by, taxable, round_up_to, source, in_gross_base)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,false,$12,$13,$14,$15,$16,$17,$18)`,
          [tenantId, entityId, i.code, i.name, i.nameAr, i.kind, i.calculation, i.amount, i.rate, i.ceiling, JSON.stringify(i.brackets),
            i.appliesToAll, i.sortOrder, userId, i.taxable, i.roundUpTo, sourceNote(i.reference), i.inGrossBase]
        );
        created.push(i.code);
      }
      return { created, skipped };
    });
    return reply.code(result.created.length ? 201 : 200).send(result);
  });
}
