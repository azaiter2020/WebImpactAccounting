/**
 * Fixed asset categories, registering an asset, and the register against the
 * general ledger (GET /entities/:entityId/asset-reconciliation).
 */
import { readApiError } from './api-error';
import type { ReconciliationEntry } from './reconciliation';
import { amountString, isNegativeAmount, scaledAmount, subtractAmounts, typedAmount, typedScaled } from './amounts';
import { csvField } from './reports';

type Fetch = typeof fetch;
const base = (entityId: string) => `/api/v1/entities/${encodeURIComponent(entityId)}`;
const headers = (token: string | null, json = false): Record<string, string> => ({
  ...(token ? { Authorization: `Bearer ${token}` } : {}),
  ...(json ? { 'Content-Type': 'application/json' } : {}),
});

const failure = (response: Response, fallback: string): Promise<Error> => readApiError(response, fallback);

export const DEPRECIATION_METHODS = ['STRAIGHT_LINE', 'DECLINING_BALANCE', 'UNITS_OF_PRODUCTION'] as const;
export type DepreciationMethod = (typeof DEPRECIATION_METHODS)[number];

export type AssetCategory = {
  id: string;
  code: string;
  name: string;
  depreciation_method: DepreciationMethod;
  useful_life_months: number;
  declining_balance_factor: string | null;
  asset_account_id: string | null;
  accumulated_depreciation_account_id: string | null;
  depreciation_expense_account_id: string | null;
  /** Gain or loss on disposal; needed before an asset of the category is disposed of. */
  disposal_account_id: string | null;
  /** Impairment losses; the depreciation expense account takes them when there is none. */
  impairment_account_id?: string | null;
  is_active: boolean;
};

/** The account type each category account takes (the API checks the same): accumulated depreciation is a contra-asset. */
export const CATEGORY_ACCOUNT_TYPES = {
  assetAccountId: 'ASSET', accumulatedDepreciationAccountId: 'ASSET', depreciationExpenseAccountId: 'EXPENSE',
} as const;

export type CategoryForm = {
  code: string;
  name: string;
  depreciationMethod: DepreciationMethod;
  usefulLifeMonths: string;
  decliningBalanceFactor: string;
  assetAccountId: string;
  accumulatedDepreciationAccountId: string;
  depreciationExpenseAccountId: string;
  /** Optional: gain or loss on disposal (revenue or expense). */
  disposalAccountId: string;
  /** Optional: impairment losses (an expense account). */
  impairmentAccountId: string;
};

export const blankCategory = (): CategoryForm => ({
  code: '', name: '', depreciationMethod: 'STRAIGHT_LINE', usefulLifeMonths: '', decliningBalanceFactor: '2',
  assetAccountId: '', accumulatedDepreciationAccountId: '', depreciationExpenseAccountId: '', disposalAccountId: '', impairmentAccountId: '',
});

export type CategoryProblem = 'code' | 'name' | 'life' | 'factor' | 'accounts' | 'sameAccount';

/**
 * The category to send, or the first problem. All three accounts are asked
 * for: without them its assets can neither be acquired nor depreciated.
 */
export function categoryRequest(form: CategoryForm): { body: Record<string, unknown> } | { problem: CategoryProblem } {
  if (!form.code.trim()) return { problem: 'code' };
  if (!form.name.trim()) return { problem: 'name' };
  const life = Number(form.usefulLifeMonths);
  if (!/^\d+$/.test(form.usefulLifeMonths.trim()) || life <= 0) return { problem: 'life' };
  const declining = form.depreciationMethod === 'DECLINING_BALANCE';
  const factor = Number(form.decliningBalanceFactor);
  if (declining && (!(factor > 0) || factor > 10)) return { problem: 'factor' };
  if (!form.assetAccountId || !form.accumulatedDepreciationAccountId || !form.depreciationExpenseAccountId) return { problem: 'accounts' };
  if (form.assetAccountId === form.accumulatedDepreciationAccountId) return { problem: 'sameAccount' };
  return {
    body: {
      code: form.code.trim(), name: form.name.trim(), depreciationMethod: form.depreciationMethod, usefulLifeMonths: life,
      ...(declining ? { decliningBalanceFactor: factor } : {}),
      assetAccountId: form.assetAccountId,
      accumulatedDepreciationAccountId: form.accumulatedDepreciationAccountId,
      depreciationExpenseAccountId: form.depreciationExpenseAccountId,
      ...(form.disposalAccountId ? { disposalAccountId: form.disposalAccountId } : {}),
      ...(form.impairmentAccountId ? { impairmentAccountId: form.impairmentAccountId } : {}),
    },
  };
}

