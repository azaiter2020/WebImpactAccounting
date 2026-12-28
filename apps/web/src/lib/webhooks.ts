/**
 * Settings › Webhooks: company events sent to the company's own HTTPS endpoints,
 * signed with a secret shown once (API: /api/v1/integrations/webhooks).
 */
import { hasMessage, readApiError } from './api-error';
import type { Translate } from './i18n';

type Fetch = typeof fetch;

export const WEBHOOK_EVENTS = [
  'journal_posted', 'customer_invoice_posted', 'customer_invoice_paid', 'customer_receipt_recorded', 'supplier_invoice_posted', 'supplier_invoice_paid', 'supplier_payment_recorded',
] as const;
export type WebhookEvent = typeof WEBHOOK_EVENTS[number];

export interface Webhook {
  id: string;
  endpointUrl: string;
  eventTypes: WebhookEvent[];
  description: string | null;
  isActive: boolean;
  disabledReason: string | null;
  consecutiveFailures: number;
  createdAt: string;
  updatedAt: string;
  lastDelivery: { status: string; at: string | null; httpStatus: number | null; error: string | null } | null;
}

export interface Delivery {
  id: string;
  eventId: string | null;
  eventType: string;
  test: boolean;
  status: 'PENDING' | 'DELIVERED' | 'FAILED' | 'CANCELLED';
  attempts: number;
  httpStatus: number | null;
  error: string | null;
  responseMs: number | null;
  nextAttemptAt: string | null;
  deliveredAt: string | null;
  createdAt: string;
}

function headers(token: string, json = false): Record<string, string> {
  return { ...(json ? { 'Content-Type': 'application/json' } : {}), Authorization: `Bearer ${token}` };
}

async function send<T>(fetcher: Fetch, url: string, token: string, fallback: string, method = 'GET', body?: unknown): Promise<T> {
  const response = await fetcher(url, {
    method, headers: headers(token, body !== undefined), cache: 'no-store',
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
  if (!response.ok) throw await readApiError(response, fallback);
  return response.status === 204 ? (undefined as T) : response.json();
}

const BASE = '/api/v1/integrations/webhooks';
const one = (id: string) => `${BASE}/${encodeURIComponent(id)}`;

export const listWebhooks = async (token: string, fetcher: Fetch = fetch) =>
  send<{ webhooks: Webhook[]; events: WebhookEvent[] }>(fetcher, BASE, token, 'Unable to load the webhooks');

/** The new webhook, with its signing secret: shown this once. */
export const createWebhook = (token: string, input: { endpointUrl: string; eventTypes: WebhookEvent[]; description?: string }, fetcher: Fetch = fetch) =>
  send<Webhook & { signingSecret: string }>(fetcher, BASE, token, 'Unable to add the webhook', 'POST', input);

export const updateWebhook = (
  token: string, id: string, change: Partial<{ endpointUrl: string; eventTypes: WebhookEvent[]; description: string | null; isActive: boolean }>,
  fetcher: Fetch = fetch,
) => send<Webhook>(fetcher, one(id), token, 'Unable to change the webhook', 'PATCH', change);

/** A new signing secret, shown this once; the old one stops working at once. */
export const replaceSecret = (token: string, id: string, fetcher: Fetch = fetch) =>
  send<Webhook & { signingSecret: string }>(fetcher, `${one(id)}/secret`, token, 'Unable to make a new secret', 'POST', {});

export const removeWebhook = (token: string, id: string, fetcher: Fetch = fetch) =>
  send<void>(fetcher, one(id), token, 'Unable to remove the webhook', 'DELETE');

export const sendTest = (token: string, id: string, fetcher: Fetch = fetch) =>
  send<{ delivered: boolean; httpStatus: number | null; error: string | null }>(fetcher, `${one(id)}/test`, token, 'Unable to send a test event', 'POST', {});

export const listDeliveries = async (token: string, id: string, fetcher: Fetch = fetch) =>
  (await send<{ deliveries: Delivery[] }>(fetcher, `${one(id)}/deliveries`, token, 'Unable to load the deliveries')).deliveries;

export const retryDelivery = (token: string, id: string, deliveryId: string, fetcher: Fetch = fetch) =>
  send<{ queued: boolean }>(fetcher, `${one(id)}/deliveries/${encodeURIComponent(deliveryId)}/retry`, token, 'Unable to try it again', 'POST', {});

/**
 * Why a delivery failed, in the user's language. The API's words end with a code in
 * brackets (ENOTFOUND, a TLS code, endpoint_private...): known codes are translated
 * and keep the code; anything else (HTTP 500) is shown as it is.
 */
export function failureText(error: string, t: Translate): string {
  const code = /\(([A-Za-z_]+)\)$/.exec(error)?.[1];
  if (code) {
    for (const key of [`hook.fail.${code}`, `err.${code}`]) {
      if (hasMessage(key)) return `${t(key)} (${code})`;
    }
  }
  return error;
}

const OFF_REASONS: Record<string, 'hook.off.person' | 'hook.off.newSecret' | 'hook.off.unsigned'> = {
  'Switched off by a person': 'hook.off.person',
  'Switched off: switch it on when the receiver has the new secret': 'hook.off.newSecret',
  'Saved before webhooks were signed: make a signing secret, then switch it on': 'hook.off.unsigned',
};

/** Why a webhook was switched off, in the user's language when the reason is one the API writes. */
export function offReasonText(reason: string, t: Translate): string {
  const known = OFF_REASONS[reason];
  if (known) return t(known);
  const failures = /^Switched off after (\d+) failed attempts in a row; the last: ([\s\S]*)$/.exec(reason);
  if (failures) return t('hook.off.failures', { count: failures[1]!, last: failureText(failures[2]!, t) });
  return reason;
}

/** Why the add form can't be sent yet, as an i18n key, or null. Mirrors the API's own checks for a quick answer. */
export function webhookFormProblem(endpointUrl: string, eventTypes: string[]): 'hook.err.url' | 'hook.err.https' | 'hook.err.events' | null {
  let url: URL;
  try {
    url = new URL(endpointUrl.trim());
  } catch {
    return 'hook.err.url';
  }
  if (url.protocol !== 'https:') return 'hook.err.https';
  if (eventTypes.length === 0) return 'hook.err.events';
  return null;
}

/** Whether a delivery can be tried again from the screen. */
export const retryable = (d: Pick<Delivery, 'status' | 'test'>) => !d.test && (d.status === 'FAILED' || d.status === 'CANCELLED');
