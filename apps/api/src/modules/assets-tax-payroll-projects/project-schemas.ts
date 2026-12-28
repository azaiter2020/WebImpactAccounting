/**
 * What the project and project-time routes answer. The shapes are loose (extra fields pass through), so they
 * document and check the fields the screens rely on without changing the JSON. Timestamps come from the database as ISO text.
 */
import { z } from 'zod';
import { RefusalSchema } from '../../utils/refusal.js';

const id = z.string();
const text = z.string().nullable();
const amount = z.string();

/** The refusals these routes answer with (422: a project ending before it starts). */
export const ProjectRefused = { 400: RefusalSchema, 404: RefusalSchema, 409: RefusalSchema, 422: RefusalSchema } as const;

export const ProjectOut = z.object({
  id, code: z.string(), name: z.string(), name_ar: text, start_date: text, end_date: text, budget_amount: amount.nullable(),
  budget_currency: z.string().nullable(), status: z.string(),
}).loose();

export const TaskOut = z.object({
  id, code: z.string(), name: z.string(), budget_amount: amount.nullable(), status: z.string(), actual_cost: amount, cost_count: z.number().int(),
}).loose();
export const TaskListOut = z.object({ tasks: z.array(TaskOut) });

export const ProjectCostsOut = z.object({
  costs: z.array(z.object({
    id, cost_date: z.string(), cost_type: z.string(), amount, document_reference: z.unknown(), created_at: z.string(),
    task_code: text, task_name: text, created_by_name: text,
  }).loose()),
});

const employee = z.object({ id, number: z.string(), name: z.string(), nameAr: text }).loose();
const projectRef = z.object({ id, code: z.string(), name: z.string() }).loose();
const taskRef = z.object({ id, code: z.string(), name: z.string() }).loose().nullable();

export const TimeEntryOut = z.object({
  id, project: projectRef, task: taskRef, employee, workDate: z.string(), hours: amount, note: text, status: z.string(),
  createdBy: text, createdById: id, edited: z.boolean(), lastEditedById: id.nullable(), editedByIds: z.array(id), decidedBy: text, decisionNote: text,
}).loose();
export const TimeEntriesOut = z.object({ entries: z.array(TimeEntryOut), more: z.boolean() });
export const TimePeopleOut = z.object({ people: z.array(employee.extend({ start: z.string(), end: text }).loose()) });
export const TimeSummaryOut = z.object({
  from: z.string(), to: z.string(),
  rows: z.array(z.object({ project: projectRef, task: taskRef, employee, approved: amount, waiting: amount }).loose()),
});
export const TimeApprovedOut = z.object({ approved: z.number().int() });

export const ProjectCostListOut = z.object({
  projects: z.array(ProjectOut.extend({ actual_cost: z.union([amount, z.number()]), cost_count: z.number().int() }).loose()),
});
export const ProjectCostSavedOut = z.object({ id, project_id: id, cost_type: z.string(), amount, cost_date: z.string() }).loose();