export async function listCategories(token: string | null, entityId: string, fetcher: Fetch = fetch): Promise<AssetCategory[]> {
  const response = await fetcher(`${base(entityId)}/asset-categories`, { headers: headers(token), cache: 'no-store' });
  if (!response.ok) throw await failure(response, 'Unable to load the asset categories');
  return (await response.json()).categories;
}

export async function createCategory(token: string | null, entityId: string, body: Record<string, unknown>, fetcher: Fetch = fetch): Promise<AssetCategory> {
  const response = await fetcher(`${base(entityId)}/asset-categories`, { method: 'POST', headers: headers(token, true), body: JSON.stringify(body) });
  if (!response.ok) throw await failure(response, 'Unable to add the category');
  return response.json();
}

export type AssetReconciliationSide = {
  register: string;
  ledgerBalance: string;
  difference: string;
  accounts: Array<{ accountId: string; code: string; name: string; register: string; ledger: string; difference: string }>;
  unassigned: string;
  otherEntries: ReconciliationEntry[];
  otherEntriesTotal: string;
  unpostedAssets: Array<{ assetId: string; assetNumber: string; name: string; acquisitionDate: string; accountCode: string | null; amount: string }>;
  unpostedTotal: string;
  unexplained: string;
};

export type AssetReconciliation = {
  asOfDate: string;
  currency: string;
  assetCount: number;
  cost: AssetReconciliationSide;
  accumulated: AssetReconciliationSide;
  netBookValue: { register: string; ledger: string };
};

export async function loadAssetReconciliation(
  token: string | null, entityId: string, asOfDate: string, fetcher: Fetch = fetch
): Promise<AssetReconciliation | null> {
  const response = await fetcher(`${base(entityId)}/asset-reconciliation?asOfDate=${encodeURIComponent(asOfDate)}`, {
    headers: headers(token), cache: 'no-store',
  });
  if (!response.ok) return null;
  return response.json();
}

const isZero = (amount: string) => Number(amount) === 0;

/** Agrees with the ledger; differs only by what is listed; or differs by more than that. */
export function assetSideState(side: AssetReconciliationSide): 'agrees' | 'explained' | 'unexplained' {
  if (!isZero(side.unexplained)) return 'unexplained';
  return isZero(side.difference) ? 'agrees' : 'explained';
}

/** The account types that take a gain or loss on disposal. */
export const DISPOSAL_ACCOUNT_TYPES = ['REVENUE', 'EXPENSE'] as const;

export async function setCategoryDisposalAccount(
  token: string | null, entityId: string, categoryId: string, disposalAccountId: string | null, fetcher: Fetch = fetch
): Promise<AssetCategory> {
  return changeCategory(token, entityId, categoryId, { disposalAccountId }, fetcher);
}

/** The category's impairment loss account (an expense account), or none (null): depreciation expense then. */
export async function setCategoryImpairmentAccount(
  token: string | null, entityId: string, categoryId: string, impairmentAccountId: string | null, fetcher: Fetch = fetch
): Promise<AssetCategory> {
  return changeCategory(token, entityId, categoryId, { impairmentAccountId }, fetcher);
}

