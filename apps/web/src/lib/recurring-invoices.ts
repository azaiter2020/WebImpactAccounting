/**
 * Recurring invoices (API: /api/v1/entities/:entityId/recurring-invoices for customers,
 * /recurring-supplier-invoices for suppliers): a customer or supplier invoice kept as a template with a schedule (every month, quarter or year on a day of the month).
 * On each date a DRAFT invoice numbered <code>-<date> is made from it, prepared by the template's
 * owner (whoever last saved or resumed it); someone else posts it. A foreign-currency invoice is
 * made without a rate: the approver gives it when posting. When one cannot be made, the template
 * pauses with the reason until someone resumes it.
 */
import { readApiError } from './api-error';
import {
  addDays, invoiceFormProblem, invoiceRequest, newInvoiceForm, noRate, type InvoiceForm, type Kind, type Party,
} from './ar-ap';
import { translate, type Locale } from './i18n';
import { scheduleProblem, type Frequency, type RecurringError, type RecurringStatus, type RecurringStep, type ScheduleForm } from './recurring-journals';
import { problemIn, type Problem } from './form-problem';

export { FREQUENCIES, describeSchedule, recurringActions } from './recurring-journals';

export type InvoiceTemplateLine = {
  description?: string; quantity: string; unitPrice: string; taxAmount: string; accountId: string; taxCodeId?: string;
  /** The project each invoice made takes this line's income or cost to. */
  projectId?: string;
  /** The item each invoice made names on this line. */
  itemId?: string;
};
/** The invoice a template makes: the receivable (customers) or payable (suppliers) account goes with it. */
export type InvoiceTemplate = { currency: string; arAccountId?: string; apAccountId?: string; taxAccountId?: string; lines: InvoiceTemplateLine[] };

export type RecurringInvoice = {
  id: string;
  kind: Kind;
  code: string;
  name: string;
  /** The customer or the supplier. */
  party: { id: string; code: string; name: string };
  frequency: Frequency;
  dayOfMonth: number;
  dueDays: number;
  startDate: string;
  endDate: string | null;
  nextDate: string | null;
  status: RecurringStatus;
  lastError: RecurringError | null;
  owner: { id: string; name: string };
  version: number;
  template: InvoiceTemplate;
  currency: string;
  total: string;
  upcoming: string[];
  nextNumber: string | null;
  updatedAt: string;
};

export type InvoiceOccurrence = {
  id: string;
  date: string;
  outcome: 'CREATED' | 'FAILED';
  error: RecurringError | null;
  invoice: { id: string; number: string; status: string | null } | null;
  madeBy: { id: string; name: string };
  createdAt: string;
};

export type RecurringInvoiceDetail = RecurringInvoice & { occurrences: InvoiceOccurrence[] };

type Fetch = typeof fetch;
const headers = (token: string, json = false): Record<string, string> => ({
  ...(json ? { 'Content-Type': 'application/json' } : {}), ...(token ? { Authorization: `Bearer ${token}` } : {}),
});
const base = (entityId: string, kind: Kind) =>
  `/api/v1/entities/${encodeURIComponent(entityId)}/${kind === 'ap' ? 'recurring-supplier-invoices' : 'recurring-invoices'}`;

async function send<T>(fetcher: Fetch, url: string, init: NonNullable<Parameters<Fetch>[1]>, fallback: string): Promise<T> {
  const response = await fetcher(url, { cache: 'no-store', ...init });
  if (!response.ok) throw await readApiError(response, fallback);
  return response.json() as Promise<T>;
}

export const listRecurringInvoices = async (token: string, entityId: string, kind: Kind, fetcher: Fetch = fetch) =>
  (await send<{ recurringInvoices: RecurringInvoice[] }>(fetcher, base(entityId, kind), { headers: headers(token) }, 'Unable to load the recurring invoices')).recurringInvoices;

export const getRecurringInvoice = (token: string, entityId: string, kind: Kind, id: string, fetcher: Fetch = fetch) =>
  send<RecurringInvoiceDetail>(fetcher, `${base(entityId, kind)}/${encodeURIComponent(id)}`, { headers: headers(token) }, 'Unable to load the recurring invoice');

export type RecurringInvoiceCreate = {
  code: string; name: string; partyId: string; frequency: Frequency; dayOfMonth: number; dueDays: number;
  startDate: string; endDate: string | null; template: InvoiceTemplate;
};

export const createRecurringInvoice = (token: string, entityId: string, kind: Kind, body: RecurringInvoiceCreate, fetcher: Fetch = fetch) =>
  send<RecurringInvoiceDetail>(fetcher, base(entityId, kind), { method: 'POST', headers: headers(token, true), body: JSON.stringify(body) }, 'Unable to save the recurring invoice');

export type RecurringInvoiceChanges = Partial<{
  name: string; partyId: string; frequency: Frequency; dayOfMonth: number; dueDays: number; nextDate: string; endDate: string | null; template: InvoiceTemplate;
}>;

type Saved = Pick<RecurringInvoice, 'id' | 'version' | 'kind'>;

export const updateRecurringInvoice = (token: string, entityId: string, t: Saved, changes: RecurringInvoiceChanges, fetcher: Fetch = fetch) =>
  send<RecurringInvoiceDetail>(fetcher, `${base(entityId, t.kind)}/${encodeURIComponent(t.id)}`, {
    method: 'PATCH', headers: headers(token, true), body: JSON.stringify({ ...changes, expectedVersion: t.version }),
  }, 'Unable to save the recurring invoice');

