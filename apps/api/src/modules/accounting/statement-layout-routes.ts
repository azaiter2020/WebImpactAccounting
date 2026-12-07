import { z } from 'zod';
import { requirePermission } from '../../middleware/auth.js';
import { requireEntityContext } from '../../middleware/tenant-context.js';
import { resolveAsOf, resolveStatementWindow } from './report-windows.js';
import {
  addEquityLayoutComparison, addLayoutComparison, buildLayoutStatement, cashReconciliation, cashReconciliationBody,
  equityLayoutBody, layoutBalances, layoutStatementBody, validateLayout,
  EQUITY_MOVEMENTS, LAYOUT_LINE_KINDS, LAYOUT_STATEMENTS, type LayoutStatementKind, type StatementLayoutLine,
} from './statement-layout.js';
import { comparisonDate, comparisonWindow, POINT_COMPARISONS, type Query } from './statements.js';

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
  code: z.string(),
  version: z.number().int(),
  statement: z.enum(LAYOUT_STATEMENTS),
  name: z.string(),
  nameAr: z.string().nullable(),
  framework: z.enum(FRAMEWORKS).nullable(),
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
  id: string; code: string; version: number; statement: LayoutStatementKind; name: string; name_ar: string | null;
  framework: (typeof FRAMEWORKS)[number] | null; lines?: StatementLayoutLine[]; created_by: string; created_at: Date;
};
const LAYOUT_COLUMNS = 'id, code, version, statement, name, name_ar, framework, created_by, created_at';
const summary = (r: LayoutRow) => ({
  id: r.id, code: r.code, version: r.version, statement: r.statement, name: r.name, nameAr: r.name_ar,
  framework: r.framework, createdBy: r.created_by, createdAt: new Date(r.created_at).toISOString(),
});

/**
 * Statement layouts (docs/phase-0/04_ACCOUNTING_ENGINE_SPEC.md §8.2): an
 * entity's own presentation of the balance sheet or the P&L, versioned, and
 * the statement run on one.
 */
