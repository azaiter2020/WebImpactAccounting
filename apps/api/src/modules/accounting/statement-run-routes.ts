import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { refusal, refusalOf, type Refusal } from '../../utils/refusal.js';
import { requirePermission } from '../../middleware/auth.js';
import { requireEntityContext } from '../../middleware/tenant-context.js';
import {
  buildStandard, prepareStandard, STANDARD_STATEMENTS, type StandardStatement, type StatementWindow,
} from './standard-statements.js';
import {
  buildLayoutReport, prepareLayoutReport, ErrorSchema, LayoutReportSchema, LAYOUT_COLUMNS, ReportOptionsShape,
} from './statement-layout-routes.js';
import { LAYOUT_STATEMENTS, type LayoutStatementKind } from './statement-layout.js';
import { outputDifferences, outputHash } from './statement-run.js';

// Saved statement runs (F-33, docs/phase-0/04_ACCOUNTING_ENGINE_SPEC.md
// §8.3: parameters recorded, same parameters same output). A run of a fixed
// statement or of a statement on a layout records the layout version (if
// any), the options as given and the dates they came to (the report's and
// the comparison's), and the output with a SHA-256 of its canonical JSON. A
// run never changes; reproducing it runs the same thing on the same dates.

const WindowSchema = z.object({ fromDate: z.string().optional(), toDate: z.string() });
const RunSummarySchema = z.object({
  id: z.string().uuid(),
  statement: z.enum(LAYOUT_STATEMENTS),
  // The layout it ran on; all null for a fixed statement.
  layoutId: z.string().uuid().nullable(),
  layoutCode: z.string().nullable(),
  layoutVersion: z.number().int().nullable(),
  layoutScope: z.enum(['ENTITY', 'TENANT']).nullable(),
  parameters: z.object({
    // The options as given.
    requested: z.record(z.string(), z.unknown()),
    // What they came to: the report's date (toDate) or window, and the comparison's.
    window: WindowSchema,
    comparison: WindowSchema.nullable(),
  }),
  currency: z.string(),
  // SHA-256 of the output's canonical JSON.
  outputHash: z.string(),
  createdBy: z.guid(),
  createdAt: z.string(),
});
// A layout report, or a fixed statement's report as its GET route gives it.
const ReportSchema = z.union([LayoutReportSchema, z.record(z.string(), z.unknown())]);
const RunOptionsSchema = z.object({ ...ReportOptionsShape, yearToDate: z.boolean().optional() }).default({});

type RunRow = {
  id: string; statement: LayoutStatementKind; layout_id: string | null; layout_code: string | null; layout_version: number | null;
  layout_entity_id: string | null; parameters: { requested: Record<string, unknown>; window: StatementWindow; comparison: StatementWindow | null }; currency: string; output_hash: string; created_by: string; created_at: Date;
  output?: unknown;
};
const RUN_COLUMNS = `r.id, r.statement, r.layout_id, r.layout_code, r.layout_version, l.legal_entity_id AS layout_entity_id,
  r.parameters, r.currency, r.output_hash, r.created_by, r.created_at`;
const runSummary = (r: RunRow) => ({
  id: r.id, statement: r.statement, layoutId: r.layout_id, layoutCode: r.layout_code, layoutVersion: r.layout_version,
  layoutScope: (r.layout_id === null ? null : r.layout_entity_id === null ? 'TENANT' : 'ENTITY') as 'TENANT' | 'ENTITY' | null,
  parameters: r.parameters, currency: r.currency, outputHash: r.output_hash,
  createdBy: r.created_by, createdAt: new Date(r.created_at).toISOString(),
});

/** What a run runs: a fixed statement (by its route name) or a statement layout (by code). */
export type RunTarget = { statement: keyof typeof STANDARD_STATEMENTS } | { layoutCode: string };

export interface StatementRunResult {
  statement: LayoutStatementKind;
  layout: { id: string; code: string; version: number } | null;
  currency: string;
  window: StatementWindow;
  comparison: StatementWindow | null;
  report: object;
}

/**
 * Runs a fixed statement or a statement on a layout for an entity, exactly
 * as its GET report route does. Runs inside the tenant's database context
 * (a request, or fastify.pg.asTenant).
 */
