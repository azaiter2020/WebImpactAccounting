import type { FastifyInstance } from 'fastify';
import { refusal, refusalOf, type Refusal as RefusalBody } from '../../utils/refusal.js';
import { z } from 'zod';
import { STANDARD_STATEMENTS } from '../accounting/standard-statements.js';
import { recordStatementRun, runStatement, type RunTarget } from '../accounting/statement-run-routes.js';
import { POINT_COMPARISONS } from '../accounting/statements.js';
import { resolveStatementWindow } from '../accounting/report-windows.js';
import { KPI_CODES, KpiReportLayoutSchema, KpiRunParametersSchema, kpiReport, outputHash } from './kpis.js';
import { isoDate } from '../../utils/request-validation.js';

// Management report runs. A run records the definition as it was when the
// run was asked for (definition_snapshot), and what it produced: a STATEMENT
// report runs a financial statement (a fixed one, or one on a statement
// layout) and saves it as a statement run (layout version, dates, output and
// its hash), which the run links to. A KPI report computes the company's key
// ratios for a window (kpis.ts) and the run keeps them (output, output_hash).
// Other report types have no engine yet: their runs fail saying so, rather
// than claim to have completed.

/** The layout of a STATEMENT report definition: which statement it runs. */
export const StatementReportLayoutSchema = z.union([
  z.object({ statement: z.enum(Object.keys(STANDARD_STATEMENTS) as [keyof typeof STANDARD_STATEMENTS, ...Array<keyof typeof STANDARD_STATEMENTS>]) }).strict(),
  z.object({ statementLayoutCode: z.string().min(1).max(50) }).strict(),
]);

/** The parameters of a STATEMENT report run: the statement's report options, and the entity when the definition names none. */
export const StatementRunParametersSchema = z.object({
  legalEntityId: z.string().uuid().optional(),
  version: z.number().int().positive().optional(),
  periodId: z.string().uuid().optional(),
  accountingDate: isoDate.optional(),
  yearToDate: z.boolean().optional(),
  fromDate: isoDate.optional(),
  toDate: isoDate.optional(),
  currency: z.string().length(3).optional(),
  compareTo: z.enum(POINT_COMPARISONS).optional(),
}).strict();

export interface DefinitionSnapshot {
  id: string;
  code: string;
  name: string;
  reportType: string;
  legalEntityId: string | null;
  parametersSchema: unknown;
  layout: unknown;
  updatedAt: string;
}

/** The statement a STATEMENT report runs. */
export function statementTarget(layout: unknown): RunTarget | null {
  const parsed = StatementReportLayoutSchema.safeParse(layout);
  if (!parsed.success) return null;
  return 'statement' in parsed.data ? { statement: parsed.data.statement } : { layoutCode: parsed.data.statementLayoutCode };
}

/**
 * What stops a run of this definition with these parameters before it is
 * queued, or null: the statement (or the ratios), the parameters and the
 * entity (which must be the tenant's; `entityExists` checks it).
 */
export async function reportRunProblem(
  snapshot: DefinitionSnapshot, parameters: unknown, entityExists: (id: string) => Promise<boolean>
): Promise<RefusalBody | null> {
  if (snapshot.reportType !== 'STATEMENT' && snapshot.reportType !== 'KPI') return null;
  if (snapshot.reportType === 'STATEMENT' && !statementTarget(snapshot.layout)) {
    return refusal('report_no_statement', `Report ${snapshot.code} names no statement to run`, { report: snapshot.code });
  }
  if (snapshot.reportType === 'KPI' && !KpiReportLayoutSchema.safeParse(snapshot.layout ?? {}).success) {
    return refusal('report_kpi_layout', `Report ${snapshot.code} names ratios that do not exist`, { report: snapshot.code });
  }
  const params = (snapshot.reportType === 'KPI' ? KpiRunParametersSchema : StatementRunParametersSchema).safeParse(parameters);
  if (!params.success) {
    const problems = params.error.issues.map((i) => `${i.path.join('.') || '(parameters)'}: ${i.message}`).join('; ');
    return refusal('report_parameters_invalid', `Invalid run parameters: ${problems}`, { problems });
  }
  const entityId = snapshot.legalEntityId ?? params.data.legalEntityId;
  if (!entityId) return refusal('report_entity_needed', `A ${snapshot.reportType} report needs a legal entity: on its definition, or legalEntityId in the run parameters`, { type: snapshot.reportType });
  if (snapshot.legalEntityId && params.data.legalEntityId && params.data.legalEntityId !== snapshot.legalEntityId) {
    return refusal('report_entity_fixed', `Report ${snapshot.code} is for legal entity ${snapshot.legalEntityId}`, { report: snapshot.code });
  }
  if (!(await entityExists(entityId))) return refusal('entity_not_found', 'Legal entity not found');
  return null;
}

/** A run started long ago and never ended: the worker stopped while it ran. Runs take seconds. */
const INTERRUPTED = `(status = 'PROCESSING' AND started_at < NOW() - interval '10 minutes')`;

/**
 * Queues the runs a stopped worker left unfinished again. One asked for more than a day ago is
 * ended as FAILED instead: nobody is waiting for it, and its figures would be today's.
 */