export async function statementLayoutRoutes(fastify: any) {
  // Saving under a new code makes version 1; under an existing code, the next
  // version. Versions never change, so a report can be produced again from
  // the version it named.
  fastify.post('/entities/:entityId/statement-layouts', {
    schema: {
      params: z.object({ entityId: z.string().uuid() }),
      body: z.object({
        code: z.string().min(1).max(50).regex(/^[A-Za-z0-9_.-]+$/, 'Use letters, digits, ".", "_" and "-"'),
        statement: z.enum(LAYOUT_STATEMENTS),
        name: z.string().min(1).max(255),
        nameAr: z.string().max(255).nullable().optional(),
        framework: z.enum(FRAMEWORKS).nullable().optional(),
        lines: z.array(LayoutLineSchema).min(1).max(500),
      }),
      response: {
        201: LayoutSchema,
        400: ErrorSchema.extend({ problems: z.array(z.string()).optional() }),
        409: ErrorSchema,
      },
      tags: ['Reporting'],
      security: [{ bearerAuth: [] }],
    },
    preHandler: [requireEntityContext, requirePermission('accounting.coa.manage')],
  }, async (request: any, reply: any) => {
    const { entityId } = request.params;
    const body = request.body as { code: string; statement: LayoutStatementKind; name: string; nameAr?: string | null; framework?: string | null; lines: StatementLayoutLine[] };

    const accounts = await fastify.pg.query(
      `SELECT a.id FROM account a JOIN chart_of_accounts c ON c.id = a.chart_of_accounts_id WHERE c.legal_entity_id = $1`,
      [entityId]
    );
    const problems = validateLayout(body.lines, new Set(accounts.rows.map((r: { id: string }) => r.id)), body.statement);
    if (problems.length > 0) {
      reply.code(400).send({ error: `The layout has ${problems.length} problem${problems.length === 1 ? '' : 's'}: ${problems.join('; ')}`, problems });
      return;
    }

    const existing = await fastify.pg.query(
      'SELECT statement FROM statement_layout WHERE legal_entity_id = $1 AND code = $2 LIMIT 1',
      [entityId, body.code]
    );
    if (existing.rows.length > 0 && existing.rows[0].statement !== body.statement) {
      reply.code(400).send({ error: `Layout ${body.code} is a ${existing.rows[0].statement} layout; its versions cannot change statement` });
      return;
    }

    try {
      const saved = await fastify.pg.query(
        `INSERT INTO statement_layout (tenant_id, legal_entity_id, code, version, statement, name, name_ar, framework, lines, created_by)
         SELECT $1::uuid, $2::uuid, $3::varchar, COALESCE(MAX(version), 0) + 1, $4, $5, $6, $7, $8::jsonb, $9::uuid
         FROM statement_layout WHERE legal_entity_id = $2::uuid AND code = $3::varchar
         RETURNING ${LAYOUT_COLUMNS}, lines`,
        [
          request.tenantContext!.tenantId, entityId, body.code, body.statement, body.name, body.nameAr ?? null,
          body.framework ?? null, JSON.stringify(body.lines), request.user.userId,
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
  });

  // The latest version of each layout, or every version of one code.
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
    const result = code
      ? await fastify.pg.query(
        `SELECT ${LAYOUT_COLUMNS} FROM statement_layout
         WHERE legal_entity_id = $1 AND code = $2 AND ($3::text IS NULL OR statement = $3)
         ORDER BY version DESC`,
        [entityId, code, statement ?? null])
      : await fastify.pg.query(
        `SELECT DISTINCT ON (code) ${LAYOUT_COLUMNS} FROM statement_layout
         WHERE legal_entity_id = $1 AND ($2::text IS NULL OR statement = $2)
         ORDER BY code, version DESC`,
        [entityId, statement ?? null]);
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
    const result = await fastify.pg.query(
      `SELECT ${LAYOUT_COLUMNS}, lines FROM statement_layout WHERE id = $1 AND legal_entity_id = $2`,
      [layoutId, entityId]
    );
    if (result.rows.length === 0) {
      reply.code(404).send({ error: 'Statement layout not found' });
      return;
    }
    const row = result.rows[0] as LayoutRow;
    reply.send({ ...summary(row), lines: row.lines });
  });

  // A statement on a layout: its latest version, or the version given. A
  // balance sheet layout takes the balance sheet's date options, the others
  // the P&L's window options; compareTo as on those statements.
  // The response names the layout version, so the report can be run again.
  fastify.get('/entities/:entityId/reports/statement-layouts/:code', {
    schema: {
      params: z.object({ entityId: z.string().uuid(), code: z.string().min(1).max(50) }),
      querystring: z.object({
        version: z.coerce.number().int().positive().optional(),
        periodId: z.string().uuid().optional(),
        accountingDate: dateSchema.optional(),
        // P&L layouts only.
        yearToDate: z.enum(['true', 'false']).optional().transform((v) => v === 'true'),
        fromDate: dateSchema.optional(),
        toDate: dateSchema.optional(),
        currency: z.string().length(3).optional(),
        compareTo: z.enum(POINT_COMPARISONS).optional(),
      }),
      response: {
        200: z.union([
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
        ]),
        400: ErrorSchema,
        404: ErrorSchema,
      },
      tags: ['Reporting'],
      security: [{ bearerAuth: [] }],
    },
    preHandler: [requireEntityContext, requirePermission('accounting.report.view')],
  }, async (request: any, reply: any) => {
    const { entityId, code } = request.params;
    const { version, periodId, accountingDate, yearToDate, fromDate, toDate, currency, compareTo } = request.query;

    const found = await fastify.pg.query(
      `SELECT ${LAYOUT_COLUMNS}, lines FROM statement_layout
       WHERE legal_entity_id = $1 AND code = $2 AND ($3::int IS NULL OR version = $3)
       ORDER BY version DESC LIMIT 1`,
      [entityId, code, version ?? null]
    );
    if (found.rows.length === 0) {
      reply.code(404).send({ error: version ? `Layout ${code} has no version ${version}` : `No statement layout ${code}` });
      return;
    }
    const layout = found.rows[0] as LayoutRow & { lines: StatementLayoutLine[] };

    const entity = await fastify.pg.query('SELECT base_currency FROM legal_entity WHERE id = $1', [entityId]);
    const baseCurrency = entity.rows[0].base_currency as string;
    if (currency && currency !== baseCurrency) {
      reply.code(400).send({ error: `Statements are only available in the entity's functional currency (${baseCurrency})` });
      return;
    }

    const q: Query = (sql, params) => fastify.pg.query(sql, params);
    const run = async (window: { fromDate?: string; toDate: string }) => {
      const { balances, cash } = await layoutBalances(q, entityId, layout.statement, window);
      const body = layoutStatementBody(buildLayoutStatement(layout.lines, balances, cash));
      return cash ? { ...body, cash: cashReconciliationBody(cashReconciliation(balances, cash)) } : body;
    };
    const { id, code: layoutCode, version: layoutVersion, statement, name, name_ar, framework } = layout;
    const head = { layout: { id, code: layoutCode, version: layoutVersion, statement, name, nameAr: name_ar, framework }, currency: baseCurrency };

    if (statement === 'BALANCE_SHEET') {
      if (yearToDate || fromDate || toDate) {
        reply.code(400).send({ error: 'A balance sheet layout reports as of a date: pass periodId or accountingDate' });
        return;
      }
      const resolved = await resolveAsOf(fastify, entityId, periodId, accountingDate);
      if ('error' in resolved) {
        reply.code(400).send({ error: resolved.error });
        return;
      }
      const body = { reportDate: resolved.asOf, ...(await run({ toDate: resolved.asOf })) };
      if (!compareTo) {
        reply.send({ ...head, ...body });
        return;
      }
      const other = await comparisonDate(q, entityId, resolved.asOf, compareTo);
      if ('error' in other) {
        reply.code(400).send({ error: other.error });
        return;
      }
      const comparative = { reportDate: other.date, ...(await run({ toDate: other.date })) };
      reply.send({ ...head, ...addLayoutComparison(body, comparative), comparative });
      return;
    }

    const window = await resolveStatementWindow(fastify, entityId, { periodId, accountingDate, yearToDate, fromDate, toDate });
    if ('error' in window) {
      reply.code(400).send({ error: window.error });
      return;
    }
    if (statement === 'CHANGES_IN_EQUITY') {
      const equity = await equityLayoutBody(q, entityId, layout.lines, window.fromDate, window.toDate);
      if (!compareTo) {
        reply.send({ ...head, ...equity });
        return;
      }
      const other = await comparisonWindow(q, entityId, window.fromDate, window.toDate, compareTo);
      if ('error' in other) {
        reply.code(400).send({ error: other.error });
        return;
      }
      const comparative = await equityLayoutBody(q, entityId, layout.lines, other.fromDate, other.toDate);
      reply.send({ ...head, ...addEquityLayoutComparison(equity, comparative), comparative });
      return;
    }
    const body = { fromDate: window.fromDate, toDate: window.toDate, ...(await run(window)) };
    if (!compareTo) {
      reply.send({ ...head, ...body });
      return;
    }
    const other = await comparisonWindow(q, entityId, window.fromDate, window.toDate, compareTo);
    if ('error' in other) {
      reply.code(400).send({ error: other.error });
      return;
    }
    const comparative = { fromDate: other.fromDate, toDate: other.toDate, ...(await run(other)) };
    reply.send({ ...head, ...addLayoutComparison(body, comparative), comparative });
  });
}