async function changeCategory(
  token: string | null, entityId: string, categoryId: string, change: Record<string, string | null>, fetcher: Fetch
): Promise<AssetCategory> {
  const response = await fetcher(`${base(entityId)}/asset-categories/${encodeURIComponent(categoryId)}`, {
    method: 'PATCH', headers: headers(token, true), body: JSON.stringify(change),
  });
  if (!response.ok) throw await failure(response, 'Unable to change the category');
  return response.json();
}

/** Selling (proceeds into an account) or writing off (no proceeds) an asset, as typed. */
export type DisposalForm = { disposalDate: string; proceeds: string; proceedsAccountId: string };

export function disposalRequest(form: DisposalForm): { body: Record<string, unknown> } | { problem: 'date' | 'proceeds' | 'account' } {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(form.disposalDate)) return { problem: 'date' };
  const proceeds = form.proceeds.trim() === '' ? 0 : Number(form.proceeds);
  if (!Number.isFinite(proceeds) || proceeds < 0) return { problem: 'proceeds' };
  if (proceeds > 0 && !form.proceedsAccountId) return { problem: 'account' };
  return { body: { disposalDate: form.disposalDate, proceeds: proceeds > 0 ? typedAmount(form.proceeds) : '0', ...(proceeds > 0 ? { proceedsAccountId: form.proceedsAccountId } : {}) } };
}

/** The gain (positive) or loss (negative) the disposal would show, from the book value now. */
export function disposalGainLoss(bookValue: string | number, proceeds: string): string | null {
  const received = typedScaled(proceeds);
  return received === null ? null : amountString(received - scaledAmount(bookValue));
}

export async function disposeAsset(
  token: string | null, entityId: string, assetId: string, body: Record<string, unknown>, fetcher: Fetch = fetch
): Promise<{ status: string; disposal_gain_loss: string; disposal_journal_number: string | null }> {
  const response = await fetcher(`${base(entityId)}/assets/${encodeURIComponent(assetId)}/disposal`, {
    method: 'POST', headers: headers(token, true), body: JSON.stringify(body),
  });
  if (!response.ok) throw await failure(response, 'Unable to dispose of the asset');
  return response.json();
}

// ---------- Impairment (POST/GET /entities/:entityId/assets/:assetId/impairments) ----------

/** Writing an asset down: to a recoverable amount, or by an amount, as typed. */
export type ImpairmentForm = { impairmentDate: string; by: 'recoverable' | 'amount'; value: string; reason: string };

export type Impairment = {
  id: string; asset_id: string;
  /** IMPAIRMENT writes the asset down; REVERSAL writes some of that back. */
  kind?: 'IMPAIRMENT' | 'REVERSAL'; impairment_date: string; amount: string; book_value_before: string; book_value_after: string;
  reason: string; journal_id: string | null; journal_number: string | null; created_by: string; created_by_email: string | null; created_at: string;
};

export type ImpairmentProblem = 'date' | 'value' | 'notBelow' | 'reason';

/**
 * The write-down the form would make (book value less the recoverable amount,
 * or the amount), or for a reversal the write-back before the API's limits
 * (recoverable amount less book value); null while it is not a number.
 */
export function impairmentPreview(bookValue: string | number, form: ImpairmentForm, reversal = false): string | null {
  if (form.value.trim() === '') return null;
  const value = typedScaled(form.value);
  if (value === null) return null;
  if (form.by === 'amount') return amountString(value);
  const book = scaledAmount(bookValue);
  return amountString(reversal ? value - book : book - value);
}

/** The impairment to send, or the first problem. Book value checks are the API's too. */
export function impairmentRequest(
  form: ImpairmentForm, bookValue: string | number, idempotencyKey: string, reversal = false
): { body: Record<string, unknown> } | { problem: ImpairmentProblem | 'notAbove' } {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(form.impairmentDate)) return { problem: 'date' };
  const change = impairmentPreview(bookValue, form, reversal);
  if (change === null) return { problem: 'value' };
  if (scaledAmount(change) <= BigInt(0) || (!reversal && isNegativeAmount(subtractAmounts(bookValue, change)))) {
    return { problem: form.by === 'recoverable' ? (reversal ? 'notAbove' : 'notBelow') : 'value' };
  }
  if (!form.reason.trim()) return { problem: 'reason' };
  return {
    body: {
      [reversal ? 'reversalDate' : 'impairmentDate']: form.impairmentDate,
      ...(form.by === 'recoverable' ? { recoverableAmount: typedAmount(form.value) } : { amount: typedAmount(form.value) }),
      reason: form.reason.trim(),
      idempotencyKey,
    },
  };
}

