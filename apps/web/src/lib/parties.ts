/**
 * Customers and suppliers (API: /api/v1/entities/:id/customers, /suppliers;
 * PATCH .../:partyId edits one). The code is fixed once created. The control
 * (receivable/payable) account stays once the party has posted documents: its
 * balance is on that account.
 */

import { amountString, parseAmount } from './amounts';
import { translate, type Locale } from './i18n';
import { KIND_TEXT, type Kind } from './ar-ap';

export type PartyRecord = {
  id: string;
  code: string;
  name: string;
  name_ar: string | null;
  tax_id: string | null;
  email: string | null;
  phone: string | null;
  currency: string | null;
  payment_term_days: number;
  /** Customers: the credit limit. Suppliers: the withholding tax rate (percent). */
  credit_limit?: string;
  withholding_tax_rate?: string;
  account_id: string | null;
  is_active: boolean;
  account_locked: boolean;
};

export type PartyForm = {
  code: string;
  name: string;
  nameAr: string;
  taxId: string;
  email: string;
  phone: string;
  currency: string;
  paymentTermDays: string;
  /** The credit limit (customers) or withholding tax rate (suppliers). */
  extra: string;
  accountId: string;
  isActive: boolean;
};

export const PARTY_TEXT = {
  ar: { accountType: 'ASSET', extraLabel: 'Credit limit', extraField: 'creditLimit', extraColumn: 'credit_limit' },
  ap: { accountType: 'LIABILITY', extraLabel: 'Withholding tax (%)', extraField: 'withholdingTaxRate', extraColumn: 'withholding_tax_rate' },
} as const;

type Fetch = typeof fetch;

const headers = (token: string, json = false): Record<string, string> => ({
  ...(json ? { 'Content-Type': 'application/json' } : {}),
  ...(token ? { Authorization: `Bearer ${token}` } : {}),
});

async function failure(response: Response, fallback: string): Promise<Error> {
  try {
    const body = await response.json();
    const message = body?.issues?.[0]?.message ?? body?.error;
    if (typeof message === 'string') return new Error(message);
  } catch {
    // Not JSON: use the fallback.
  }
  return new Error(fallback);
}

const url = (entityId: string, kind: Kind, id?: string) =>
  `/api/v1/entities/${encodeURIComponent(entityId)}/${KIND_TEXT[kind].partyPath}${id ? `/${encodeURIComponent(id)}` : ''}`;

export async function listPartyRecords(token: string, entityId: string, kind: Kind, fetcher: Fetch = fetch): Promise<PartyRecord[]> {
  const path = KIND_TEXT[kind].partyPath;
  const response = await fetcher(url(entityId, kind), { headers: headers(token), cache: 'no-store' });
  if (!response.ok) throw await failure(response, `Unable to load the ${path}`);
  return ((await response.json())[path] ?? []) as PartyRecord[];
}

export async function createParty(token: string, entityId: string, kind: Kind, body: unknown, fetcher: Fetch = fetch): Promise<{ id: string }> {
  const response = await fetcher(url(entityId, kind), { method: 'POST', headers: headers(token, true), body: JSON.stringify(body) });
  if (!response.ok) throw await failure(response, `Unable to create the ${KIND_TEXT[kind].party}`);
  return response.json();
}

export async function updateParty(
  token: string, entityId: string, kind: Kind, id: string, body: unknown, fetcher: Fetch = fetch,
): Promise<PartyRecord> {
  const response = await fetcher(url(entityId, kind, id), { method: 'PATCH', headers: headers(token, true), body: JSON.stringify(body) });
  if (!response.ok) throw await failure(response, `Unable to save the ${KIND_TEXT[kind].party}`);
  return response.json();
}

/** A stored amount without its trailing zeros ('1000.0000' -> '1000'). */
function plain(value: string | undefined): string {
  if (!value) return '0';
  const parsed = parseAmount(value);
  return parsed === null ? value : amountString(parsed);
}

export function newPartyForm(currency: string): PartyForm {
  return {
    code: '', name: '', nameAr: '', taxId: '', email: '', phone: '', currency,
    paymentTermDays: '30', extra: '0', accountId: '', isActive: true,
  };
}

