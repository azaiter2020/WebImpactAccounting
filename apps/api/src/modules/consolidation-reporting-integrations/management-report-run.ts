import type { FastifyInstance } from 'fastify';
import { refusal, type Refusal as RefusalBody } from '../../utils/refusal.js';
import { z } from 'zod';
import { STANDARD_STATEMENTS } from '../accounting/standard-statements.js';
import { recordStatementRun, runStatement, type RunTarget } from '../accounting/statement-run-routes.js';
import { POINT_COMPARISONS } from '../accounting/statements.js';

// Management report runs. A run records the definition as it was when the
// run was asked for (definition_snapshot), and what it produced: a STATEMENT
// report runs a financial statement (a fixed one, or one on a statement
// layout) and saves it as a statement run (layout version, dates, output and
// its hash), which the run links to. Other report types have no engine yet:
// their runs fail saying so, rather than claim to have completed.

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
  accountingDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  yearToDate: z.boolean().optional(),
  fromDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  toDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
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
 * queued, or null: the statement, the parameters and the entity (which
 * must be the tenant's; `entityExists` checks it).
 */
export async function statementRunProblem(
  snapshot: DefinitionSnapshot, parameters: unknown, entityExists: (id: string) => Promise<boolean>
): Promise<RefusalBody | null> {
  if (snapshot.reportType !== 'STATEMENT') return null;
  if (!statementTarget(snapshot.layout)) return refusal('report_no_statement', `Report ${snapshot.code} names no statement to run`, { report: snapshot.code });
  const params = StatementRunParametersSchema.safeParse(parameters);
  if (!params.success) {
    const problems = params.error.issues.map((i) => `${i.path.join('.') || '(parameters)'}: ${i.message}`).join('; ');
    return refusal('report_parameters_invalid', `Invalid run parameters: ${problems}`, { problems });
  }
  const entityId = snapshot.legalEntityId ?? params.data.legalEntityId;
  if (!entityId) return refusal('report_entity_needed', 'A STATEMENT report needs a legal entity: on its definition, or legalEntityId in the run parameters');
  if (snapshot.legalEntityId && params.data.legalEntityId && params.data.legalEntityId !== snapshot.legalEntityId) {
    return refusal('report_entity_fixed', `Report ${snapshot.code} is for legal entity ${snapshot.legalEntityId}`, { report: snapshot.code });
  }
  if (!(await entityExists(entityId))) return refusal('entity_not_found', 'Legal entity not found');
  return null;
}

/**
 * Processes a queued management report run (the report_run job): marks it
 * PROCESSING, runs it in its tenant's database context as the user who asked
 * for it, and ends COMPLETED (linking the statement run it saved) or FAILED
 * (with the reason). A run that is no longer QUEUED is left alone, so a
 * repeated job does nothing.
 */
export async function processManagementReportRun(fastify: FastifyInstance, runId: string, tenantId: string): Promise<void> {
  const claimed = await fastify.pg.system.query(
    `UPDATE report_run SET status = 'PROCESSING', started_at = NOW()
     WHERE id = $1 AND tenant_id = $2 AND status = 'QUEUED'
     RETURNING parameters, definition_snapshot, created_by`,
    [runId, tenantId]
  );
  if (claimed.rows.length === 0) return;
  const { parameters, definition_snapshot: snapshot, created_by: createdBy } = claimed.rows[0] as {
    parameters: Record<string, unknown>; definition_snapshot: DefinitionSnapshot | null; created_by: string | null;
  };

  const finish = (status: 'COMPLETED' | 'FAILED', error: string | null, statementRunId: string | null) =>
    fastify.pg.system.query(
      `UPDATE report_run SET status = $3, error_message = $4, statement_run_id = $5, completed_at = NOW()
       WHERE id = $1 AND tenant_id = $2`,
      [runId, tenantId, status, error, statementRunId]
    );

  try {
    if (!snapshot) return void (await finish('FAILED', 'The run has no report definition', null));
    if (snapshot.reportType !== 'STATEMENT') {
      return void (await finish('FAILED', `Report type ${snapshot.reportType} has no report engine yet; only STATEMENT reports run`, null));
    }
    if (!createdBy) return void (await finish('FAILED', 'The run names no user to run it as', null));
    const target = statementTarget(snapshot.layout);
    const params = StatementRunParametersSchema.safeParse(parameters);
    if (!target || !params.success) return void (await finish('FAILED', 'The run names no statement, or its parameters are invalid', null));
    const { legalEntityId, ...options } = params.data;
    const entityId = (snapshot.legalEntityId ?? legalEntityId)!;

    const outcome = await fastify.pg.asTenant({ tenantId, entityId, userId: createdBy, correlationId: runId }, async () => {
      const entity = await fastify.pg.query('SELECT 1 FROM legal_entity WHERE id = $1 AND tenant_id = $2', [entityId, tenantId]);
      if (entity.rows.length === 0) return { error: 'Legal entity not found' };
      const result = await runStatement(fastify, tenantId, entityId, target, options);
      if ('error' in result) return { error: result.error };
      return { statementRunId: await recordStatementRun(fastify, { ...result, tenantId, entityId, requested: options, createdBy }) };
    });
    if ('error' in outcome) await finish('FAILED', outcome.error, null);
    else await finish('COMPLETED', null, outcome.statementRunId);
  } catch (err) {
    fastify.log.error({ err, runId }, 'Management report run failed');
    await finish('FAILED', err instanceof Error ? err.message : 'The run failed', null);
  }
}
