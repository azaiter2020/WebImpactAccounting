/**
 * Settings › Emails sent: the company's email outbox, for administrators. What
 * went, what is waiting, what failed and why, and sending a failed one again
 * (API: /api/v1/email-messages). The text of an email is never shown.
 */
import { readApiError } from './api-error';
import type { MessageKey } from './i18n';

type Fetch = typeof fetch;

export const EMAIL_STATUSES = ['PENDING', 'SENT', 'FAILED', 'CANCELLED'] as const;
export type EmailStatus = typeof EMAIL_STATUSES[number];

export interface EmailMessage {
  id: string;
  kind: string;
  to: string;
  subject: string;
  status: EmailStatus;
  attempts: number;
  lastError: string | null;
  createdAt: string;
  sentAt: string | null;
  nextAttemptAt: string | null;
  user: { id: string; name: string };
  retriable: boolean;
}

export interface EmailList {
  emails: EmailMessage[];
  counts: Record<EmailStatus, number>;
  kinds: string[];
  more: boolean;
}

export interface EmailFilter {
  status?: EmailStatus | '';
  kind?: string;
  q?: string;
  before?: string;
  limit?: number;
}

/** The kinds of email the system sends, by name (others are shown by their code). */
export const KIND_LABEL: Record<string, MessageKey> = {
  customer_invoice: 'outbox.kind.customer_invoice',
  customer_receipt: 'outbox.kind.customer_receipt',
  customer_quotation: 'outbox.kind.customer_quotation',
  supplier_purchase_order: 'outbox.kind.supplier_purchase_order',
  customer_sales_order: 'outbox.kind.customer_sales_order',
  customer_statement: 'outbox.kind.customer_statement',
  payment_reminder: 'outbox.kind.payment_reminder',
  payment_advice: 'outbox.kind.payment_advice',
  report_schedule_run: 'outbox.kind.report_schedule_run',
  user_invitation: 'outbox.kind.user_invitation',
  password_reset: 'outbox.kind.password_reset',
  email_confirmation: 'outbox.kind.email_confirmation',
  period_close_reminder: 'outbox.kind.period_close_reminder',
};

export const STATUS_LABEL: Record<EmailStatus, MessageKey> = {
  PENDING: 'outbox.st.PENDING', SENT: 'outbox.st.SENT', FAILED: 'outbox.st.FAILED', CANCELLED: 'outbox.st.CANCELLED',
};

export const STATUS_CLASS: Record<EmailStatus, string> = {
  PENDING: 'status warning', SENT: 'status', FAILED: 'status danger', CANCELLED: 'status muted-status',
};

/** The list's address, with only the filters given. */
export function emailsUrl(filter: EmailFilter = {}): string {
  const params = new globalThis.URLSearchParams();
  if (filter.status) params.set('status', filter.status);
  if (filter.kind) params.set('kind', filter.kind);
  if (filter.q?.trim()) params.set('q', filter.q.trim());
  if (filter.before) params.set('before', filter.before);
  if (filter.limit) params.set('limit', String(filter.limit));
  const query = params.toString();
  return `/api/v1/email-messages${query ? `?${query}` : ''}`;
}

export async function listEmails(token: string, filter: EmailFilter = {}, fetcher: Fetch = fetch): Promise<EmailList> {
  const response = await fetcher(emailsUrl(filter), { headers: { Authorization: `Bearer ${token}` }, cache: 'no-store' });
  if (!response.ok) throw await readApiError(response, 'Unable to load the emails');
  return response.json();
}

/** Puts a failed email back in the queue: it is sent again shortly. */
export async function retryEmail(token: string, id: string, fetcher: Fetch = fetch): Promise<EmailMessage> {
  const response = await fetcher(`/api/v1/email-messages/${encodeURIComponent(id)}/retry`, {
    method: 'POST', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }, body: '{}', cache: 'no-store',
  });
  if (!response.ok) throw await readApiError(response, 'Unable to send the email again');
  return response.json();
}

/** Replaces one email in a list (after it was sent again), keeping the order. */
export function replaceEmail(list: EmailMessage[], changed: EmailMessage): EmailMessage[] {
  return list.map((e) => (e.id === changed.id ? changed : e));
}
