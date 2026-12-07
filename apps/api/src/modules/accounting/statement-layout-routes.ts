import { z } from 'zod';
import { requirePermission } from '../../middleware/auth.js';
import { requireEntityContext, requireTenantContext } from '../../middleware/tenant-context.js';
import { resolveAsOf, resolveStatementWindow } from './report-windows.js';
import {
  addEquityLayoutComparison, addLayoutComparison, buildLayoutStatement, cashReconciliation, cashReconciliationBody,
  equityLayoutBody, layoutBalances, layoutStatementBody, validateLayout,
  EQUITY_MOVEMENTS, LAYOUT_LINE_KINDS, LAYOUT_STATEMENTS, type LayoutStatementKind, type StatementLayoutLine,
} from './statement-layout.js';
import { comparisonDate, comparisonWindow, POINT_COMPARISONS, type Query } from './statements.js';
import { outputDifferences, outputHash } from './statement-run.js';

const dateSchema = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Invalid date format');
const FRAMEWORKS = ['IFRS', 'IFRS_SMES', 'LOCAL_GAAP'] as const;

const LayoutLineSchema = z.object({
  code: z.string().min(1).max(100),
  label: z.string().min(1).max(255),
  labelAr: z.string().max(255).nullable().optional(),
  kind: z.enum(LAYOUT_LINE_KINDS),
  level: z.number().int().min(0).max(5).optional(),
  balance: z.enum(['DEBIT', 'CREDIT']).optional(),
  accountRanges: z.array(z.object({ from: z.string().min(1).max(50), to: z.string().min(1).max(50) })).max(100).optional(),
  accountIds: z.array(z.string().uuid()).max(1000).optional(),
  showAccounts: z.boolean().optional(),
  formula: z.array(z.object({ line: z.string().min(1).max(100), sign: z.union([z.literal(1), z.literal(-1)]) })).max(200).optional(),
  // Cash flow: a CASH_BALANCE line's cash at the start or the end of the window.
  cash: z.enum(['OPENING', 'CLOSING']).optional(),
  // Changes in equity: the column also takes the unclosed earnings.
  unclosedEarnings: z.boolean().optional(),
});

const LayoutSummarySchema = z.object({
  id: z.string().uuid(),
  // ENTITY: the entity's own layout; TENANT: a template every entity of the tenant can run.
  scope: z.enum(['ENTITY', 'TENANT']),
  code: z.string(),
  version: z.number().int(),
  statement: z.enum(LAYOUT_STATEMENTS),
  name: z.string(),
  nameAr: z.string().nullable(),
  framework: z.enum(FRAMEWORKS).nullable(),
  // The dates the version is in force (null: open-ended).
  effectiveFrom: z.string().nullable(),
  effectiveTo: z.string().nullable(),
  // An entity layout copied from a template: the template version it came from.
  copiedFromTemplateId: z.string().uuid().nullable(),
  createdBy: z.string().uuid(),
  createdAt: z.string(),
});
const LayoutSchema = LayoutSummarySchema.extend({ lines: z.array(LayoutLineSchema) });

const ComparisonColumns = {
  comparativeAmount: z.number().optional(),
  variance: z.number().optional(),
  variancePercent: z.number().nullable().optional(),
};
const ReportLineSchema = z.object({
  code: z.string(),
  label: z.string(),
  labelAr: z.string().nullable(),
  kind: z.enum(LAYOUT_LINE_KINDS),
  level: z.number().int(),
  // Null on a heading.
  amount: z.number().nullable(),
  ...ComparisonColumns,
  accounts: z.array(z.object({
    accountId: z.string().uuid(), accountCode: z.string(), accountName: z.string(), amount: z.number(), ...ComparisonColumns,
  })).optional(),
});
const LayoutReportBodySchema = z.object({
  reportDate: z.string().optional(),
  fromDate: z.string().optional(),
  toDate: z.string().optional(),
  lines: z.array(ReportLineSchema),
  // Accounts with a balance that no line picks up (balance: debit - credit).
  unmappedAccounts: z.array(z.object({ accountId: z.string().uuid(), accountCode: z.string(), accountName: z.string(), balance: z.number() })),
  complete: z.boolean(),
  // Cash flow: the cash effect of every non-cash account against the change in cash.
  cash: z.object({
    opening: z.number(), netChange: z.number(), closing: z.number(), difference: z.number(), balanced: z.boolean(),
  }).optional(),
});

