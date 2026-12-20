import { z } from 'zod';
import { foreignRecordProblem, type CompanyRecordKind } from '../../services/company-records.js';

/**
 * Narrowing a report to the journal lines tagged with a branch, department,
 * cost centre, profit centre or project. Several together must all match. A
 * department takes in the departments under it.
 */
export const DimensionFilterShape = {
  branchId: z.string().uuid().optional(),
  departmentId: z.string().uuid().optional(),
  costCenterId: z.string().uuid().optional(),
  profitCenterId: z.string().uuid().optional(),
  projectId: z.string().uuid().optional(),
};

export type DimensionFilter = { branchId?: string | undefined; departmentId?: string | undefined; costCenterId?: string | undefined; profitCenterId?: string | undefined; projectId?: string | undefined };

const KINDS: Array<[keyof DimensionFilter, CompanyRecordKind, string]> = [
  ['branchId', 'branch', 'branch_id'],
  ['departmentId', 'department', 'department_id'],
  ['costCenterId', 'costCenter', 'cost_center_id'],
  ['profitCenterId', 'profitCenter', 'profit_center_id'],
  ['projectId', 'project', 'project_id'],
];

/** Only the dimensions given (the query object carries other options too). */
export function dimensionFilter(query: DimensionFilter): DimensionFilter {
  return Object.fromEntries(KINDS.filter(([key]) => query[key]).map(([key]) => [key, query[key]]));
}

export const hasDimensionFilter = (filter: DimensionFilter | undefined): boolean => KINDS.some(([key]) => Boolean(filter?.[key]));

/** Why the filter can't be used (an id that is not this company's), or null. */
export function dimensionFilterProblem(
  db: Parameters<typeof foreignRecordProblem>[0], entityId: string, filter: DimensionFilter
): ReturnType<typeof foreignRecordProblem> {
  return foreignRecordProblem(db, entityId, KINDS.map(([key, kind]) => [kind, filter[key]]));
}

/**
 * The SQL conditions on the journal line alias `line` for the filter, each
 * starting with AND, its values appended to `params` (so placeholders follow
 * the ones already there). Empty when nothing is filtered.
 */
export function dimensionConditions(filter: DimensionFilter | undefined, params: unknown[], line = 'jl'): string {
  if (!filter) return '';
  return KINDS.filter(([key]) => filter[key]).map(([key, , column]) => {
    params.push(filter[key]);
    const p = `$${params.length}`;
    if (key !== 'departmentId') return ` AND ${line}.${column} = ${p}::uuid`;
    return ` AND ${line}.department_id IN (
      WITH RECURSIVE tree AS (
        SELECT id FROM department WHERE id = ${p}::uuid
        UNION ALL SELECT d.id FROM department d JOIN tree ON d.parent_id = tree.id
      ) SELECT id FROM tree)`;
  }).join('');
}
