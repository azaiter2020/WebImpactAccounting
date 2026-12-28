/**
 * Payment reminders (API: /api/v1/entities/:entityId/payment-reminders): the customers with
 * invoices past due by some days, and reminder letters recorded per customer (1 a first reminder,
 * 2 a second, 3 a final notice) that keep the overdue invoices as they stood. The letter is printed,
 * or saved as a PDF from the print dialog, at /ar/reminders/print?id=, or emailed once to the
 * customer's address (again only if that email failed or was cancelled).
 */
import { readApiError } from './api-error';
import type { MessageKey } from './i18n';

export type ReminderCustomer = {
  id: string; code: string; name: string; nameAr: string | null; email: string | null; phone: string | null; taxId: string | null;
};
export type ReminderInvoice = {
  invoiceId: string; invoiceNumber: string; invoiceDate: string; dueDate: string; currency: string; total: string; open: string; daysOverdue: number;
};
export type CurrencyTotal = { currency: string; amount: string };

export type DueCustomer = {
  customer: ReminderCustomer; invoices: ReminderInvoice[]; totals: CurrencyTotal[]; oldestDays: number;
  lastReminder: { id: string; date: string; level: number; stillOpen: boolean } | null;
  nextLevel: number;
  /** A reminder already recorded on the date asked (recording again returns it). */
  remindedOn: string | null;
};
export type DueList = { asOf: string; minDays: number; customers: DueCustomer[] };

export type Reminder = {
  id: string; date: string; level: number; customer: ReminderCustomer; invoices: ReminderInvoice[]; totals: CurrencyTotal[];
  createdBy: { id: string; name: string }; createdAt: string;
  /** When it was emailed, to whom, by whom, and how that email stands (older APIs send none). */
  email?: ReminderEmail | null;
};
export type ReminderEmail = {
  to: string; at: string; by: { id: string; name: string }; language: 'en' | 'ar';
  status: 'PENDING' | 'SENT' | 'FAILED' | 'CANCELLED' | string | null;
};

type Fetch = typeof fetch;
const headers = (token: string, json = false): Record<string, string> => ({
  ...(json ? { 'Content-Type': 'application/json' } : {}), ...(token ? { Authorization: `Bearer ${token}` } : {}),
});
const base = (entityId: string) => `/api/v1/entities/${encodeURIComponent(entityId)}/payment-reminders`;

async function send<T>(fetcher: Fetch, url: string, init: NonNullable<Parameters<Fetch>[1]>, fallback: string): Promise<T> {
  const response = await fetcher(url, { cache: 'no-store', ...init });
  if (!response.ok) throw await readApiError(response, fallback);
  return response.json() as Promise<T>;
}

export const getDueReminders = (token: string, entityId: string, asOf: string, minDays: number, fetcher: Fetch = fetch) =>
  send<DueList>(fetcher, `${base(entityId)}/due?asOf=${encodeURIComponent(asOf)}&minDays=${encodeURIComponent(String(minDays))}`,
    { headers: headers(token) }, 'Unable to load the overdue invoices');

export const listReminders = async (token: string, entityId: string, customerId: string | null = null, fetcher: Fetch = fetch) =>
  (await send<{ reminders: Reminder[] }>(fetcher, `${base(entityId)}${customerId ? `?customerId=${encodeURIComponent(customerId)}` : ''}`,
    { headers: headers(token) }, 'Unable to load the payment reminders')).reminders;

export const getReminder = (token: string, entityId: string, id: string, fetcher: Fetch = fetch) =>
  send<Reminder>(fetcher, `${base(entityId)}/${encodeURIComponent(id)}`, { headers: headers(token) }, 'Unable to load the payment reminder');

/** Records a reminder for a customer on a date (the same customer and date again returns the first). */
export const recordReminder = (token: string, entityId: string, customerId: string, asOf: string, minDays: number, fetcher: Fetch = fetch) =>
  send<Reminder>(fetcher, base(entityId), { method: 'POST', headers: headers(token, true), body: JSON.stringify({ customerId, asOf, minDays }) },
    'Unable to record the payment reminder');

/** Emails a recorded reminder to the customer's address, in English or Arabic. */
export const emailReminder = (token: string, entityId: string, id: string, language: 'en' | 'ar', fetcher: Fetch = fetch) =>
  send<Reminder>(fetcher, `${base(entityId)}/${encodeURIComponent(id)}/email`, { method: 'POST', headers: headers(token, true), body: JSON.stringify({ language }) },
    'Unable to email the payment reminder');

/**
 * Whether the reminder can be emailed now: 'ready', 'noAddress' (the customer has no email),
 * or 'emailed' (an email is on its way or delivered; one that failed or was cancelled may be sent again).
 */
export function emailState(reminder: Reminder): 'ready' | 'noAddress' | 'emailed' {
  if (reminder.email && (reminder.email.status === 'PENDING' || reminder.email.status === 'SENT')) return 'emailed';
  return reminder.customer.email?.trim() ? 'ready' : 'noAddress';
}

/** The outbox status in words. */
export const emailStatusKey = (status: string | null): MessageKey =>
  (status === 'SENT' ? 'rem.mail.sent' : status === 'PENDING' ? 'rem.mail.pending' : status === 'FAILED' ? 'rem.mail.failed' : 'rem.mail.cancelled');

export const reminderPrintHref = (id: string) => `/ar/reminders/print?id=${encodeURIComponent(id)}`;

/** The id in /ar/reminders/print?id=, when it is one. */
export function readReminderId(search: string): string | null {
  const id = new globalThis.URLSearchParams(search).get('id');
  return id && /^[0-9a-f-]{36}$/i.test(id) ? id : null;
}

/** The level in words: first reminder, second reminder, final notice. */
export const levelKey = (level: number): MessageKey =>
  (level >= 3 ? 'rem.level.3' : level === 2 ? 'rem.level.2' : 'rem.level.1');

/** The letter's body for its level. */
export const letterKey = (level: number): MessageKey =>
  (level >= 3 ? 'rem.letter.3' : level === 2 ? 'rem.letter.2' : 'rem.letter.1');

/** The days-overdue filter as typed, or null when it is not a whole number from 0 to 3650. */
export function parseMinDays(text: string): number | null {
  if (!/^\d{1,4}$/.test(text.trim())) return null;
  const days = Number(text.trim());
  return days <= 3650 ? days : null;
}