export async function impairAsset(
  token: string | null, entityId: string, assetId: string, body: Record<string, unknown>, fetcher: Fetch = fetch
): Promise<Impairment> {
  const response = await fetcher(`${base(entityId)}/assets/${encodeURIComponent(assetId)}/impairments`, {
    method: 'POST', headers: headers(token, true), body: JSON.stringify(body),
  });
  if (!response.ok) throw await failure(response, 'Unable to impair the asset');
  return response.json();
}

/** Writing back some of an asset's impairment; the API keeps it within what IAS 36 allows. */
export async function reverseImpairment(
  token: string | null, entityId: string, assetId: string, body: Record<string, unknown>, fetcher: Fetch = fetch
): Promise<Impairment> {
  const response = await fetcher(`${base(entityId)}/assets/${encodeURIComponent(assetId)}/impairment-reversals`, {
    method: 'POST', headers: headers(token, true), body: JSON.stringify(body),
  });
  if (!response.ok) throw await failure(response, 'Unable to reverse the impairment');
  return response.json();
}

export async function listImpairments(token: string | null, entityId: string, assetId: string, fetcher: Fetch = fetch): Promise<Impairment[]> {
  const response = await fetcher(`${base(entityId)}/assets/${encodeURIComponent(assetId)}/impairments`, { headers: headers(token), cache: 'no-store' });
  if (!response.ok) throw await failure(response, 'Unable to load the impairments');
  return (await response.json()).impairments;
}

/** One asset as GET assets/:assetId gives it, with every month's depreciation, for its printed asset card. */
export type AssetDetail = {
  id: string; number: string; name: string; description: string | null; status: string;
  acquisitionDate: string; inServiceDate: string | null;
  cost: string; residualValue: string; accumulatedDepreciation: string; accumulatedImpairment: string; bookValue: string; totalUnits: string | null;
  category: { id: string; code: string; name: string; method: string; usefulLifeMonths: number | null; decliningFactor: string | null };
  journalNumber: string | null;
  /** Loaded as an opening balance: when, and the depreciation it brought. */
  opening?: { date: string; accumulatedDepreciation: string } | null;
  disposal: { date: string; proceeds: string; gainLoss: string; journalNumber: string | null } | null;
  createdByName: string | null; createdAt: string;
  depreciation: Array<{ period: string; periodEnd: string; runDate: string; amount: string; opening: string; closing: string; journalNumber: string | null }>;
};

export async function getAsset(token: string | null, entityId: string, assetId: string, fetcher: Fetch = fetch): Promise<AssetDetail> {
  const response = await fetcher(`${base(entityId)}/assets/${encodeURIComponent(assetId)}`, { headers: headers(token), cache: 'no-store' });
  if (!response.ok) throw await failure(response, 'Unable to load the asset');
  return response.json() as Promise<AssetDetail>;
}

// ---------- Movement schedule (GET /entities/:entityId/asset-schedule) ----------

export type ScheduleFigures = Record<
  'costOpening' | 'additions' | 'costDisposals' | 'costClosing' | 'depreciationOpening' | 'charge' | 'impairment' | 'reversal' | 'depreciationDisposals'
  | 'depreciationClosing' | 'netBookValueOpening' | 'netBookValueClosing', string>;
