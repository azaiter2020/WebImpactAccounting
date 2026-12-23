/**
 * Asset counts (API: asset-verifications): a sheet for a day, for one branch or the whole company,
 * listing the assets that should be there and who held them. The counter marks each found, missing
 * or damaged; someone who neither made nor filled it in completes it. Nothing is posted.
 */
import { readApiError } from './api-error';

type Fetch = typeof fetch;
const base = (entityId: string) => `/api/v1/entities/${encodeURIComponent(entityId)}/asset-verifications`;
const headers = (token: string | null, json = false): Record<string, string> => ({
  ...(token ? { Authorization: `Bearer ${token}` } : {}),
  ...(json ? { 'Content-Type': 'application/json' } : {}),
});

export const RESULTS = ['FOUND', 'MISSING', 'DAMAGED'] as const;
export type CountResult = (typeof RESULTS)[number];
export type VerificationStatus = 'DRAFT' | 'COMPLETED' | 'CANCELLED';

type Branch = { id?: string; name: string; nameAr: string | null } | null;
export type VerificationHeader = {
  id: string; number: string; date: string; status: VerificationStatus; note: string | null; branch: Branch;
  createdBy: string; createdAt: string; countedBy: string | null; countedAt: string | null; completedBy: string | null; completedAt: string | null;
};
export type VerificationSummary = VerificationHeader & { assets: number; checked: number; problems: number };
export type VerificationLine = {
  lineNumber: number; assetId: string; assetNumber: string; name: string; assetStatus: string; bookValue: string;
  branch: Branch; custodian: { number: string; name: string } | null; result: CountResult | null; note: string | null;
};
export type Verification = VerificationHeader & {
  lines: VerificationLine[]; totals: { assets: number; found: number; missing: number; damaged: number; open: number };
};

/** What the sheet would save: each asset's result and note as typed, the changed ones only. */
export function changedLines(sheet: Verification, typed: Record<string, { result: CountResult | ''; note: string }>) {
  return sheet.lines.flatMap((l) => {
    const now = typed[l.assetId];
    if (!now) return [];
    const result = now.result || null;
    const note = now.note.trim() || null;
    return result === l.result && note === l.note ? [] : [{ assetId: l.assetId, result, note }];
  });
}

export type FollowUp = 'writeOff' | 'impair' | 'disposed' | null;

/**
 * What a completed count leaves to do for an asset: write off one found missing, impair one found
 * damaged that still has a book value. 'disposed' once the asset has gone from the register.
 */
export function followUp(sheet: Pick<Verification, 'status'>, line: Pick<VerificationLine, 'result' | 'assetStatus' | 'bookValue'>): FollowUp {
  if (sheet.status !== 'COMPLETED' || (line.result !== 'MISSING' && line.result !== 'DAMAGED')) return null;
  if (line.assetStatus === 'DISPOSED') return 'disposed';
  if (line.assetStatus !== 'ACTIVE' && line.assetStatus !== 'FULLY_DEPRECIATED') return null;
  if (line.result === 'MISSING') return 'writeOff';
  return Number(line.bookValue) > 0 ? 'impair' : null;
}

/** A new sheet's number from the day: AV-YYYYMMDD, with -2, -3 … when taken. */
export function nextNumber(day: string, taken: string[]): string {
  const stem = `AV-${day.replace(/-/g, '')}`;
  if (!taken.includes(stem)) return stem;
  let n = 2;
  while (taken.includes(`${stem}-${n}`)) n++;
  return `${stem}-${n}`;
}

async function send<T>(token: string | null, url: string, method: string, body: unknown, fallback: string, fetcher: Fetch): Promise<T> {
  const response = await fetcher(url, { method, headers: headers(token, body !== undefined), ...(body !== undefined ? { body: JSON.stringify(body) } : {}), cache: 'no-store' });
  if (!response.ok) throw await readApiError(response, fallback);
  return response.json() as Promise<T>;
}

export const listVerifications = async (token: string | null, entityId: string, fetcher: Fetch = fetch) =>
  (await send<{ verifications: VerificationSummary[] }>(token, base(entityId), 'GET', undefined, 'Unable to load the asset counts', fetcher)).verifications;
export const getVerification = (token: string | null, entityId: string, id: string, fetcher: Fetch = fetch) =>
  send<Verification>(token, `${base(entityId)}/${encodeURIComponent(id)}`, 'GET', undefined, 'Unable to load the asset count', fetcher);
export const createVerification = (token: string | null, entityId: string,
  body: { verificationNumber: string; verificationDate: string; branchId: string | null; note?: string; idempotencyKey: string }, fetcher: Fetch = fetch) =>
  send<Verification>(token, base(entityId), 'POST', body, 'Unable to make the asset count', fetcher);
export const fillVerification = (token: string | null, entityId: string, id: string, lines: ReturnType<typeof changedLines>, fetcher: Fetch = fetch) =>
  send<Verification>(token, `${base(entityId)}/${encodeURIComponent(id)}/lines`, 'PUT', { lines }, 'Unable to save the asset count', fetcher);
export const verificationStep = (token: string | null, entityId: string, id: string, step: 'complete' | 'cancel', fetcher: Fetch = fetch) =>
  send<Verification>(token, `${base(entityId)}/${encodeURIComponent(id)}/${step}`, 'POST', {}, 'Unable to change the asset count', fetcher);
