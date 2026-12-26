/**
 * Chart of accounts templates, import and export:
 * - GET  /coa-templates, GET /coa-templates/:code: the starting charts on offer
 * - GET  /entities/:entityId/accounts/export: the entity's chart as CSV
 * - POST /entities/:entityId/accounts/import: add accounts from a template or a CSV file,
 *   all or none; with dryRun, only check them and say what would be added.
 */
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { RefusalSchema, refusal } from '../../utils/refusal.js';
import { requirePermission } from '../../middleware/auth.js';
import { requireEntityContext } from '../../middleware/tenant-context.js';
import { currenciesNotInUse } from '../masterdata/currencies-in-use.js';
import { CHART_TEMPLATES, findTemplate, type ChartTemplate } from './coa-templates.js';
import { chartFromCsv, chartProblems, chartToCsv, parentsFirst, type ChartRow, type RowProblem } from './coa-transfer.js';
import { isoDate } from '../../utils/request-validation.js';

const dateSchema = isoDate;
const EntityParams = z.object({ entityId: z.guid() });
const ProblemSchema = z.object({ line: z.number().int(), code: z.string(), message: z.string() });
const RowSummarySchema = z.object({ code: z.string(), parentCode: z.string().nullable(), accountType: z.string(), nameEn: z.string(), nameAr: z.string(), heading: z.boolean() });
const TemplateSummarySchema = z.object({
  code: z.string(), name: z.string(), nameAr: z.string(), description: z.string(), descriptionAr: z.string(), framework: z.string(),
  draft: z.boolean(), accountCount: z.number().int(),
});
const templateSummary = (t: ChartTemplate) => ({
  code: t.code, name: t.name, nameAr: t.nameAr, description: t.description, descriptionAr: t.descriptionAr, framework: t.framework,
  draft: t.draft, accountCount: t.rows.length,
});

const ImportBodySchema = z.object({
  /** A template's code (GET /coa-templates), or */
  template: z.string().min(1).max(50).optional(),
  /** CSV text: a header naming the columns (see the export), then one account per row. */
  csv: z.string().min(1).max(2_000_000).optional(),
  /** Only check, add nothing. */
  dryRun: z.boolean().default(false),
  /** The first day the accounts take postings; by default the start of the entity's first fiscal year. */
  activeFrom: dateSchema.optional(),
}).refine((b) => (b.template === undefined) !== (b.csv === undefined), { message: 'Give either template or csv' });

type Pg = FastifyInstance['pg'];

const summary = (r: ChartRow) => ({ code: r.code, parentCode: r.parentCode, accountType: r.accountType, nameEn: r.nameEn, nameAr: r.nameAr, heading: r.blockedForPosting });

/** The entity's chart as rows, parents first. */
async function loadChart(pg: Pg, entityId: string): Promise<ChartRow[]> {
  const result = await pg.query(
    `SELECT a.code, p.code AS parent_code, a.account_type, a.normal_balance, a.name_en, a.name_ar, a.is_control_account,
            a.blocked_for_posting, a.reconciliation_required, a.currency_restriction, a.balance_sheet_classification,
            a.pl_classification, a.cash_flow_classification, a.oci_classification
     FROM account a
     JOIN chart_of_accounts coa ON coa.id = a.chart_of_accounts_id AND coa.legal_entity_id = $1 AND coa.is_active
     LEFT JOIN account p ON p.id = a.parent_id
     ORDER BY a.code`,
    [entityId]
  );
  return parentsFirst(result.rows.map((a) => ({
    code: a.code, parentCode: a.parent_code, accountType: a.account_type, normalBalance: a.normal_balance, nameEn: a.name_en, nameAr: a.name_ar,
    isControlAccount: a.is_control_account, blockedForPosting: a.blocked_for_posting, reconciliationRequired: a.reconciliation_required,
    currencyRestriction: a.currency_restriction, balanceSheetClassification: a.balance_sheet_classification, plClassification: a.pl_classification,
    cashFlowClassification: a.cash_flow_classification, ociClassification: a.oci_classification,
  })));
}