export const recurringInvoiceStep = (
  token: string, entityId: string, t: Saved, step: RecurringStep, extra: { nextDate?: string } = {}, fetcher: Fetch = fetch,
) => send<RecurringInvoiceDetail>(fetcher, `${base(entityId, t.kind)}/${encodeURIComponent(t.id)}/${step}`, {
  method: 'POST', headers: headers(token, true), body: JSON.stringify({ expectedVersion: t.version, ...extra }),
}, 'Unable to change the recurring invoice');

// ---------- The form ----------

/** The schedule part of the form, plus days until due; the invoice part is an InvoiceForm dated the first (or next) date. */
export type InvoiceScheduleForm = ScheduleForm & { dueDays: string };

export const newInvoiceScheduleForm = (today: string): InvoiceScheduleForm => ({
  code: '', name: '', frequency: 'MONTHLY', dayOfMonth: String(Number(today.slice(8, 10))), endDate: '', dueDays: '30',
});

export const invoiceScheduleForm = (t: RecurringInvoice): InvoiceScheduleForm => ({
  code: t.code, name: t.name, frequency: t.frequency, dayOfMonth: String(t.dayOfMonth), endDate: t.endDate ?? '', dueDays: String(t.dueDays),
});

/** A stored decimal as typed text: '2.500000' -> '2.5', '0' -> ''. */
const typed = (value: string | number | undefined, blankZero = false) => {
  const text = String(value ?? '');
  const plain = text.includes('.') ? text.replace(/0+$/, '').replace(/\.$/, '') : text;
  return blankZero && Number(plain) === 0 ? '' : plain;
};

export const newTemplateForm = (today: string, currency: string): InvoiceForm => newInvoiceForm(today, currency);

/** The template as the invoice form shows it, dated its next date (or start). */
export function templateInvoiceForm(t: RecurringInvoice): InvoiceForm {
  const date = t.nextDate ?? t.startDate;
  return {
    partyId: t.party.id, invoiceNumber: '', supplierReference: '', invoiceDate: date, dueDate: addDays(date, t.dueDays),
    currency: t.template.currency, rate: noRate(), taxAccountId: t.template.taxAccountId ?? '',
    lines: t.template.lines.map((l) => ({
      description: l.description ?? '', quantity: typed(l.quantity), unitPrice: typed(l.unitPrice), taxAmount: typed(l.taxAmount, true),
      accountId: l.accountId, goodsReceiptId: '', ...(l.taxCodeId ? { taxCodeId: l.taxCodeId } : {}), ...(l.projectId ? { projectId: l.projectId } : {}), ...(l.itemId ? { itemId: l.itemId } : {}),
    })),
  };
}

/** The form as an invoice the checks of the invoice form can read (number and due date are the template's own). */
const asInvoice = (form: InvoiceForm, code: string, dueDays: number): InvoiceForm => ({
  ...form, invoiceNumber: code || 'X', dueDate: addDays(form.invoiceDate, Number.isFinite(dueDays) ? dueDays : 0), rate: noRate(),
});

/** The template a form saves: the invoice request less its party, number, dates and rate (the party's control account goes with it). */
export function invoiceTemplateRequest(kind: Kind, form: InvoiceForm, parties: Party[], baseCurrency: string): InvoiceTemplate {
  const request = invoiceRequest(asInvoice(form, 'X', 0), kind, parties, baseCurrency, null) as ReturnType<typeof invoiceRequest> & { arAccountId?: string; apAccountId?: string };
  return {
    currency: request.currency,
    ...(kind === 'ap' ? { apAccountId: request.apAccountId! } : { arAccountId: request.arAccountId! }),
    ...(request.taxAccountId ? { taxAccountId: request.taxAccountId } : {}),
    lines: request.lines.map((l) => ({
      ...(l.description ? { description: l.description } : {}), quantity: l.quantity, unitPrice: l.unitPrice, taxAmount: l.taxAmount, accountId: l.accountId,
      ...(l.taxCodeId ? { taxCodeId: l.taxCodeId } : {}),
      ...(l.projectId ? { projectId: l.projectId } : {}),
      ...(l.itemId ? { itemId: l.itemId } : {}),
    })),
  };
}

/** What stops the template being saved, or null. */
export function recurringInvoiceProblem(
  kind: Kind, s: InvoiceScheduleForm, form: InvoiceForm, parties: Party[], baseCurrency: string, isNew: boolean, locale: Locale = 'en',
): Problem | null {
  const schedule = scheduleProblem({ ...s, name: s.name.trim() ? s.name : '-' }, form.invoiceDate, isNew, locale);
  if (schedule) return schedule;
  if (!s.name.trim()) return problemIn('name', translate(locale, 'ri.problem.name'));
  const due = Number(s.dueDays);
  if (!/^\d{1,4}$/.test(s.dueDays.trim()) || due > 3650) return problemIn('due', translate(locale, 'ri.problem.dueDays'));
  return invoiceFormProblem(asInvoice(form, s.code.trim() || 'NEW', due), kind, parties, baseCurrency, locale);
}
