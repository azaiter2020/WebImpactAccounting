/**
 * Audit trail (API: /api/v1/audit): every change to the company's records, sign-ins and
 * security events, newest first, each with who, when, from where and the record before
 * and after. Events are chained by hashes, so a removed or altered event is detected.
 */
import { hasMessage, readApiError } from './api-error';
import type { MessageKey, Translate } from './i18n';

type Fetch = typeof fetch;

export type AuditResult = 'SUCCESS' | 'FAILURE' | 'DENIED';
export type ActionKind = 'insert' | 'update' | 'delete' | 'auth';

export interface AuditEvent {
  id: string;
  sequence: number;
  timestamp: string;
  correlationId: string | null;
  actorType: string;
  actorId: string | null;
  actorIp: string | null;
  action: string;
  subjectType: string;
  subjectId: string | null;
  tenantId: string;
  legalEntityId: string | null;
  result: AuditResult;
  errorCode: string | null;
  actorEmail: string | null;
  actorName: string | null;
  /** A file's event: the file's name. */
  fileName?: string | null;
}

export interface AuditDetail extends AuditEvent {
  actorUserAgent: string | null;
  beforeState: Record<string, unknown> | null;
  afterState: Record<string, unknown> | null;
  metadata: Record<string, unknown>;
  previousHash: string | null;
  rowHash: string;
}

export interface AuditFilters {
  actionKind?: ActionKind | '';
  subjectType?: string;
  result?: AuditResult | '';
  /** Local calendar dates, YYYY-MM-DD. */
  from?: string;
  to?: string;
  actorId?: string;
  /** One record: its id (with subjectType). */
  subjectId?: string;
  /** With subjectId: also the files attached to the record and removed from it. */
  withFiles?: boolean;
}

function headers(token: string): Record<string, string> {
  return { Authorization: `Bearer ${token}` };
}

async function get<T>(fetcher: Fetch, url: string, token: string, fallback: string): Promise<T> {
  const response = await fetcher(url, { headers: headers(token), cache: 'no-store' });
  if (!response.ok) throw await readApiError(response, fallback);
  return response.json();
}

/** The first instant of a local date, as an ISO time; null when it is not a date. */
export function dayStart(date: string): string | null {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return null;
  const at = new Date(`${date}T00:00:00`);
  return Number.isNaN(at.getTime()) ? null : at.toISOString();
}

/** The last instant of a local date, as an ISO time; null when it is not a date. */
export function dayEnd(date: string): string | null {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return null;
  const at = new Date(`${date}T23:59:59.999`);
  return Number.isNaN(at.getTime()) ? null : at.toISOString();
}

/** The query string for a page of events. */
export function auditQuery(filters: AuditFilters, cursor: string | null = null, limit = 50): string {
  const params = new globalThis.URLSearchParams({ limit: String(limit) });
  if (filters.actionKind) params.set('actionKind', filters.actionKind);
  if (filters.subjectType) params.set('subjectType', filters.subjectType);
  if (filters.result) params.set('result', filters.result);
  if (filters.actorId) params.set('actorId', filters.actorId);
  if (filters.subjectId) params.set('subjectId', filters.subjectId);
  if (filters.subjectId && filters.withFiles) params.set('withFiles', 'true');
  const from = filters.from ? dayStart(filters.from) : null;
  const to = filters.to ? dayEnd(filters.to) : null;
  if (from) params.set('fromDate', from);
  if (to) params.set('toDate', to);
  if (cursor) params.set('cursor', cursor);
  return params.toString();
}

export const listAuditEvents = (token: string, filters: AuditFilters, cursor: string | null = null, fetcher: Fetch = fetch) =>
  get<{ events: AuditEvent[]; nextCursor: string | null }>(fetcher, `/api/v1/audit?${auditQuery(filters, cursor)}`, token, 'Unable to load the audit trail');

export const getAuditEvent = (token: string, id: string, fetcher: Fetch = fetch) =>
  get<AuditDetail>(fetcher, `/api/v1/audit/${encodeURIComponent(id)}`, token, 'Unable to load the event');

export const verifyAuditChain = (token: string, fetcher: Fetch = fetch) =>
  get<{ valid: boolean; checked: number; firstInvalidId: string | null }>(fetcher, '/api/v1/audit/verify', token, 'Unable to check the audit trail');

/** Every event between two local dates, as CSV, with the file name to save it under. */
export function exportAuditCsv(token: string, from: string, to: string, fetcher: Fetch = fetch) {
  const params = new globalThis.URLSearchParams({ fromDate: dayStart(from) ?? '', toDate: dayEnd(to) ?? '', format: 'csv' });
  return get<{ data: string; filename: string }>(fetcher, `/api/v1/audit/export?${params}`, token, 'Unable to export the audit trail');
}

/** What kind of event an action is. */
export function actionKind(action: string): ActionKind | 'other' {
  if (action.startsWith('auth.')) return 'auth';
  const verb = action.slice(action.lastIndexOf('.') + 1);
  return verb === 'insert' || verb === 'update' || verb === 'delete' ? verb : 'other';
}

/** The kind of record, in the user's language; its table name in words when the screen does not know it. */
export function subjectLabel(subjectType: string, t: Translate): string {
  const key = `aud.subj.${subjectType}`;
  return hasMessage(key) ? t(key as MessageKey) : subjectType.replace(/_/g, ' ');
}