// Changes in equity: the layout's lines are columns, each with the statement's movements.
const MovementsShape = Object.fromEntries(EQUITY_MOVEMENTS.map((k) => [k, z.number()])) as Record<(typeof EQUITY_MOVEMENTS)[number], z.ZodNumber>;
const VarianceSchema = z.object({ amount: z.number(), percent: z.number().nullable() });
const EquityComponentSchema = z.object({
  accountId: z.string().uuid().nullable(),
  accountCode: z.string().nullable(),
  name: z.string(),
  ...MovementsShape,
  comparative: z.object(MovementsShape).optional(),
  variance: z.record(z.string(), VarianceSchema).optional(),
});
const EquityLayoutBodySchema = z.object({
  fromDate: z.string(),
  toDate: z.string(),
  columns: z.array(z.object({
    code: z.string(),
    label: z.string(),
    labelAr: z.string().nullable(),
    kind: z.enum(['ACCOUNTS', 'TOTAL']),
    level: z.number().int(),
    ...MovementsShape,
    comparative: z.object(MovementsShape).optional(),
    variance: z.record(z.string(), VarianceSchema).optional(),
    components: z.array(EquityComponentSchema).optional(),
  })),
  // Components with movements that no column takes.
  unmappedComponents: z.array(EquityComponentSchema),
  complete: z.boolean(),
  // The whole statement, whatever the columns hold.
  total: z.object(MovementsShape),
});

const ErrorSchema = z.object({ error: z.string() });

type LayoutRow = {
  id: string; legal_entity_id: string | null; code: string; version: number; statement: LayoutStatementKind; name: string; name_ar: string | null;
  framework: (typeof FRAMEWORKS)[number] | null; effective_from: string | null; effective_to: string | null;
  copied_from_template_id: string | null;
  lines?: StatementLayoutLine[]; created_by: string; created_at: Date;
};
const LAYOUT_COLUMNS = `id, legal_entity_id, code, version, statement, name, name_ar, framework,
  effective_from::text AS effective_from, effective_to::text AS effective_to, copied_from_template_id, created_by, created_at`;
const summary = (r: LayoutRow) => ({
  id: r.id, scope: (r.legal_entity_id === null ? 'TENANT' : 'ENTITY') as 'TENANT' | 'ENTITY', code: r.code, version: r.version, statement: r.statement, name: r.name, nameAr: r.name_ar,
  framework: r.framework, effectiveFrom: r.effective_from, effectiveTo: r.effective_to,
  copiedFromTemplateId: r.copied_from_template_id, createdBy: r.created_by, createdAt: new Date(r.created_at).toISOString(),
});

const SaveLayoutSchema = z.object({
  code: z.string().min(1).max(50).regex(/^[A-Za-z0-9_.-]+$/, 'Use letters, digits, ".", "_" and "-"'),
  statement: z.enum(LAYOUT_STATEMENTS),
  name: z.string().min(1).max(255),
  nameAr: z.string().max(255).nullable().optional(),
  framework: z.enum(FRAMEWORKS).nullable().optional(),
  // The dates this version is in force; either end may be left open. A report
  // run without a version uses the latest version in force on its date.
  effectiveFrom: dateSchema.nullable().optional(),
  effectiveTo: dateSchema.nullable().optional(),
  lines: z.array(LayoutLineSchema).min(1).max(500),
});
type SaveLayout = {
  code: string; statement: LayoutStatementKind; name: string; nameAr?: string | null; framework?: string | null;
  effectiveFrom?: string | null; effectiveTo?: string | null; lines: StatementLayoutLine[];
};

/**
 * The entity's layouts of a code when it has any, else the tenant's template
 * of that code: a SQL condition on statement_layout, for tenant $1, entity $2
 * and code $3.
 */
const APPLICABLE = `tenant_id = $1 AND code = $3 AND legal_entity_id IS NOT DISTINCT FROM (
  SELECT CASE WHEN EXISTS (SELECT 1 FROM statement_layout WHERE legal_entity_id = $2 AND code = $3) THEN $2::uuid END)`;

/**
 * Statement layouts (docs/phase-0/04_ACCOUNTING_ENGINE_SPEC.md §8.2): an
 * entity's own presentation of a statement, or a tenant-wide template every
 * entity can run (an entity's layout under the same code takes its place),
 * versioned, and the statement run on one.
 */
