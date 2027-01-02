/**
 * Customers and suppliers (API: /api/v1/entities/:id/customers, /suppliers;
 * PATCH .../:partyId edits one). The code is fixed once created. The control
 * (receivable/payable) account stays once the party has posted documents: its
 * balance is on that account.
 */

import { readApiError } from './api-error';
import { amountString, parseAmount } from './amounts';
import { translate, type Locale } from './i18n';
import { KIND_TEXT, type Kind } from './ar-ap';
import { ibanProblem, isValidSwift, normalizeIban, normalizeSwift } from '@impact-erp/domain/bank-account';
import { problemIn, type Problem } from './form-problem';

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
  /** Null: the reader may not see it. */
  credit_limit?: string | null;
  withholding_tax_rate?: string;
  account_id: string | null;
  is_active: boolean;
  account_locked: boolean;
  /** Suppliers: where they are paid, and who last changed that (and when). */
  bank_name?: string | null;
  bank_account_name?: string | null;
  bank_account_number?: string | null;
  iban?: string | null;
  swift_bic?: string | null;
  bank_details_changed_at?: string | null;
  bank_details_changed_by_name?: string | null;
  /** Suppliers on payment hold: nothing is paid to them. Why, who held them and when. */
  payment_hold?: boolean;
  payment_hold_reason?: string | null;
  payment_hold_at?: string | null;
  payment_hold_by_name?: string | null;
  /** Customers on sales hold: no sales order, no posted invoice. Why, who held them and when. */
  sales_hold?: boolean;
  sales_hold_reason?: string | null;
  sales_hold_at?: string | null;
  sales_hold_by_name?: string | null;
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
  /** Suppliers only. */
  bankName: string;
  bankAccountName: string;
  bankAccountNumber: string;
  iban: string;
  swiftBic: string;
};

const BANK_FIELDS = ['bankName', 'bankAccountName', 'bankAccountNumber', 'iban', 'swiftBic'] as const;

export const PARTY_TEXT = {
  ar: { accountType: 'ASSET', extraLabel: 'Credit limit', extraField: 'creditLimit', extraColumn: 'credit_limit' },
  ap: { accountType: 'LIABILITY', extraLabel: 'Withholding tax (%)', extraField: 'withholdingTaxRate', extraColumn: 'withholding_tax_rate' },
} as const;

type Fetch = typeof fetch;

const headers = (token: string, json = false): Record<string, string> => ({
  ...(json ? { 'Content-Type': 'application/json' } : {}),
  ...(token ? { Authorization: `Bearer ${token}` } : {}),
});

const failure = (response: Response, fallback: string): Promise<Error> => readApiError(response, fallback);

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

/** A party's hold, whichever kind: a customer's sales hold, a supplier's payment hold. */
export function holdOf(record: PartyRecord, kind: Kind): { held: boolean; reason: string | null; at: string | null; by: string | null } {
  return kind === 'ar'
    ? { held: Boolean(record.sales_hold), reason: record.sales_hold_reason ?? null, at: record.sales_hold_at ?? null, by: record.sales_hold_by_name ?? null }
    : { held: Boolean(record.payment_hold), reason: record.payment_hold_reason ?? null, at: record.payment_hold_at ?? null, by: record.payment_hold_by_name ?? null };
}

