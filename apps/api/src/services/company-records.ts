/**
 * Records a document names must be its own company's (legal entity's): an
 * invoice in one company may not use another company's account or tax code,
 * nor a journal line its customer, branch or cost center. Row-level security
 * keeps tenants apart, but not the companies of one tenant, and foreign keys
 * do not check either; the database backstops journal lines (migration
 * 20261211120000), and these checks give the clear 400 first.
 */

import { refusal, type Refusal } from '../utils/refusal.js';

type Queryable = { query: (text: string, params?: unknown[]) => Promise<{ rows: unknown[] }> };

export type CompanyRecordKind =
  | 'account' | 'customer' | 'supplier' | 'employee' | 'asset' | 'project'
  | 'costCenter' | 'department' | 'profitCenter' | 'branch' | 'taxCode' | 'item';

const LABELS: Record<CompanyRecordKind, string> = {
  account: 'Account', customer: 'Customer', supplier: 'Supplier', employee: 'Employee', asset: 'Asset',
  project: 'Project', costCenter: 'Cost center', department: 'Department', profitCenter: 'Profit center',
  branch: 'Branch', taxCode: 'Tax code', item: 'Item',
};

/** The web's rec.* label of each kind. */
const RECORD_LABEL_KEYS: Record<CompanyRecordKind, string> = {
  account: 'account', customer: 'customer', supplier: 'supplier', employee: 'employee', asset: 'asset',
  project: 'project', costCenter: 'cost_center', department: 'department', profitCenter: 'profit_center',
  branch: 'branch', taxCode: 'tax_code', item: 'item',
};

const TABLES: Record<Exclude<CompanyRecordKind, 'account'>, string> = {
  customer: 'customer', supplier: 'supplier', employee: 'payroll_employee', asset: 'fixed_asset',
  project: 'project', costCenter: 'cost_center', department: 'department', profitCenter: 'profit_center',
  branch: 'branch', taxCode: 'tax_code', item: 'item',
};

/** The SQL that returns which of the ids ($1) are records of the kind in the company ($2). */
export function companyRecordsSql(kind: CompanyRecordKind): string {
  return kind === 'account'
    ? `SELECT a.id FROM account a JOIN chart_of_accounts c ON c.id = a.chart_of_accounts_id
       WHERE a.id = ANY($1::uuid[]) AND c.legal_entity_id = $2`
    : `SELECT id FROM ${TABLES[kind]} WHERE id = ANY($1::uuid[]) AND legal_entity_id = $2`;
}

export type CompanyReference = [kind: CompanyRecordKind, id: string | null | undefined];

/**
 * The problem with the first reference that is not a record of this company,
 * or null when they all are. References without an id (not given) are skipped.
 */
export async function foreignRecordProblem(
  db: Queryable, entityId: string, references: CompanyReference[]
): Promise<Refusal | null> {
  const byKind = new Map<CompanyRecordKind, Set<string>>();
  for (const [kind, id] of references) {
    if (!id) continue;
    if (!byKind.has(kind)) byKind.set(kind, new Set());
    byKind.get(kind)!.add(id);
  }
  const found = new Map<CompanyRecordKind, Set<string>>();
  for (const [kind, ids] of byKind) {
    const rows = (await db.query(companyRecordsSql(kind), [[...ids], entityId])).rows as Array<{ id: string }>;
    found.set(kind, new Set(rows.map((row) => String(row.id))));
  }
  for (const [kind, id] of references) {
    if (id && !found.get(kind)?.has(id)) {
      return refusal('record_other_company', `${LABELS[kind]} ${id} is not one of this company's`, { record: RECORD_LABEL_KEYS[kind], id });
    }
  }
  return null;
}

/**
 * The problem with the first tax code (already known to be the company's) that
 * is inactive or not in effect on the date, or null. A rate change is a new
 * version of the code, so a document dated after a version ended needs the next one.
 */
export async function taxCodeDateProblem(
  db: Queryable, entityId: string, taxCodeIds: Array<string | null | undefined>, date: string
): Promise<Refusal | null> {
  const ids = [...new Set(taxCodeIds.filter((id): id is string => Boolean(id)))];
  if (ids.length === 0) return null;
  const rows = (await db.query(
    `SELECT id, code, is_active, effective_from::text AS effective_from, effective_to::text AS effective_to
     FROM tax_code WHERE id = ANY($1::uuid[]) AND legal_entity_id = $2`,
    [ids, entityId]
  )).rows as Array<{ id: string; code: string; is_active: boolean; effective_from: string; effective_to: string | null }>;
  for (const row of rows) {
    if (!row.is_active) return refusal('tax_code_inactive', `Tax code ${row.code} is inactive`, { code: row.code });
    if (date < row.effective_from || (row.effective_to && date > row.effective_to)) {
      return refusal('tax_code_not_in_effect',
        `Tax code ${row.code} (from ${row.effective_from}${row.effective_to ? ` to ${row.effective_to}` : ''}) is not in effect on ${date}`,
        { code: row.code, from: row.effective_from, to: row.effective_to ?? '…', day: date });
    }
  }
  return null;
}