export async function runStatement(
  fastify: FastifyInstance, tenantId: string, entityId: string, target: RunTarget, options: Record<string, unknown>
): Promise<StatementRunResult | ({ status: 400 | 404 } & Refusal)> {
  if ('statement' in target) {
    const statement = STANDARD_STATEMENTS[target.statement] as StandardStatement;
    const prepared = await prepareStandard(fastify, entityId, statement, options);
    if ('error' in prepared) return { status: 400, ...refusalOf(prepared) };
    const report = await buildStandard(fastify, entityId, statement, prepared);
    return { statement, layout: null, currency: prepared.baseCurrency, window: prepared.window, comparison: prepared.comparison, report };
  }
  const prepared = await prepareLayoutReport(fastify, tenantId, entityId, target.layoutCode, options);
  if ('error' in prepared) return prepared;
  const report = await buildLayoutReport(fastify, entityId, prepared);
  return {
    statement: prepared.statement, layout: prepared.layout, currency: prepared.baseCurrency,
    window: prepared.window, comparison: prepared.comparison, report,
  };
}

/** Saves a statement run (it never changes after) and returns its id. */
export async function recordStatementRun(
  fastify: FastifyInstance, run: StatementRunResult & { tenantId: string; entityId: string; requested: unknown; createdBy: string }
): Promise<string> {
  const parameters = { requested: run.requested, window: run.window, comparison: run.comparison };
  const saved = await fastify.pg.query(
    `INSERT INTO statement_run (tenant_id, legal_entity_id, layout_id, layout_code, layout_version, statement, parameters,
       currency, output, output_hash, created_by)
     VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb, $8, $9::jsonb, $10, $11)
     RETURNING id`,
    [
      run.tenantId, run.entityId, run.layout?.id ?? null, run.layout?.code ?? null, run.layout?.version ?? null,
      run.statement, JSON.stringify(parameters), run.currency, JSON.stringify(run.report), outputHash(run.report), run.createdBy,
    ]
  );
  return saved.rows[0].id;
}