/** What happened, in the user's language: "Added: Account", "Signed in", "Approve: Journal". */
export function actionText(event: Pick<AuditEvent, 'action' | 'subjectType' | 'fileName'>, t: Translate): string {
  const kind = actionKind(event.action);
  if (event.subjectType === 'attachment' && event.fileName && (kind === 'insert' || kind === 'delete')) {
    return t(kind === 'insert' ? 'aud.file.added' : 'aud.file.removed', { name: event.fileName });
  }
  if (kind === 'auth') {
    const key = `aud.auth.${event.action.slice(5)}`;
    return hasMessage(key) ? t(key as MessageKey) : event.action;
  }
  const verb = kind === 'other' ? event.action.slice(event.action.lastIndexOf('.') + 1) : kind;
  const verbKey = `aud.verb.${verb}`;
  const said = hasMessage(verbKey) ? t(verbKey as MessageKey) : verb.replace(/_/g, ' ');
  return t('aud.what', { verb: said, record: subjectLabel(event.subjectType, t) });
}

/** Who acted: their name, else their email, else the kind of actor. */
export function actorText(event: Pick<AuditEvent, 'actorName' | 'actorEmail' | 'actorType' | 'actorId'>, t: Translate): string {
  if (event.actorName) return event.actorName;
  if (event.actorEmail) return event.actorEmail;
  if (event.actorType === 'SYSTEM' || !event.actorId) return t('aud.system');
  return t('aud.someoneElse');
}

/** A value as one line of text. */
export function valueText(value: unknown): string {
  if (value === null || value === undefined) return '—';
  if (typeof value === 'string') return value;
  if (typeof value === 'number' || typeof value === 'boolean') return String(value);
  return JSON.stringify(value);
}

const same = (a: unknown, b: unknown) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);

/**
 * The fields to show for an event: for a change, only those that changed; for an addition
 * or removal, every field of the record. Sorted by name; times of the change itself left
 * out of a change (updated_at moves every time).
 */
export function changedFields(detail: Pick<AuditDetail, 'beforeState' | 'afterState'>): Array<{ field: string; before: unknown; after: unknown }> {
  const before = detail.beforeState ?? {};
  const after = detail.afterState ?? {};
  const both = detail.beforeState !== null && detail.afterState !== null;
  const fields = [...new Set([...Object.keys(before), ...Object.keys(after)])].sort();
  return fields
    .filter((field) => !both || (!same(before[field], after[field]) && field !== 'updated_at'))
    .map((field) => ({ field, before: before[field], after: after[field] }));
}

/** Saves text as a file in the browser. */
export function saveText(filename: string, text: string, type = 'text/csv') {
  // A byte-order mark first, so spreadsheet programs read Arabic text correctly.
  const url = globalThis.URL.createObjectURL(new globalThis.Blob([String.fromCharCode(0xfeff), text], { type: `${type};charset=utf-8` }));
  const link = globalThis.document.createElement('a');
  link.href = url;
  link.download = filename;
  link.click();
  globalThis.URL.revokeObjectURL(url);
}

/** Record types the filter offers (the audited tables people work with). */
export const AUDIT_SUBJECTS = [
  'account', 'amortization_posting', 'amortization_schedule', 'ap_invoice', 'ap_payment', 'ar_invoice', 'ar_receipt', 'asset_category', 'attachment', 'bank_statement', 'branch', 'budget',
  'cash_account', 'cash_transaction', 'chart_of_accounts', 'consolidation_group', 'cost_center', 'crm_activity', 'crm_lead', 'crm_opportunity', 'customer', 'party_contact', 'department', 'depreciation_run', 'document_series',
  'expense_claim', 'expense_claim_line', 'employee_advance', 'expense_claim_advance', 'employee_advance_return',
  'exchange_rate', 'fiscal_calendar', 'fixed_asset', 'fixed_asset_placement', 'asset_verification', 'employee_leave', 'fx_revaluation_policy', 'fx_revaluation_run', 'goods_receipt', 'inventory_movement', 'item',
  'journal_header', 'legal_entity', 'membership', 'opening_balance_batch', 'payroll_employee', 'payroll_run', 'period', 'period_reopen_request', 'price_list', 'price_list_price', 'profit_center', 'project', 'project_time',
  'purchase_order', 'purchase_requisition', 'report_schedule', 'role', 'role_assignment', 'sales_order', 'sales_quotation', 'sod_rule', 'statement_layout', 'supplier', 'tax_code',
  'tenant_currency', 'user', 'user_session', 'warehouse', 'webhook_subscription',
] as const;

const GUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** The filters a link to the screen asks for (?actorId=, ?subjectType=&subjectId=); anything else is ignored. */
export function filtersFromQuery(search: string): AuditFilters {
  const params = new globalThis.URLSearchParams(search);
  const filters: AuditFilters = { actionKind: '', subjectType: '', result: '', from: '', to: '' };
  const actorId = params.get('actorId');
  if (actorId && GUID.test(actorId)) filters.actorId = actorId;
  const subjectType = params.get('subjectType');
  if (subjectType && /^[a-z_]{1,100}$/.test(subjectType)) filters.subjectType = subjectType;
  const subjectId = params.get('subjectId');
  if (subjectId && GUID.test(subjectId)) filters.subjectId = subjectId;
  return filters;
}
