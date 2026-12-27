/**
 * What the consolidation, management report and data job routes answer. Most are database rows as they are.
 * The shapes are loose (extra fields pass through), so they document and check the fields the screens rely on
 * without changing the JSON. Timestamps come from the database as ISO text.
 */
import { z } from 'zod';
import { RefusalSchema } from '../../utils/refusal.js';

const id = z.string();
const text = z.string().nullable();
const num = z.union([z.string(), z.number()]);
const stamp = z.union([z.string(), z.date()]);

/** Refusals worded with refusal(). Report run and schedule problems (400) carry their own facts and stay undeclared. */
export const GroupRefused = { 400: RefusalSchema, 404: RefusalSchema, 409: RefusalSchema } as const;
export const ReportRefused = { 404: RefusalSchema, 409: RefusalSchema } as const;

export const GroupOut = z.object({
  id, name: z.string(), functional_currency: z.string(), consolidation_method: z.string(), status: z.string(),
  parent_entity_id: id.optional(), runs: z.number().int().optional(),
}).loose();
export const GroupListOut = z.object({ groups: z.array(GroupOut) });

export const MemberOut = z.object({
  id, legal_entity_id: id, ownership_percentage: num, control_percentage: num, consolidation_method: z.string(), is_active: z.boolean(),
  entity_name: z.string().optional(), is_parent: z.boolean().optional(),
}).loose();
export const MemberListOut = z.object({ members: z.array(MemberOut) });

/** 201: the run recorded; 200: the same request again, answered with the first one. */
export const ConsolidationRunOut = z.object({ id, run_number: z.string(), status: z.string() }).loose();
export const IntercompanyOut = z.object({ id, status: z.string() }).loose();
export const EliminationOut = z.object({
  id, debit_account_code: z.string(), credit_account_code: z.string(), amount: num, description: text,
}).loose();

export const DefinitionCreatedOut = z.object({ id, code: z.string(), name: z.string(), report_type: z.string(), is_active: z.boolean() }).loose();
export const DefinitionListOut = z.object({
  definitions: z.array(z.object({
    id, code: z.string(), name: z.string(), reportType: z.string(), legalEntityId: id.nullable(), layout: z.unknown(), isActive: z.boolean(),
  }).loose()),
});

export const ScheduleOut = z.object({
  id, reportDefinitionId: id, name: z.string(), cronExpression: z.string(), timezone: z.string(), parameters: z.unknown(),
  deliveryFormat: z.string(), recipients: z.unknown(), attachCsv: z.boolean(), isActive: z.boolean(), lastRunAt: text, nextRunAt: text,
  lastError: text, lastErrorCode: text, lastErrorDetails: z.unknown(), createdBy: id, createdAt: z.string(),
}).loose();
export const ScheduleListOut = z.object({ schedules: z.array(ScheduleOut) });

export const RunQueuedOut = z.object({ id, status: z.string(), created_at: stamp }).loose();
const run = {
  id, reportDefinitionId: id, scheduleId: id.nullable(), status: z.string(), parameters: z.unknown(), definition: z.unknown(),
  errorMessage: text, errorCode: text, errorDetails: z.unknown(),
  statementRun: z.object({ id, legalEntityId: id.nullable(), outputHash: text }).loose().nullable(), outputHash: text,
  startedAt: stamp.nullable(), completedAt: stamp.nullable(), createdBy: id, createdAt: stamp,
};
export const RunListOut = z.object({ runs: z.array(z.object(run).loose()) });
export const RunOut = z.object({ ...run, report: z.unknown() }).loose();

export const ImportQueuedOut = z.object({ id, import_type: z.string(), source_format: z.string(), status: z.string(), created_at: stamp }).loose();
export const ExportQueuedOut = z.object({ id, export_type: z.string(), destination_format: z.string(), status: z.string(), created_at: stamp }).loose();