export async function statementRunRoutes(app: FastifyInstance) {
  const fastify = app.withTypeProvider<ZodTypeProvider>();
  const findRun = async (request: FastifyRequest, entityId: string, runId: string, withOutput: boolean): Promise<RunRow | undefined> =>
    (await fastify.pg.query(
      `SELECT ${RUN_COLUMNS}${withOutput ? ', r.output' : ''} FROM statement_run r LEFT JOIN statement_layout l ON l.id = r.layout_id
       WHERE r.id = $1 AND r.legal_entity_id = $2 AND r.tenant_id = $3`,
      [runId, entityId, request.tenantContext!.tenantId]
    )).rows[0];

  async function runAndSave(request: FastifyRequest, reply: FastifyReply, target: RunTarget) {
    const { entityId } = request.params as { entityId: string };
    const tenantId = request.tenantContext!.tenantId;
    const result = await runStatement(fastify, tenantId, entityId, target, (request.body ?? {}) as Record<string, unknown>);
    if ('error' in result) {
      reply.code(result.status).send(refusalOf(result));
      return;
    }
    const id = await recordStatementRun(fastify, { ...result, tenantId, entityId, requested: request.body ?? {}, createdBy: request.user!.userId });
    const row = await findRun(request, entityId, id, false);
    reply.code(201).send({ run: runSummary(row!), report: result.report });
  }

  // Runs a fixed statement as its GET report route would (the same options,
  // in the body) and saves the run.
  fastify.post('/entities/:entityId/reports/:statement/runs', {
    schema: {
      params: z.object({
        entityId: z.string().uuid(),
        statement: z.enum(Object.keys(STANDARD_STATEMENTS) as [keyof typeof STANDARD_STATEMENTS, ...Array<keyof typeof STANDARD_STATEMENTS>]),
      }),
      body: RunOptionsSchema,
      response: { 201: z.object({ run: RunSummarySchema, report: ReportSchema }), 400: ErrorSchema },
      tags: ['Reporting'],
      security: [{ bearerAuth: [] }],
    },
    preHandler: [requireEntityContext, requirePermission('report.run.create')],
  }, async (request, reply) => runAndSave(request, reply, { statement: request.params.statement }));

  // Runs a statement on a layout as GET .../reports/statement-layouts/:code
  // would and saves the run, with the layout version it ran on.
  fastify.post('/entities/:entityId/reports/statement-layouts/:code/runs', {
    schema: {
      params: z.object({ entityId: z.string().uuid(), code: z.string().min(1).max(50) }),
      body: RunOptionsSchema,
      response: { 201: z.object({ run: RunSummarySchema, report: ReportSchema }), 400: ErrorSchema, 404: ErrorSchema },
      tags: ['Reporting'],
      security: [{ bearerAuth: [] }],
    },
    preHandler: [requireEntityContext, requirePermission('report.run.create')],
  }, async (request, reply) => runAndSave(request, reply, { layoutCode: request.params.code }));

  // The entity's saved runs, newest first, without their output.
  fastify.get('/entities/:entityId/statement-runs', {
    schema: {
      params: z.object({ entityId: z.string().uuid() }),
      querystring: z.object({
        // Runs on this layout code.
        code: z.string().max(50).optional(),
        statement: z.enum(LAYOUT_STATEMENTS).optional(),
        // true: fixed statements only; false: layout runs only.
        standard: z.enum(['true', 'false']).optional(),
        limit: z.coerce.number().int().min(1).max(200).default(50),
        offset: z.coerce.number().int().min(0).default(0),
      }),
      response: { 200: z.object({ runs: z.array(RunSummarySchema) }) },
      tags: ['Reporting'],
      security: [{ bearerAuth: [] }],
    },
    preHandler: [requireEntityContext, requirePermission('accounting.report.view')],
  }, async (request, reply) => {
    const { entityId } = request.params;
    const { code, statement, standard, limit, offset } = request.query;
    const result = await fastify.pg.query(
      `SELECT ${RUN_COLUMNS} FROM statement_run r LEFT JOIN statement_layout l ON l.id = r.layout_id
       WHERE r.legal_entity_id = $1 AND r.tenant_id = $2
         AND ($3::text IS NULL OR r.layout_code = $3)
         AND ($4::text IS NULL OR r.statement = $4)
         AND ($5::boolean IS NULL OR (r.layout_id IS NULL) = $5)
       ORDER BY r.created_at DESC, r.id LIMIT $6 OFFSET $7`,
      [entityId, request.tenantContext!.tenantId, code ?? null, statement ?? null, standard === undefined ? null : standard === 'true', limit, offset]
    );
    reply.send({ runs: result.rows.map(runSummary) });
  });

  // A saved run with its output as it was produced.
  fastify.get('/entities/:entityId/statement-runs/:runId', {
    schema: {
      params: z.object({ entityId: z.string().uuid(), runId: z.string().uuid() }),
      response: { 200: z.object({ run: RunSummarySchema, report: ReportSchema }), 404: ErrorSchema },
      tags: ['Reporting'],
      security: [{ bearerAuth: [] }],
    },
    preHandler: [requireEntityContext, requirePermission('accounting.report.view')],
  }, async (request, reply) => {
    const run = await findRun(request, request.params.entityId, request.params.runId, true);
    if (!run) {
      reply.code(404).send(refusal('statement_run_not_found', 'Statement run not found'));
      return;
    }
    reply.send({ run: runSummary(run), report: run.output as z.infer<typeof ReportSchema> });
  });

  // Runs a saved run again: the same statement (on the same layout version)
  // on the same dates, not re-resolved from periods or effective dates.
  // matches says whether the output is the same; differences lists where it
  // is not (say, after a posting into a closed window, or a changed account
  // classification on a fixed statement). Nothing is saved.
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
          report: ReportSchema,
        }),
        404: ErrorSchema,
      },
      tags: ['Reporting'],
      security: [{ bearerAuth: [] }],
    },
    preHandler: [requireEntityContext, requirePermission('accounting.report.view')],
  }, async (request, reply) => {
    const { entityId, runId } = request.params;
    const run = await findRun(request, entityId, runId, true);
    if (!run) {
      reply.code(404).send(refusal('statement_run_not_found', 'Statement run not found'));
      return;
    }
    const dates = { window: run.parameters.window, comparison: run.parameters.comparison };
    const report = run.layout_id === null
      ? await buildStandard(fastify, entityId, run.statement, { baseCurrency: run.currency, ...dates })
      : await buildLayoutReport(fastify, entityId, {
        layout: (await fastify.pg.query(`SELECT ${LAYOUT_COLUMNS}, lines FROM statement_layout WHERE id = $1`, [run.layout_id])).rows[0],
        statement: run.statement, baseCurrency: run.currency, ...dates,
      });
    const hash = outputHash(report);
    // A run saved before gap G-14 holds amounts as numbers: same figures, other hash.
    const differences = hash === run.output_hash ? [] : outputDifferences(run.output, report);
    reply.send({
      run: runSummary(run),
      matches: differences.length === 0,
      outputHash: hash,
      differences,
      report,
    });
  });
}