export async function statementLayoutRoutes(fastify: any) {
  /**
   * Saves a layout as the next version of its code: an entity's (entityId) or
   * the tenant's template (entityId null). A code stays on one statement
   * across the template and the entities' layouts, since an entity's layout
   * takes the template's place. `copiedFrom`: the template it was copied from.
   */
  async function saveLayout(request: any, reply: any, entityId: string | null, body: SaveLayout, copiedFrom: string | null = null) {
    const tenantId = request.tenantContext!.tenantId as string;

    const known = entityId === null ? null : new Set<string>((await fastify.pg.query(
      `SELECT a.id FROM account a JOIN chart_of_accounts c ON c.id = a.chart_of_accounts_id WHERE c.legal_entity_id = $1`,
      [entityId]
    )).rows.map((r: { id: string }) => r.id));
    const problems = validateLayout(body.lines, known, body.statement);
    if (body.effectiveFrom && body.effectiveTo && body.effectiveTo < body.effectiveFrom) {
      problems.push(`effectiveTo ${body.effectiveTo} is before effectiveFrom ${body.effectiveFrom}`);
    }
    if (problems.length > 0) {
      reply.code(400).send({ error: `The layout has ${problems.length} problem${problems.length === 1 ? '' : 's'}: ${problems.join('; ')}`, problems });
      return;
    }

    // A template's code against every entity's layouts; an entity's against its own and the template.
    const clash = await fastify.pg.query(
      `SELECT statement FROM statement_layout
       WHERE tenant_id = $1 AND code = $2 AND statement <> $4
         AND ($3::uuid IS NULL OR legal_entity_id = $3::uuid OR legal_entity_id IS NULL)
       LIMIT 1`,
      [tenantId, body.code, entityId, body.statement]
    );
    if (clash.rows.length > 0) {
      reply.code(400).send({ error: `Layout ${body.code} is a ${clash.rows[0].statement} layout; its versions cannot change statement` });
      return;
    }

    try {
      const saved = await fastify.pg.query(
        `INSERT INTO statement_layout (tenant_id, legal_entity_id, code, version, statement, name, name_ar, framework, lines, created_by,
           effective_from, effective_to, copied_from_template_id)
         SELECT $1::uuid, $2::uuid, $3::varchar, COALESCE(MAX(version), 0) + 1, $4, $5, $6, $7, $8::jsonb, $9::uuid, $10::date, $11::date, $12::uuid
         FROM statement_layout
         WHERE tenant_id = $1::uuid AND legal_entity_id IS NOT DISTINCT FROM $2::uuid AND code = $3::varchar
         RETURNING ${LAYOUT_COLUMNS}, lines`,
        [
          tenantId, entityId, body.code, body.statement, body.name, body.nameAr ?? null,
          body.framework ?? null, JSON.stringify(body.lines), request.user.userId,
          body.effectiveFrom ?? null, body.effectiveTo ?? null, copiedFrom,
        ]
      );
      const row = saved.rows[0] as LayoutRow;
      reply.code(201).send({ ...summary(row), lines: row.lines });
    } catch (err: any) {
      if (err?.code === '23505') {
        reply.code(409).send({ error: `Another version of layout ${body.code} was saved at the same time; save again` });
        return;
      }
      throw err;
    }
  }

  const SaveResponses = {
    201: LayoutSchema,
    400: ErrorSchema.extend({ problems: z.array(z.string()).optional() }),
    409: ErrorSchema,
  };

  // ---- Tenant templates ----

  // A template picks accounts by code range only (account ids belong to one entity's chart).
  fastify.post('/statement-layout-templates', {
    schema: { body: SaveLayoutSchema, response: SaveResponses, tags: ['Reporting'], security: [{ bearerAuth: [] }] },
    preHandler: [requireTenantContext, requirePermission('accounting.coa.manage')],
  }, async (request: any, reply: any) => saveLayout(request, reply, null, request.body));

  // The latest version of each template, or every version of one code.
  fastify.get('/statement-layout-templates', {
    schema: {
      querystring: z.object({ code: z.string().max(50).optional(), statement: z.enum(LAYOUT_STATEMENTS).optional() }),
      response: { 200: z.object({ layouts: z.array(LayoutSummarySchema) }) },
      tags: ['Reporting'],
      security: [{ bearerAuth: [] }],
    },
    preHandler: [requireTenantContext, requirePermission('accounting.report.view')],
  }, async (request: any, reply: any) => {
    const { code, statement } = request.query;
    const result = await fastify.pg.query(
      `SELECT ${code ? '' : 'DISTINCT ON (code)'} ${LAYOUT_COLUMNS} FROM statement_layout
       WHERE tenant_id = $1 AND legal_entity_id IS NULL AND ($2::text IS NULL OR code = $2) AND ($3::text IS NULL OR statement = $3)
       ORDER BY code, version DESC`,
      [request.tenantContext!.tenantId, code ?? null, statement ?? null]
    );
    reply.send({ layouts: result.rows.map(summary) });
  });

  fastify.get('/statement-layout-templates/:templateId', {
    schema: {
      params: z.object({ templateId: z.string().uuid() }),
      response: { 200: LayoutSchema, 404: ErrorSchema },
      tags: ['Reporting'],
      security: [{ bearerAuth: [] }],
    },
    preHandler: [requireTenantContext, requirePermission('accounting.report.view')],
  }, async (request: any, reply: any) => {
    const result = await fastify.pg.query(
      `SELECT ${LAYOUT_COLUMNS}, lines FROM statement_layout WHERE id = $1 AND tenant_id = $2 AND legal_entity_id IS NULL`,
      [request.params.templateId, request.tenantContext!.tenantId]
    );
    if (result.rows.length === 0) {
      reply.code(404).send({ error: 'Statement layout template not found' });
      return;
    }
    const row = result.rows[0] as LayoutRow;
    reply.send({ ...summary(row), lines: row.lines });
  });

  // ---- Entity layouts ----
  // Saving under a new code makes version 1; under an existing code, the next
  // version. Versions never change, so a report can be produced again from
  // the version it named.
  fastify.post('/entities/:entityId/statement-layouts', {
    schema: {
      params: z.object({ entityId: z.string().uuid() }),
      body: SaveLayoutSchema,
      response: SaveResponses,
      tags: ['Reporting'],
      security: [{ bearerAuth: [] }],
    },
    preHandler: [requireEntityContext, requirePermission('accounting.coa.manage')],
  }, async (request: any, reply: any) => saveLayout(request, reply, request.params.entityId, request.body));

  // Copies a tenant template into the entity's own layout, to adapt it: its
  // lines, statement, names and framework, as the entity's next version of
  // the code (the template's own by default, so the copy takes the
  // template's place for the entity). Effective dates are the template's
  // unless given. The copy names the template version it came from.
  fastify.post('/entities/:entityId/statement-layouts/from-template', {
    schema: {
      params: z.object({ entityId: z.string().uuid() }),
      body: z.object({
        templateId: z.string().uuid(),
        code: SaveLayoutSchema.shape.code.optional(),
        name: SaveLayoutSchema.shape.name.optional(),
        nameAr: SaveLayoutSchema.shape.nameAr,
        effectiveFrom: SaveLayoutSchema.shape.effectiveFrom,
        effectiveTo: SaveLayoutSchema.shape.effectiveTo,
      }),
      response: { ...SaveResponses, 404: ErrorSchema },
      tags: ['Reporting'],
      security: [{ bearerAuth: [] }],
    },
    preHandler: [requireEntityContext, requirePermission('accounting.coa.manage')],
  }, async (request: any, reply: any) => {
    const { templateId, code, name, nameAr, effectiveFrom, effectiveTo } = request.body;
    const found = await fastify.pg.query(
      `SELECT ${LAYOUT_COLUMNS}, lines FROM statement_layout WHERE id = $1 AND tenant_id = $2 AND legal_entity_id IS NULL`,
      [templateId, request.tenantContext!.tenantId]
    );
    if (found.rows.length === 0) {
      reply.code(404).send({ error: 'Statement layout template not found' });
      return;
    }
    const t = found.rows[0] as LayoutRow & { lines: StatementLayoutLine[] };
    const pick = <V>(given: V | undefined, template: V) => (given === undefined ? template : given);
    await saveLayout(request, reply, request.params.entityId, {
      code: code ?? t.code,
      statement: t.statement,
      name: name ?? t.name,
      nameAr: pick(nameAr, t.name_ar),
      framework: t.framework,
      effectiveFrom: pick(effectiveFrom, t.effective_from),
      effectiveTo: pick(effectiveTo, t.effective_to),
      lines: t.lines,
    }, t.id);
  });

  // The layouts the entity can run: the latest version of each of its own,
  // and of each template it has no layout of its own for. With code: every
  // version of the one that applies.
  fastify.get('/entities/:entityId/statement-layouts', {
    schema: {
      params: z.object({ entityId: z.string().uuid() }),
      querystring: z.object({ code: z.string().max(50).optional(), statement: z.enum(LAYOUT_STATEMENTS).optional() }),
      response: { 200: z.object({ layouts: z.array(LayoutSummarySchema) }) },
      tags: ['Reporting'],
      security: [{ bearerAuth: [] }],
    },
    preHandler: [requireEntityContext, requirePermission('accounting.report.view')],
  }, async (request: any, reply: any) => {
    const { entityId } = request.params;
    const { code, statement } = request.query;
    const tenantId = request.tenantContext!.tenantId;
    const result = code
      ? await fastify.pg.query(
        `SELECT ${LAYOUT_COLUMNS} FROM statement_layout
         WHERE ${APPLICABLE} AND ($4::text IS NULL OR statement = $4)
         ORDER BY version DESC`,
        [tenantId, entityId, code, statement ?? null])
      : await fastify.pg.query(
        // The entity's own sort before the template of the same code.
        `SELECT DISTINCT ON (code) ${LAYOUT_COLUMNS} FROM statement_layout
         WHERE tenant_id = $1 AND (legal_entity_id = $2 OR legal_entity_id IS NULL) AND ($3::text IS NULL OR statement = $3)
         ORDER BY code, legal_entity_id IS NULL, version DESC`,
        [tenantId, entityId, statement ?? null]);
    reply.send({ layouts: result.rows.map(summary) });
  });

  fastify.get('/entities/:entityId/statement-layouts/:layoutId', {
    schema: {
      params: z.object({ entityId: z.string().uuid(), layoutId: z.string().uuid() }),
      response: { 200: LayoutSchema, 404: ErrorSchema },
      tags: ['Reporting'],
      security: [{ bearerAuth: [] }],
    },
    preHandler: [requireEntityContext, requirePermission('accounting.report.view')],
  }, async (request: any, reply: any) => {
    const { entityId, layoutId } = request.params;
    // The entity's own layouts and the tenant's templates.
    const result = await fastify.pg.query(
      `SELECT ${LAYOUT_COLUMNS}, lines FROM statement_layout
       WHERE id = $1 AND tenant_id = $3 AND (legal_entity_id = $2 OR legal_entity_id IS NULL)`,
      [layoutId, entityId, request.tenantContext!.tenantId]
    );
    if (result.rows.length === 0) {
      reply.code(404).send({ error: 'Statement layout not found' });
      return;
    }
    const row = result.rows[0] as LayoutRow;
    reply.send({ ...summary(row), lines: row.lines });
  });

  type Window = { fromDate?: string; toDate: string };
  type Options = {
    version?: number; periodId?: string; accountingDate?: string; yearToDate?: boolean;
    fromDate?: string; toDate?: string; currency?: string; compareTo?: (typeof POINT_COMPARISONS)[number];
  };
  type Prepared = {
    layout: LayoutRow & { lines: StatementLayoutLine[] };
    statement: LayoutStatementKind;
    baseCurrency: string;
    window: Window;
    comparison: Window | null;
  };

  /**
   * Settles what a report runs on: its statement (a code is on one statement
   * across the template and the entities' layouts), the date or window, the
   * layout version, and the comparison's date or window. Without a version:
   * the latest version in force on the report's date (the balance sheet's
   * date, or a window's last day), the entity's own when one is in force,
   * else the tenant's template. With a version: that version of the entity's
   * own layout of the code, else of the template, whatever its dates.
   */
  async function prepareReport(request: any, entityId: string, code: string, o: Options): Promise<Prepared | { status: 400 | 404; error: string }> {
    const tenantId = request.tenantContext!.tenantId;
    const kind = await fastify.pg.query(
      `SELECT statement FROM statement_layout
       WHERE tenant_id = $1 AND code = $2 AND (legal_entity_id = $3 OR legal_entity_id IS NULL) LIMIT 1`,
      [tenantId, code, entityId]
    );
    if (kind.rows.length === 0) return { status: 404, error: `No statement layout ${code}` };
    const statement = kind.rows[0].statement as LayoutStatementKind;

    const entity = await fastify.pg.query('SELECT base_currency FROM legal_entity WHERE id = $1', [entityId]);
    const baseCurrency = entity.rows[0].base_currency as string;
    if (o.currency && o.currency !== baseCurrency) {
      return { status: 400, error: `Statements are only available in the entity's functional currency (${baseCurrency})` };
    }

    let window: Window;
    if (statement === 'BALANCE_SHEET') {
      if (o.yearToDate || o.fromDate || o.toDate) {
        return { status: 400, error: 'A balance sheet layout reports as of a date: pass periodId or accountingDate' };
      }
      const resolved = await resolveAsOf(fastify, entityId, o.periodId, o.accountingDate);
      if ('error' in resolved) return { status: 400, error: resolved.error };
      window = { toDate: resolved.asOf };
    } else {
      const resolved = await resolveStatementWindow(fastify, entityId, o);
      if ('error' in resolved) return { status: 400, error: resolved.error };
      window = resolved;
    }

    const found = o.version
      ? await fastify.pg.query(
        `SELECT ${LAYOUT_COLUMNS}, lines FROM statement_layout WHERE ${APPLICABLE} AND version = $4`,
        [tenantId, entityId, code, o.version])
      : await fastify.pg.query(
        // The entity's own sort before the template.
        `SELECT ${LAYOUT_COLUMNS}, lines FROM statement_layout
         WHERE tenant_id = $1 AND code = $3 AND (legal_entity_id = $2 OR legal_entity_id IS NULL)
           AND (effective_from IS NULL OR effective_from <= $4::date)
           AND (effective_to IS NULL OR effective_to >= $4::date)
         ORDER BY legal_entity_id IS NULL, version DESC LIMIT 1`,
        [tenantId, entityId, code, window.toDate]);
    if (found.rows.length === 0) {
      return { status: 404, error: o.version ? `Layout ${code} has no version ${o.version}` : `No version of layout ${code} is in force on ${window.toDate}` };
    }

    let comparison: Window | null = null;
    if (o.compareTo) {
      const q: Query = (sql, params) => fastify.pg.query(sql, params);
      const other = statement === 'BALANCE_SHEET'
        ? await comparisonDate(q, entityId, window.toDate, o.compareTo)
        : await comparisonWindow(q, entityId, window.fromDate!, window.toDate, o.compareTo);
      if ('error' in other) return { status: 400, error: other.error };
      comparison = 'date' in other ? { toDate: other.date } : other;
    }
    return { layout: found.rows[0], statement, baseCurrency, window, comparison };
  }

  /** The report body of a prepared run: the same inputs always give the same body for the same ledger. */
  async function buildReport(entityId: string, p: Prepared) {
    const { layout, statement, window, comparison } = p;
    const q: Query = (sql, params) => fastify.pg.query(sql, params);
    const { createdBy: _by, createdAt: _at, ...layoutSummary } = summary(layout);
    const head = { layout: layoutSummary, currency: p.baseCurrency };

    if (statement === 'CHANGES_IN_EQUITY') {
      const equity = await equityLayoutBody(q, entityId, layout.lines, window.fromDate!, window.toDate);
      if (!comparison) return { ...head, ...equity };
      const comparative = await equityLayoutBody(q, entityId, layout.lines, comparison.fromDate!, comparison.toDate);
      return { ...head, ...addEquityLayoutComparison(equity, comparative), comparative };
    }
    const run = async (w: Window) => {
      const { balances, cash } = await layoutBalances(q, entityId, statement, w);
      const body = layoutStatementBody(buildLayoutStatement(layout.lines, balances, cash));
      const dates = statement === 'BALANCE_SHEET' ? { reportDate: w.toDate } : { fromDate: w.fromDate!, toDate: w.toDate };
      return { ...dates, ...body, ...(cash ? { cash: cashReconciliationBody(cashReconciliation(balances, cash)) } : {}) };
    };
    const body = await run(window);
    if (!comparison) return { ...head, ...body };
    const comparative = await run(comparison);
    return { ...head, ...addLayoutComparison(body, comparative), comparative };
  }

  const LayoutReportSchema = z.union([
    LayoutReportBodySchema.extend({
      layout: LayoutSummarySchema.omit({ createdBy: true, createdAt: true }),
      currency: z.string(),
      comparative: LayoutReportBodySchema.optional(),
    }),
    EquityLayoutBodySchema.extend({
      layout: LayoutSummarySchema.omit({ createdBy: true, createdAt: true }),
      currency: z.string(),
      comparative: EquityLayoutBodySchema.optional(),
    }),
  ]);
  const ReportOptionsShape = {
    version: z.coerce.number().int().positive().optional(),
    periodId: z.string().uuid().optional(),
    accountingDate: dateSchema.optional(),
    fromDate: dateSchema.optional(),
    toDate: dateSchema.optional(),
    currency: z.string().length(3).optional(),
    compareTo: z.enum(POINT_COMPARISONS).optional(),
  };

  // A statement on a layout (see prepareReport for the version it runs). A
  // balance sheet layout takes the balance sheet's date options, the others
  // the P&L's window options; compareTo as on those statements, on the same
  // layout version. The response names the layout version, so the report can
  // be run again; POST .../runs saves the run.
  fastify.get('/entities/:entityId/reports/statement-layouts/:code', {
    schema: {
      params: z.object({ entityId: z.string().uuid(), code: z.string().min(1).max(50) }),
      querystring: z.object({
        ...ReportOptionsShape,
        // Not on a balance sheet layout.
        yearToDate: z.enum(['true', 'false']).optional().transform((v) => v === 'true'),
      }),
      response: { 200: LayoutReportSchema, 400: ErrorSchema, 404: ErrorSchema },
      tags: ['Reporting'],
      security: [{ bearerAuth: [] }],
    },
    preHandler: [requireEntityContext, requirePermission('accounting.report.view')],
  }, async (request: any, reply: any) => {
    const { entityId, code } = request.params;
    const prepared = await prepareReport(request, entityId, code, request.query);
    if ('error' in prepared) {
      reply.code(prepared.status).send({ error: prepared.error });
      return;
    }
    reply.send(await buildReport(entityId, prepared));
  });

  // ---- Saved runs (F-33: parameters recorded, reproducibility) ----

  const RunSummarySchema = z.object({
    id: z.string().uuid(),
    layoutId: z.string().uuid(),
    layoutCode: z.string(),
    layoutVersion: z.number().int(),
    layoutScope: z.enum(['ENTITY', 'TENANT']),
    statement: z.enum(LAYOUT_STATEMENTS),
    parameters: z.object({
      // The options as given.
      requested: z.record(z.string(), z.unknown()),
      // What they came to: the report's date or window, and the comparison's.
      window: z.object({ fromDate: z.string().optional(), toDate: z.string() }),
      comparison: z.object({ fromDate: z.string().optional(), toDate: z.string() }).nullable(),
    }),
    currency: z.string(),
    // SHA-256 of the output's canonical JSON.
    outputHash: z.string(),
    createdBy: z.string().uuid(),
    createdAt: z.string(),
  });
  type RunRow = {
    id: string; layout_id: string; layout_code: string; layout_version: number; layout_entity_id: string | null;
    statement: LayoutStatementKind; parameters: any; currency: string; output_hash: string; created_by: string; created_at: Date;
    output?: unknown;
  };
  const RUN_COLUMNS = `r.id, r.layout_id, r.layout_code, r.layout_version, l.legal_entity_id AS layout_entity_id, r.statement,
    r.parameters, r.currency, r.output_hash, r.created_by, r.created_at`;
  const runSummary = (r: RunRow) => ({
    id: r.id, layoutId: r.layout_id, layoutCode: r.layout_code, layoutVersion: r.layout_version,
    layoutScope: (r.layout_entity_id === null ? 'TENANT' : 'ENTITY') as 'TENANT' | 'ENTITY',
    statement: r.statement, parameters: r.parameters, currency: r.currency, outputHash: r.output_hash,
    createdBy: r.created_by, createdAt: new Date(r.created_at).toISOString(),
  });
  const findRun = async (request: any, entityId: string, runId: string, withOutput: boolean): Promise<RunRow | undefined> =>
    (await fastify.pg.query(
      `SELECT ${RUN_COLUMNS}${withOutput ? ', r.output' : ''} FROM statement_run r JOIN statement_layout l ON l.id = r.layout_id
       WHERE r.id = $1 AND r.legal_entity_id = $2 AND r.tenant_id = $3`,
      [runId, entityId, request.tenantContext!.tenantId]
    )).rows[0];

  // Runs the report as GET .../reports/statement-layouts/:code would and
  // saves the run: the layout version, the options and the dates they came
  // to, and the output with its hash. Saved runs never change.
  fastify.post('/entities/:entityId/reports/statement-layouts/:code/runs', {
    schema: {
      params: z.object({ entityId: z.string().uuid(), code: z.string().min(1).max(50) }),
      body: z.object({ ...ReportOptionsShape, yearToDate: z.boolean().optional() }).default({}),
      response: { 201: z.object({ run: RunSummarySchema, report: LayoutReportSchema }), 400: ErrorSchema, 404: ErrorSchema },
      tags: ['Reporting'],
      security: [{ bearerAuth: [] }],
    },
    preHandler: [requireEntityContext, requirePermission('report.run.create')],
  }, async (request: any, reply: any) => {
    const { entityId, code } = request.params;
    const options = request.body ?? {};
    const prepared = await prepareReport(request, entityId, code, options);
    if ('error' in prepared) {
      reply.code(prepared.status).send({ error: prepared.error });
      return;
    }
    const report = await buildReport(entityId, prepared);
    const parameters = { requested: options, window: prepared.window, comparison: prepared.comparison };
    const saved = await fastify.pg.query(
      `INSERT INTO statement_run (tenant_id, legal_entity_id, layout_id, layout_code, layout_version, statement, parameters,
         currency, output, output_hash, created_by)
       VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb, $8, $9::jsonb, $10, $11)
       RETURNING id`,
      [
        request.tenantContext!.tenantId, entityId, prepared.layout.id, prepared.layout.code, prepared.layout.version,
        prepared.statement, JSON.stringify(parameters), prepared.baseCurrency, JSON.stringify(report), outputHash(report),
        request.user.userId,
      ]
    );
    const run = await findRun(request, entityId, saved.rows[0].id, false);
    reply.code(201).send({ run: runSummary(run!), report });
  });

  // The entity's saved runs, newest first, without their output.
  fastify.get('/entities/:entityId/statement-runs', {
    schema: {
      params: z.object({ entityId: z.string().uuid() }),
      querystring: z.object({
        code: z.string().max(50).optional(),
        limit: z.coerce.number().int().min(1).max(200).default(50),
        offset: z.coerce.number().int().min(0).default(0),
      }),
      response: { 200: z.object({ runs: z.array(RunSummarySchema) }) },
      tags: ['Reporting'],
      security: [{ bearerAuth: [] }],
    },
    preHandler: [requireEntityContext, requirePermission('accounting.report.view')],
  }, async (request: any, reply: any) => {
    const { entityId } = request.params;
    const { code, limit, offset } = request.query;
    const result = await fastify.pg.query(
      `SELECT ${RUN_COLUMNS} FROM statement_run r JOIN statement_layout l ON l.id = r.layout_id
       WHERE r.legal_entity_id = $1 AND r.tenant_id = $2 AND ($3::text IS NULL OR r.layout_code = $3)
       ORDER BY r.created_at DESC, r.id LIMIT $4 OFFSET $5`,
      [entityId, request.tenantContext!.tenantId, code ?? null, limit, offset]
    );
    reply.send({ runs: result.rows.map(runSummary) });
  });

  // A saved run with its output as it was produced.
  fastify.get('/entities/:entityId/statement-runs/:runId', {
    schema: {
      params: z.object({ entityId: z.string().uuid(), runId: z.string().uuid() }),
      response: { 200: z.object({ run: RunSummarySchema, report: LayoutReportSchema }), 404: ErrorSchema },
      tags: ['Reporting'],
      security: [{ bearerAuth: [] }],
    },
    preHandler: [requireEntityContext, requirePermission('accounting.report.view')],
  }, async (request: any, reply: any) => {
    const run = await findRun(request, request.params.entityId, request.params.runId, true);
    if (!run) {
      reply.code(404).send({ error: 'Statement run not found' });
      return;
    }
    reply.send({ run: runSummary(run), report: run.output });
  });

  // Runs a saved run again: the same layout version on the same dates (not
  // re-resolved from periods). matches says whether the output is the same;
  // differences lists where it is not (say, after a posting into a closed
  // window). Nothing is saved.
  fastify.post('/entities/:entityId/statement-runs/:runId/reproduce', {
    schema: {
      params: z.object({ entityId: z.string().uuid(), runId: z.string().uuid() }),
      response: {
        200: z.object({
          run: RunSummarySchema,
          matches: z.boolean(),
          outputHash: z.string(),
          // Paths of the values that differ from the saved output (at most 50).
          differences: z.array(z.string()),
          report: LayoutReportSchema,
        }),
        404: ErrorSchema,
      },
      tags: ['Reporting'],
      security: [{ bearerAuth: [] }],
    },
    preHandler: [requireEntityContext, requirePermission('accounting.report.view')],
  }, async (request: any, reply: any) => {
    const { entityId, runId } = request.params;
    const run = await findRun(request, entityId, runId, true);
    if (!run) {
      reply.code(404).send({ error: 'Statement run not found' });
      return;
    }
    const layout = (await fastify.pg.query(`SELECT ${LAYOUT_COLUMNS}, lines FROM statement_layout WHERE id = $1`, [run.layout_id])).rows[0];
    const report = await buildReport(entityId, {
      layout, statement: run.statement, baseCurrency: run.currency,
      window: run.parameters.window, comparison: run.parameters.comparison,
    });
    const hash = outputHash(report);
    reply.send({
      run: runSummary(run),
      matches: hash === run.output_hash,
      outputHash: hash,
      differences: hash === run.output_hash ? [] : outputDifferences(run.output, report),
      report,
    });
  });
}