export function partyForm(record: PartyRecord, kind: Kind): PartyForm {
  return {
    code: record.code,
    name: record.name,
    nameAr: record.name_ar ?? '',
    taxId: record.tax_id ?? '',
    email: record.email ?? '',
    phone: record.phone ?? '',
    currency: record.currency ?? '',
    paymentTermDays: String(record.payment_term_days ?? 0),
    extra: plain(record[PARTY_TEXT[kind].extraColumn]),
    accountId: record.account_id ?? '',
    isActive: record.is_active,
  };
}

/** What stops the form being sent, or null (in the language). */
export function partyFormProblem(form: PartyForm, kind: Kind, creating: boolean, locale: Locale = 'en'): string | null {
  if (creating && !form.code.trim()) return translate(locale, `party.${kind}.problemCode`);
  if (!form.name.trim()) return translate(locale, `party.${kind}.problemName`);
  if (form.email.trim() && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(form.email.trim())) return translate(locale, 'party.problemEmail');
  const days = form.paymentTermDays.trim();
  if (!/^\d+$/.test(days) || Number(days) > 3650) return translate(locale, 'party.problemTerms');
  const extra = parseAmount(form.extra);
  if (extra === null) return translate(locale, 'party.problemExtra', { label: translate(locale, `party.${kind}.extra`) });
  if (kind === 'ap' && extra > BigInt(100) * BigInt(10000)) return translate(locale, 'party.problemWithholding');
  if (!form.accountId) return translate(locale, `party.${kind}.problemAccount`);
  return null;
}

const optional = (text: string) => text.trim() || undefined;

export function createPartyRequest(form: PartyForm, kind: Kind) {
  return {
    code: form.code.trim(),
    name: form.name.trim(),
    nameAr: optional(form.nameAr),
    taxId: optional(form.taxId),
    email: optional(form.email),
    phone: optional(form.phone),
    currency: optional(form.currency),
    paymentTermDays: Number(form.paymentTermDays.trim()),
    [PARTY_TEXT[kind].extraField]: Number(amountString(parseAmount(form.extra) ?? BigInt(0))),
    accountId: form.accountId,
  };
}

/** Only what changed; a cleared optional field is sent as null. */
export function updatePartyRequest(form: PartyForm, record: PartyRecord, kind: Kind): Record<string, unknown> {
  const before = partyForm(record, kind);
  const changes: Record<string, unknown> = {};
  const text = (field: 'name' | 'nameAr' | 'taxId' | 'email' | 'phone' | 'currency', clearable = true) => {
    const now = form[field].trim();
    if (now !== before[field].trim()) changes[field] = now === '' && clearable ? null : now;
  };
  text('name', false);
  text('nameAr');
  text('taxId');
  text('email');
  text('phone');
  text('currency');
  if (Number(form.paymentTermDays.trim()) !== Number(before.paymentTermDays)) changes['paymentTermDays'] = Number(form.paymentTermDays.trim());
  const extra = parseAmount(form.extra);
  if (extra !== null && extra !== parseAmount(before.extra)) changes[PARTY_TEXT[kind].extraField] = Number(amountString(extra));
  if (form.accountId && form.accountId !== before.accountId) changes['accountId'] = form.accountId;
  if (form.isActive !== before.isActive) changes['isActive'] = form.isActive;
  return changes;
}

/** Why the control account can't change, or null (in the language). */
export function accountLockReason(record: PartyRecord | null, kind: Kind, locale: Locale = 'en'): string | null {
  if (!record?.account_locked || !record.account_id) return null;
  return translate(locale, `party.${kind}.lock`, { name: record.name });
}

export type AssignResult = { updated: number; codes: string[]; remaining: number };

/** Sets `accountId` as the control account of the parties that have none (all of them, or `partyIds`). */
export async function assignControlAccount(
  token: string, entityId: string, kind: Kind, accountId: string, partyIds?: string[], fetcher: Fetch = fetch,
): Promise<AssignResult> {
  const response = await fetcher(`${url(entityId, kind)}/assign-account`, {
    method: 'POST', headers: headers(token, true), body: JSON.stringify({ accountId, ...(partyIds ? { partyIds } : {}) }),
  });
  if (!response.ok) throw await failure(response, `Unable to set the ${KIND_TEXT[kind].account} account`);
  return response.json();
}

/** The parties with no control account: they can't take documents until one is set. */
export function partiesWithoutAccount(records: PartyRecord[]): PartyRecord[] {
  return records.filter((r) => !r.account_id);
}