export type ScheduleAsset = ScheduleFigures & { assetId: string; assetNumber: string; name: string; acquisitionDate: string; disposalDate: string | null };
export type ScheduleCategory = ScheduleFigures & { categoryId: string; code: string; name: string; assets: ScheduleAsset[] };
export type AssetSchedule = { fromDate: string; toDate: string; currency: string; categories: ScheduleCategory[]; totals: ScheduleFigures };

/** The note's rows, in order: [label key, figure] under the cost, depreciation and carrying amount headings. */
export const SCHEDULE_ROWS = [
  ['p4.sch.cost', null],
  ['p4.sch.atStart', 'costOpening'],
  ['p4.sch.additions', 'additions'],
  ['p4.sch.disposals', 'costDisposals'],
  ['p4.sch.atEnd', 'costClosing'],
  ['p4.sch.accumulated', null],
  ['p4.sch.atStart', 'depreciationOpening'],
  ['p4.sch.charge', 'charge'],
  ['p4.sch.impairment', 'impairment'],
  ['p4.sch.reversal', 'reversal'],
  ['p4.sch.disposals', 'depreciationDisposals'],
  ['p4.sch.atEnd', 'depreciationClosing'],
  ['p4.sch.carrying', null],
  ['p4.sch.atStart', 'netBookValueOpening'],
  ['p4.sch.atEnd', 'netBookValueClosing'],
] as const satisfies ReadonlyArray<readonly [string, keyof ScheduleFigures | null]>;

export async function loadAssetSchedule(
  token: string | null, entityId: string, fromDate: string, toDate: string, fetcher: Fetch = fetch
): Promise<AssetSchedule> {
  const q = new globalThis.URLSearchParams({ fromDate, toDate });
  const response = await fetcher(`${base(entityId)}/asset-schedule?${q.toString()}`, { headers: headers(token), cache: 'no-store' });
  if (!response.ok) throw await failure(response, 'Unable to load the asset schedule');
  return response.json();
}

/** The schedule as a spreadsheet: the note's rows, a column per category and the total. `label` names each row. */
export function assetScheduleCsv(s: AssetSchedule, label: (key: (typeof SCHEDULE_ROWS)[number][0]) => string, totalLabel: string): string {
  const cell = csvField;
  const rows: string[][] = [['', ...s.categories.map((c) => `${c.code} ${c.name}`), totalLabel]];
  for (const [key, figure] of SCHEDULE_ROWS) {
    rows.push(figure ? [label(key), ...s.categories.map((c) => c[figure]), s.totals[figure]] : [label(key)]);
  }
  return rows.map((r) => r.map(cell).join(',')).join('\r\n');
}

// ---------- Placement (GET/POST /entities/:entityId/assets/:assetId/placements) ----------

type Named = { id: string; name: string; nameAr: string | null; code: string | null };

/** Where an asset sits from a day on: branch, department, cost centre, and the employee holding it. */
export type AssetPlacement = {
  id: string; effectiveDate: string; note: string | null; createdAt: string; createdBy: string | null;
  branch: Named | null; department: Named | null; costCenter: Named | null;
  custodian: { id: string; number: string | null; name: string } | null;
};

export type PlacementForm = { effectiveDate: string; branchId: string; departmentId: string; costCenterId: string; custodianId: string; note: string };

/** A move starts from where the asset is now, dated the day given. */
export const placementForm = (current: AssetPlacement | null, day: string): PlacementForm => ({
  effectiveDate: day, branchId: current?.branch?.id ?? '', departmentId: current?.department?.id ?? '',
  costCenterId: current?.costCenter?.id ?? '', custodianId: current?.custodian?.id ?? '', note: '',
});

export type PlacementProblem = 'date' | 'afterLast' | 'unchanged';

/** What stops the move: no date, a date not after the last move, or nothing changed. The API checks the rest. */
export function placementProblem(form: PlacementForm, current: AssetPlacement | null): PlacementProblem | null {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(form.effectiveDate)) return 'date';
  if (current && form.effectiveDate <= current.effectiveDate) return 'afterLast';
  const now = placementForm(current, form.effectiveDate);
  if ((['branchId', 'departmentId', 'costCenterId', 'custodianId'] as const).every((k) => form[k] === now[k])) return 'unchanged';
  return null;
}