export async function coaTransferRoutes(fastify: FastifyInstance) {
  const pg = fastify.pg;

  fastify.get('/coa-templates', {
    schema: {
      response: { 200: z.object({ templates: z.array(TemplateSummarySchema) }) },
      tags: ['Chart of Accounts'],
      security: [{ bearerAuth: [] }],
    },
    preHandler: [requirePermission('accounting.coa.read')],
  }, async () => ({
    templates: CHART_TEMPLATES.map(templateSummary),
  }));

  fastify.get('/coa-templates/:code', {
    schema: {
      params: z.object({ code: z.string().min(1).max(50) }),
      response: {
        200: TemplateSummarySchema.extend({ accounts: z.array(RowSummarySchema) }),
        404: RefusalSchema,
      },
      tags: ['Chart of Accounts'],
      security: [{ bearerAuth: [] }],
    },
    preHandler: [requirePermission('accounting.coa.read')],
  }, async (request: FastifyRequest, reply: FastifyReply) => {
    const { code } = request.params as { code: string };
    const template = findTemplate(code);
    if (!template) return reply.code(404).send(refusal('chart_template_not_found', `No template ${code}`, { code }));
    return { ...templateSummary(template), accounts: template.rows.map(summary) };
  });

  fastify.get('/entities/:entityId/accounts/export', {
    schema: {
      params: EntityParams,
      response: { 200: z.object({ csv: z.string(), count: z.number().int() }) },
      tags: ['Chart of Accounts'],
      security: [{ bearerAuth: [] }],
    },
    preHandler: [requireEntityContext, requirePermission('accounting.coa.read')],
  }, async (request: FastifyRequest) => {
    const rows = await loadChart(pg, (request.params as { entityId: string }).entityId);
    return { csv: chartToCsv(rows), count: rows.length };
  });

  fastify.post('/entities/:entityId/accounts/import', {
    schema: {
      params: EntityParams,
      body: ImportBodySchema,
      response: {
        200: z.object({
          dryRun: z.boolean(), created: z.number().int(), activeFrom: z.string(),
          accounts: z.array(RowSummarySchema), problems: z.array(ProblemSchema),
        }),
        400: RefusalSchema.extend({ problems: z.array(ProblemSchema).optional() }),
        404: RefusalSchema,
        409: RefusalSchema,
      },
      tags: ['Chart of Accounts'],
      security: [{ bearerAuth: [] }],
    },
    preHandler: [requireEntityContext, requirePermission('accounting.coa.manage')],
  }, async (request: FastifyRequest, reply: FastifyReply) => {
    const { entityId } = request.params as { entityId: string };
    const body = request.body as z.infer<typeof ImportBodySchema>;
    const { template: templateCode, csv, dryRun } = body;
    const { tenantId, userId } = request.tenantContext!;

    let rows: ChartRow[];
    let problems: RowProblem[] = [];
    // Lines as the user sees them: CSV rows from line 2 (after the header), template rows by position.
    let lineOf = (i: number) => i + 1;
    if (templateCode !== undefined) {
      const template = findTemplate(templateCode);
      if (!template) return reply.code(404).send(refusal('chart_template_not_found', `No template ${templateCode}`, { code: templateCode }));
      rows = template.rows;
    } else {
      const parsed = chartFromCsv(csv!);
      rows = parsed.rows;
      problems = parsed.problems;
      lineOf = (i) => parsed.lines[i] ?? i + 2;
      if (rows.length === 0 && problems.length === 0) problems.push({ line: 1, code: '', message: 'The file has no accounts' });
    }

    const existing = await pg.query(
      `SELECT a.code, a.account_type AS "accountType" FROM account a
       JOIN chart_of_accounts coa ON coa.id = a.chart_of_accounts_id AND coa.legal_entity_id = $1 AND coa.is_active`,
      [entityId]
    );
    problems.push(...chartProblems(rows, existing.rows, lineOf));
    const restrictions = [...new Set(rows.map((r) => r.currencyRestriction).filter((c): c is string => c !== null))];
    const notInUse = restrictions.length > 0 ? await currenciesNotInUse(pg, tenantId, restrictions) : [];
    rows.forEach((r, i) => {
      if (r.currencyRestriction && notInUse.includes(r.currencyRestriction)) {
        problems.push({ line: lineOf(i), code: r.code, message: `${r.currencyRestriction} is not a currency this company uses` });
      }
    });
    problems.sort((a, b) => a.line - b.line);

    let activeFrom = body.activeFrom;
    if (!activeFrom) {
      const first = await pg.query('SELECT min(start_date)::text AS start FROM fiscal_calendar WHERE legal_entity_id = $1', [entityId]);
      activeFrom = first.rows[0]?.start ?? `${new Date().getUTCFullYear()}-01-01`;
    }

    const ordered = problems.length === 0 ? parentsFirst(rows) : rows;
    if (dryRun) return { dryRun: true, created: 0, activeFrom: activeFrom!, accounts: ordered.map(summary), problems };
    if (problems.length > 0) {
      return reply.code(400).send({
        ...refusal('chart_import_problems', `${problems.length} problem${problems.length === 1 ? '' : 's'}: nothing was added`, { count: problems.length }),
        problems,
      });
    }

    await pg.transaction(async (client) => {
      // Lock the entity's chart so two imports don't both pass the code check.
      await client.query(`SELECT pg_advisory_xact_lock(hashtext('coa:' || $1))`, [entityId]);
      const again = await client.query(
        `SELECT a.code FROM account a JOIN chart_of_accounts coa ON coa.id = a.chart_of_accounts_id AND coa.legal_entity_id = $1 AND coa.is_active
         WHERE a.code = ANY($2)`,
        [entityId, ordered.map((r) => r.code)]
      );
      if (again.rows.length > 0) throw Object.assign(new Error(`Account ${again.rows[0].code} was added meanwhile`), { statusCode: 409 });

      let coa = await client.query('SELECT id FROM chart_of_accounts WHERE legal_entity_id = $1 AND is_active = true ORDER BY created_at DESC LIMIT 1', [entityId]);
      if (coa.rows.length === 0) {
        coa = await client.query(
          `INSERT INTO chart_of_accounts (legal_entity_id, name, version, is_active, created_at, updated_at) VALUES ($1, $2, '1.0.0', true, NOW(), NOW()) RETURNING id`,
          [entityId, templateCode ? `${findTemplate(templateCode)!.name} chart` : 'Standard COA']
        );
      }
      const coaId = coa.rows[0].id as string;
      const base = await client.query('SELECT base_currency FROM legal_entity WHERE id = $1', [entityId]);
      const ids = new Map<string, string>(
        (await client.query(`SELECT code, id FROM account WHERE chart_of_accounts_id = $1`, [coaId])).rows.map((a) => [a.code, a.id])
      );
      for (const [index, r] of ordered.entries()) {
        const inserted = await client.query(
          `INSERT INTO account (chart_of_accounts_id, parent_id, code, name_en, name_ar, account_type, normal_balance, is_control_account, is_active,
             active_from, blocked_for_posting, reconciliation_required, currency_restriction, opening_balance_currency, sort_order,
             balance_sheet_classification, pl_classification, cash_flow_classification, oci_classification, created_at, updated_at, created_by, updated_by)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, true, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, NOW(), NOW(), $19, $19)
           RETURNING id`,
          [
            coaId, r.parentCode ? ids.get(r.parentCode) ?? null : null, r.code, r.nameEn, r.nameAr || r.nameEn, r.accountType, r.normalBalance,
            r.isControlAccount, activeFrom, r.blockedForPosting, r.reconciliationRequired, r.currencyRestriction, base.rows[0].base_currency, index,
            r.balanceSheetClassification, r.plClassification, r.cashFlowClassification, r.ociClassification, userId,
          ]
        );
        ids.set(r.code, inserted.rows[0].id);
      }
      // A template given to an empty chart becomes the entity's template.
      if (templateCode && existing.rows.length === 0) {
        await client.query('UPDATE legal_entity SET coa_template = $1 WHERE id = $2', [findTemplate(templateCode)!.code, entityId]);
      }
    });
    return { dryRun: false, created: ordered.length, activeFrom: activeFrom!, accounts: ordered.map(summary), problems: [] };
  });
}
