/**
 * Depreciation runs of a legal entity (API: GET/POST /api/v1/entities/:entityId/depreciation-runs).
 * A run charges every active asset for the period holding its date and posts one journal;
 * there is one run per period, and only a period that takes postings (open or soft-closed) is run.
 * The nightly job runs each ended period by itself; this is the same run by hand.
 */
import { readApiError } from './api-error';
import type { Period } from './periods';

type Fetch = typeof fetch;
const base = (entityId: string) => `/api/v1/entities/${encodeURIComponent(entityId)}/depreciation-runs`;
const headers = (token: string | null, json = false): Record<string, string> => ({
  ...(token ? { Authorization: `Bearer ${token}` } : {}),
  ...(json ? { 'Content-Type': 'application/json' } : {}),
});

export type DepreciationRunRow = {
  id: string;
  periodId: string | null;
  periodName: string | null;
  periodNumber: number | null;
  periodStart: string | null;
  periodEnd: string | null;
  runDate: string;
  status: string;
  totalDepreciation: string | null;
  journalId: string | null;
  journalNumber: string | null;
  /** Who ran it; null for the nightly job. */
  createdByName: string | null;
  assetCount: number;
  createdAt: string;
};

export type SkippedAsset = { assetId: string; assetNumber: string; reason: string };

/** What running answers: the run posted (or found again), or, with nothing due, only the assets left out. */
export type DepreciationOutcome = {
  id?: string;
  totalDepreciation?: string;
  journalId?: string | null;
  lines?: Array<{ assetId: string; amount: string }>;
  skipped: SkippedAsset[];
};

export async function listDepreciationRuns(token: string | null, entityId: string, fetcher: Fetch = fetch): Promise<DepreciationRunRow[]> {
  const response = await fetcher(base(entityId), { headers: headers(token), cache: 'no-store' });
  if (!response.ok) throw await readApiError(response, 'Unable to load depreciation runs');
  return (await response.json()).runs;
}

/** Runs depreciation for a period, dated its last day. The key makes a repeated click find the same run. */
export async function runDepreciation(
  token: string | null, entityId: string, period: Pick<Period, 'id' | 'endDate'>, idempotencyKey: string, fetcher: Fetch = fetch,
): Promise<DepreciationOutcome> {
  const response = await fetcher(base(entityId), {
    method: 'POST',
    headers: headers(token, true),
    body: JSON.stringify({ runDate: period.endDate, periodId: period.id, idempotencyKey }),
  });
  if (!response.ok) throw await readApiError(response, 'Depreciation was not run');
  const body = (await response.json()) as DepreciationOutcome;
  return { ...body, skipped: body.skipped ?? [] };
}

/**
 * The periods that can be depreciated now, oldest first: ended on or before today, taking postings,
 * and not yet run. Only the first is offered: periods are run in order, as the nightly job runs them.
 */
export function periodsToDepreciate(periods: Period[], runs: Pick<DepreciationRunRow, 'periodId'>[], today: string): Period[] {
  const done = new Set(runs.map((r) => r.periodId).filter(Boolean));
  return periods
    .filter((p) => (p.state === 'OPEN' || p.state === 'SOFT_CLOSE') && p.endDate <= today && !done.has(p.id))
    .sort((a, b) => a.endDate.localeCompare(b.endDate));
}