export const placementRequest = (form: PlacementForm) => ({
  effectiveDate: form.effectiveDate,
  branchId: form.branchId || null, departmentId: form.departmentId || null,
  costCenterId: form.costCenterId || null, custodianId: form.custodianId || null,
  ...(form.note.trim() ? { note: form.note.trim() } : {}),
});

const localName = (n: Named, locale: string) => (locale === 'ar' && n.nameAr) || n.name;

/** The placement in a line: branch · department · cost centre · held by whom; empty when nothing is named. */
export function placementParts(p: AssetPlacement | null | undefined, locale: string): { where: string[]; custodian: string | null } {
  if (!p) return { where: [], custodian: null };
  const where = [
    p.branch ? localName(p.branch, locale) : null,
    p.department ? [p.department.code, localName(p.department, locale)].filter(Boolean).join(' ') : null,
    p.costCenter ? [p.costCenter.code, localName(p.costCenter, locale)].filter(Boolean).join(' ') : null,
  ].filter((x): x is string => Boolean(x));
  return { where, custodian: p.custodian?.name ?? null };
}

export async function listPlacements(token: string | null, entityId: string, assetId: string, fetcher: Fetch = fetch): Promise<AssetPlacement[]> {
  const response = await fetcher(`${base(entityId)}/assets/${encodeURIComponent(assetId)}/placements`, { headers: headers(token), cache: 'no-store' });
  if (!response.ok) throw await failure(response, 'Unable to load where the asset has been');
  return (await response.json()).placements;
}

export async function moveAsset(
  token: string | null, entityId: string, assetId: string, body: ReturnType<typeof placementRequest>, fetcher: Fetch = fetch
): Promise<AssetPlacement[]> {
  const response = await fetcher(`${base(entityId)}/assets/${encodeURIComponent(assetId)}/placements`, {
    method: 'POST', headers: headers(token, true), body: JSON.stringify(body),
  });
  if (!response.ok) throw await failure(response, 'Unable to move the asset');
  return (await response.json()).placements;
}

// ---------- Units used (GET /entities/:entityId/assets/:assetId/usage, PUT …/usage/:periodId) ----------

export type AssetUsage = {
  /** Null for an asset not depreciated by units of production. */
  totalUnits: string | null; unitsRecorded: string;
  usage: Array<{ periodId: string; periodName: string | null; startDate: string; endDate: string; units: string; note: string | null }>;
};

/** The periods usage can still be recorded in: begun, not closed, and not depreciated yet; oldest first. */
export function usagePeriods<P extends { id: string; state: string; startDate: string }>(periods: P[], runs: Array<{ periodId: string | null }>, day: string): P[] {
  const done = new Set(runs.map((r) => r.periodId));
  return periods
    .filter((p) => (p.state === 'OPEN' || p.state === 'SOFT_CLOSE') && p.startDate <= day && !done.has(p.id))
    .sort((a, b) => a.startDate.localeCompare(b.startDate));
}

/** The field that stops the usage from being saved, or null. */
export function usageProblem(form: { periodId: string; units: string }): 'period' | 'units' | null {
  if (!form.periodId) return 'period';
  return form.units.trim() === '' || typedScaled(form.units) === null ? 'units' : null;
}

export async function listUsage(token: string | null, entityId: string, assetId: string, fetcher: Fetch = fetch): Promise<AssetUsage> {
  const response = await fetcher(`${base(entityId)}/assets/${encodeURIComponent(assetId)}/usage`, { headers: headers(token), cache: 'no-store' });
  if (!response.ok) throw await failure(response, 'Unable to load the units used');
  return response.json() as Promise<AssetUsage>;
}