/** Puts a customer on sales hold or a supplier on payment hold (a reason is needed), or lifts the hold. */
export async function setPartyHold(token: string, entityId: string, kind: Kind, id: string, hold: boolean, reason: string, fetcher: Fetch = fetch): Promise<PartyRecord> {
  const response = await fetcher(`${url(entityId, kind, id)}/${kind === 'ar' ? 'sales-hold' : 'payment-hold'}`, {
    method: 'POST', headers: headers(token, true), body: JSON.stringify(hold ? { hold, reason } : { hold }),
  });
  if (!response.ok) throw await failure(response, 'Unable to change the hold');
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
function plain(value: string | null | undefined): string {
  if (!value) return '0';
  const parsed = parseAmount(value);
  return parsed === null ? value : amountString(parsed);
}

export function newPartyForm(currency: string): PartyForm {
  return {
    code: '', name: '', nameAr: '', taxId: '', email: '', phone: '', currency,
    paymentTermDays: '30', extra: '0', accountId: '', isActive: true,
    bankName: '', bankAccountName: '', bankAccountNumber: '', iban: '', swiftBic: '',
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
    bankName: record.bank_name ?? '',
    bankAccountName: record.bank_account_name ?? '',
    bankAccountNumber: record.bank_account_number ?? '',
    iban: record.iban ?? '',
    swiftBic: record.swift_bic ?? '',
  };
}

/** What stops the form being sent, or null (in the language). */
export function partyFormProblem(form: PartyForm, kind: Kind, creating: boolean, locale: Locale = 'en', /** The company codes parties left without one. */ numbered = false): Problem | null {
  if (creating && !form.code.trim() && !numbered) return problemIn('code', translate(locale, `party.${kind}.problemCode`));
  if (!form.name.trim()) return problemIn('name', translate(locale, `party.${kind}.problemName`));
  if (form.email.trim() && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(form.email.trim())) return problemIn('email', translate(locale, 'party.problemEmail'));
  const days = form.paymentTermDays.trim();
  if (!/^\d+$/.test(days) || Number(days) > 3650) return problemIn('terms', translate(locale, 'party.problemTerms'));
  const extra = parseAmount(form.extra);
  if (extra === null) return problemIn('extra', translate(locale, 'party.problemExtra', { label: translate(locale, `party.${kind}.extra`) }));
  if (kind === 'ap' && extra > BigInt(100) * BigInt(10000)) return problemIn('extra', translate(locale, 'party.problemWithholding'));
  if (!form.accountId) return problemIn('account', translate(locale, `party.${kind}.problemAccount`));
  if (kind === 'ap') {
    const iban = normalizeIban(form.iban);
    const wrong = iban ? ibanProblem(iban) : null;
    if (wrong) return problemIn('iban', translate(locale, `err.iban_${wrong}`, { iban }));
    const swift = normalizeSwift(form.swiftBic);
    if (swift && !isValidSwift(swift)) return problemIn('swift', translate(locale, 'err.swift_invalid', { swift }));
  }
  return null;
}

const optional = (text: string) => text.trim() || undefined;

export function createPartyRequest(form: PartyForm, kind: Kind, /** Whether the user may set the credit limit (customers) or bank details (suppliers). */ sensitive = true) {
  return {
    code: form.code.trim(),
    name: form.name.trim(),
    nameAr: optional(form.nameAr),
    taxId: optional(form.taxId),
    email: optional(form.email),
    phone: optional(form.phone),
    currency: optional(form.currency),
    paymentTermDays: Number(form.paymentTermDays.trim()),
    ...(kind === 'ar' && !sensitive ? {} : { [PARTY_TEXT[kind].extraField]: Number(amountString(parseAmount(form.extra) ?? BigInt(0))) }),
    accountId: form.accountId,
    ...(kind === 'ap' && sensitive ? Object.fromEntries(BANK_FIELDS.map((field) => [field, optional(bankValue(field, form[field]))])) : {}),
  };
}

/** IBAN and SWIFT as the API keeps them (upper case, no spaces), so an unchanged one is not sent again. */
function bankValue(field: (typeof BANK_FIELDS)[number], value: string): string {
  if (field === 'iban') return normalizeIban(value);
  if (field === 'swiftBic') return normalizeSwift(value);
  return value.trim();
}

/** Whether the supplier's bank details in the form differ from those saved. */
export function bankDetailsChanged(form: PartyForm, record: PartyRecord | null): boolean {
  const before = record ? partyForm(record, 'ap') : null;
  return BANK_FIELDS.some((field) => bankValue(field, form[field]) !== bankValue(field, before?.[field] ?? ''));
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
  if (kind === 'ap') {
    for (const field of BANK_FIELDS) {
      const now = bankValue(field, form[field]);
      if (now !== bankValue(field, before[field])) changes[field] = now === '' ? null : now;
    }
  }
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