export async function resumeInterruptedRuns(fastify: FastifyInstance): Promise<{ failed: number; queued: number }> {
  const failed = await fastify.pg.system.query(
    `UPDATE report_run SET status = 'FAILED', completed_at = NOW(), error_code = 'report_interrupted',
            error_message = 'The report was interrupted and did not finish: run it again'
     WHERE ${INTERRUPTED} AND created_at < NOW() - interval '1 day' RETURNING id`, []
  );
  const { rows } = await fastify.pg.system.query(`SELECT id, tenant_id FROM report_run WHERE ${INTERRUPTED}`, []);
  // One job per run, however often this is asked before a worker takes it.
  for (const run of rows) await fastify.queue?.send('report_run', { reportRunId: run.id, tenantId: run.tenant_id }, { singletonKey: run.id, singletonSeconds: 300 });
  return { failed: failed.rows.length, queued: rows.length };
}

/**
 * Processes a queued management report run (the report_run job): marks it
 * PROCESSING, runs it in its tenant's database context as the user who asked
 * for it, and ends COMPLETED (linking the statement run it saved) or FAILED
 * (with the reason). A run that is no longer QUEUED is left alone, so a
 * repeated job does nothing, unless it was interrupted (below).
 */
export async function processManagementReportRun(fastify: FastifyInstance, runId: string, tenantId: string): Promise<void> {
  const claimed = await fastify.pg.system.query(
    `UPDATE report_run SET status = 'PROCESSING', started_at = NOW()
     WHERE id = $1 AND tenant_id = $2 AND (status = 'QUEUED' OR ${INTERRUPTED})
     RETURNING parameters, definition_snapshot, created_by`,
    [runId, tenantId]
  );
  if (claimed.rows.length === 0) return;
  const { parameters, definition_snapshot: snapshot, created_by: createdBy } = claimed.rows[0] as {
    parameters: Record<string, unknown>; definition_snapshot: DefinitionSnapshot | null; created_by: string | null;
  };

  // A failure keeps its English words and, for the reader's language, its code and facts.
  const finish = (status: 'COMPLETED' | 'FAILED', error: RefusalBody | null, statementRunId: string | null, output: unknown = null) =>
    fastify.pg.system.query(
      `UPDATE report_run SET status = $3, error_message = $4, statement_run_id = $5, output = $6, output_hash = $7, completed_at = NOW(),
              error_code = $8, error_details = $9
       WHERE id = $1 AND tenant_id = $2`,
      [runId, tenantId, status, error?.error ?? null, statementRunId, output === null ? null : JSON.stringify(output), output === null ? null : outputHash(output),
        error?.code ?? null, error?.details ? JSON.stringify(error.details) : null]
    );

  try {
    if (!snapshot) return void (await finish('FAILED', refusal('report_no_definition', 'The run has no report definition'), null));
    if (snapshot.reportType !== 'STATEMENT' && snapshot.reportType !== 'KPI') {
      return void (await finish('FAILED', refusal('report_no_engine', `Report type ${snapshot.reportType} has no report engine yet; only STATEMENT and KPI reports run`, { type: snapshot.reportType }), null));
    }
    if (!createdBy) return void (await finish('FAILED', refusal('report_no_user', 'The run names no user to run it as'), null));
    if (snapshot.reportType === 'KPI') {
      const layout = KpiReportLayoutSchema.safeParse(snapshot.layout ?? {});
      const kpiParams = KpiRunParametersSchema.safeParse(parameters);
      if (!layout.success || !kpiParams.success) return void (await finish('FAILED', refusal('report_kpi_invalid', 'The run names ratios that do not exist, or its parameters are invalid'), null));
      const { legalEntityId: given, ...window } = kpiParams.data;
      const kpiEntity = (snapshot.legalEntityId ?? given)!;
      const result = await fastify.pg.asTenant({ tenantId, entityId: kpiEntity, userId: createdBy, correlationId: runId }, async () => {
        const entity = await fastify.pg.query('SELECT 1 FROM legal_entity WHERE id = $1 AND tenant_id = $2', [kpiEntity, tenantId]);
        if (entity.rows.length === 0) return refusal('entity_not_found', 'Legal entity not found');
        const dates = await resolveStatementWindow(fastify, kpiEntity, window);
        if ('error' in dates) return refusalOf(dates);
        return { report: await kpiReport((sql, p) => fastify.pg.query(sql, p), kpiEntity, dates.fromDate, dates.toDate, layout.data.kpis ?? KPI_CODES) };
      });
      if ('error' in result) await finish('FAILED', refusalOf(result), null);
      else await finish('COMPLETED', null, null, result.report);
      return;
    }
    const target = statementTarget(snapshot.layout);
    const params = StatementRunParametersSchema.safeParse(parameters);
    if (!target || !params.success) return void (await finish('FAILED', refusal('report_statement_invalid', 'The run names no statement, or its parameters are invalid'), null));
    const { legalEntityId, ...options } = params.data;
    const entityId = (snapshot.legalEntityId ?? legalEntityId)!;

    const outcome = await fastify.pg.asTenant({ tenantId, entityId, userId: createdBy, correlationId: runId }, async () => {
      const entity = await fastify.pg.query('SELECT 1 FROM legal_entity WHERE id = $1 AND tenant_id = $2', [entityId, tenantId]);
      if (entity.rows.length === 0) return refusal('entity_not_found', 'Legal entity not found');
      const result = await runStatement(fastify, tenantId, entityId, target, options);
      if ('error' in result) return refusalOf(result);
      return { statementRunId: await recordStatementRun(fastify, { ...result, tenantId, entityId, requested: options, createdBy }) };
    });
    if ('error' in outcome) await finish('FAILED', refusalOf(outcome), null);
    else await finish('COMPLETED', null, outcome.statementRunId);
  } catch (err) {
    fastify.log.error({ err, runId }, 'Management report run failed');
    await finish('FAILED', refusal('report_failed', err instanceof Error ? err.message : 'The run failed'), null);
  }
}