/** Records the units used in a period, replacing what was recorded in it before. */
export async function recordUsage(
  token: string | null, entityId: string, assetId: string, form: { periodId: string; units: string; note: string }, fetcher: Fetch = fetch
): Promise<void> {
  const response = await fetcher(`${base(entityId)}/assets/${encodeURIComponent(assetId)}/usage/${encodeURIComponent(form.periodId)}`, {
    method: 'PUT', headers: headers(token, true), body: JSON.stringify({ units: Number(form.units), ...(form.note.trim() ? { note: form.note.trim() } : {}) }),
  });
  if (!response.ok) throw await failure(response, 'Unable to record the units used');
}

// ---------- Register filters and CSV (from the GET /entities/:entityId/assets list) ----------

/** One row of the asset list, as the API returns it. */
export type RegisterAsset = { id: string; [key: string]: unknown };

const str = (v: unknown) => (v === null || v === undefined ? '' : String(v));
const placementOfRow = (a: RegisterAsset) => (a['placement'] ?? null) as AssetPlacement | null;

/** Value for the "not placed" / "nobody" choice in the register filters. */
export const REGISTER_NONE = '-';

export type RegisterFilter = { branchId: string; custodianId: string };

/** The branches and custodians found in the list, by name, to filter it by. */
export function registerChoices(assets: readonly RegisterAsset[], locale: string): {
  branches: { id: string; label: string }[]; custodians: { id: string; label: string }[];
} {
  const branches = new Map<string, string>();
  const custodians = new Map<string, string>();
  for (const a of assets) {
    const p = placementOfRow(a);
    if (p?.branch) branches.set(p.branch.id, localName(p.branch, locale));
    if (p?.custodian) custodians.set(p.custodian.id, [p.custodian.number, p.custodian.name].filter(Boolean).join(' '));
  }
  const sorted = (m: Map<string, string>) => [...m].map(([id, label]) => ({ id, label })).sort((x, y) => x.label.localeCompare(y.label, locale));
  return { branches: sorted(branches), custodians: sorted(custodians) };
}

/** Assets in the branch and with the custodian chosen; an empty choice keeps all, REGISTER_NONE keeps those without one. */
export function filterRegister<T extends RegisterAsset>(assets: readonly T[], f: RegisterFilter): T[] {
  const keep = (want: string, have: string | undefined) => !want || (want === REGISTER_NONE ? !have : want === have);
  return assets.filter((a) => {
    const p = placementOfRow(a);
    return keep(f.branchId, p?.branch?.id) && keep(f.custodianId, p?.custodian?.id);
  });
}

export const REGISTER_CSV_COLUMNS = [
  'number', 'name', 'acquired', 'cost', 'depreciation', 'impairment', 'bookValue', 'status', 'disposed',
  'branch', 'department', 'costCenter', 'custodian',
] as const;

/** The register as CSV, one row per asset with where it is and who holds it. Headings and status words come from the screen. */
export function assetRegisterCsv(
  assets: readonly RegisterAsset[], heading: (column: (typeof REGISTER_CSV_COLUMNS)[number]) => string,
  statusLabel: (status: string) => string, locale: string,
): string {
  const cell = csvField;
  const coded = (n: Named | null | undefined) => (n ? [n.code, localName(n, locale)].filter(Boolean).join(' ') : '');
  const rows: string[][] = [REGISTER_CSV_COLUMNS.map((c) => heading(c))];
  for (const a of assets) {
    const p = placementOfRow(a);
    rows.push([
      str(a['asset_number']), str(a['name']), str(a['acquisition_date']).slice(0, 10),
      str(a['acquisition_cost']), str(a['accumulated_depreciation']), str(a['accumulated_impairment']), str(a['current_book_value']),
      statusLabel(str(a['status'])), str(a['disposal_date']).slice(0, 10),
      p?.branch ? localName(p.branch, locale) : '', coded(p?.department), coded(p?.costCenter),
      p?.custodian ? [p.custodian.number, p.custodian.name].filter(Boolean).join(' ') : '',
    ]);
  }
  return rows.map((r) => r.map(cell).join(',')).join('\r\n');
}
