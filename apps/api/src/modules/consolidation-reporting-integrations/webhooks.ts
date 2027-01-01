/**
 * Webhooks: business events from the outbox (outbox_event, written in the same
 * transaction as the change) delivered to the HTTPS endpoints a tenant subscribed.
 *
 * - dispatchOutbox: each unpublished event becomes one delivery per active subscription
 *   of its tenant that wants its type (at most once: a unique index), then is published.
 * - deliverDueWebhooks: sends due deliveries, signed, and retries failures with back-off
 *   (RETRY_MINUTES) up to MAX_ATTEMPTS. A subscription failing DISABLE_AFTER times in a
 *   row is switched off, with the reason; switching it on again starts the count afresh.
 *
 * Each request carries X-Impact-Signature: t=<unix seconds>,v1=<hex HMAC-SHA256 of
 * "<t>.<body>" with the subscription's signing secret>, so the receiver can check it came
 * from here and is recent. The body is the same on every attempt.
 *
 * Requests go only to public addresses: the host is resolved and every address checked
 * when connecting (not just when saved), so a name that later points inside the network
 * is refused too. Redirects are not followed. WEBHOOK_ALLOW_PRIVATE=true lifts this for
 * development (and allows http); it is refused in production.
 */
import { createHmac, randomBytes } from 'node:crypto';
import { lookup as dnsLookup, type LookupAddress } from 'node:dns';
import http from 'node:http';
import https from 'node:https';
import { BlockList, isIP } from 'node:net';
import { Buffer } from 'node:buffer';
import type { FastifyInstance } from 'fastify';
import { getEnv } from '../../config/index.js';

type Db = FastifyInstance['pg']['system'];

/** The events a subscription may ask for (outbox_event.event_type). */
export const WEBHOOK_EVENTS = [
  'journal_posted', 'customer_invoice_posted', 'customer_invoice_paid', 'customer_receipt_recorded', 'supplier_invoice_posted', 'supplier_invoice_paid', 'supplier_payment_recorded',
] as const;
/** Sent by "Send a test event"; never from the outbox. */
export const TEST_EVENT = 'webhook_test';
export const MAX_ATTEMPTS = 6;
/** Minutes to wait after the nth failed attempt. */
export const RETRY_MINUTES = [1, 5, 15, 60, 240];
export const DISABLE_AFTER = 20;
export const TIMEOUT_MS = 10_000;
/** A claimed delivery not finished by then (the worker stopped) is tried again. */
const CLAIM_SECONDS = 120;
/** How many subscriptions are sent to at the same time. */
const SIDE_BY_SIDE = 10;

export function newSigningSecret(): string {
  return `whsec_${randomBytes(32).toString('base64url')}`;
}

export function signature(secret: string, timestamp: number, body: string): string {
  return createHmac('sha256', secret).update(`${timestamp}.${body}`, 'utf8').digest('hex');
}

export function signatureHeader(secret: string, timestamp: number, body: string): string {
  return `t=${timestamp},v1=${signature(secret, timestamp, body)}`;
}

// ── Where requests may go ─────────────────────────────────────────────────

const blocked = new BlockList();
for (const [net, prefix] of [
  ['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8], ['169.254.0.0', 16], ['172.16.0.0', 12],
  ['192.0.0.0', 24], ['192.0.2.0', 24], ['192.168.0.0', 16], ['198.18.0.0', 15], ['198.51.100.0', 24], ['203.0.113.0', 24],
  ['224.0.0.0', 4], ['240.0.0.0', 4],
] as const) blocked.addSubnet(net, prefix, 'ipv4');
for (const [net, prefix] of [
  ['::', 128], ['::1', 128], ['fc00::', 7], ['fe80::', 10], ['ff00::', 8], ['2001:db8::', 32], ['64:ff9b::', 96],
] as const) blocked.addSubnet(net, prefix, 'ipv6');

/** Whether a request may go to this address: public unicast only (IPv4-mapped IPv6 checked as IPv4). */
export function addressAllowed(address: string): boolean {
  const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/i.exec(address);
  if (mapped) return addressAllowed(mapped[1]!);
  const family = isIP(address);
  if (family === 4) return !blocked.check(address, 'ipv4');
  if (family === 6) return !blocked.check(address, 'ipv6');
  return false;
}

export function privateAllowed(): boolean {
  const env = getEnv();
  return env.WEBHOOK_ALLOW_PRIVATE === 'true' && env.NODE_ENV !== 'production';
}

/** Why this endpoint can't be used, or null. Checks what can be checked without resolving the name. */
/** Why an endpoint is refused, by code (sent to the web app, which shows it in the user's language). */
export const ENDPOINT_PROBLEMS = {
  endpoint_invalid: 'Give a full address, such as https://example.com/hooks/impact',
  endpoint_not_https: 'Webhooks are sent only to https:// addresses',
  endpoint_credentials: 'Leave the user name and password out of the address',
  endpoint_too_long: 'The address is too long',
  endpoint_private: 'Webhooks are sent only to public addresses',
} as const;
export type EndpointProblem = keyof typeof ENDPOINT_PROBLEMS;

export function endpointProblemCode(url: string, allowPrivate = privateAllowed()): EndpointProblem | null {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return 'endpoint_invalid';
  }
  if (parsed.protocol !== 'https:' && !(allowPrivate && parsed.protocol === 'http:')) return 'endpoint_not_https';
  if (parsed.username || parsed.password) return 'endpoint_credentials';
  if (url.length > 2000) return 'endpoint_too_long';
  if (!allowPrivate) {
    const host = parsed.hostname.replace(/^\[|\]$/g, '');
    if (host === 'localhost' || host.endsWith('.localhost') || host.endsWith('.local') || host.endsWith('.internal')) {
      return 'endpoint_private';
    }
    if (isIP(host) && !addressAllowed(host)) return 'endpoint_private';
  }
  return null;
}

/** endpointProblemCode, in words. */
export function endpointProblem(url: string, allowPrivate = privateAllowed()): string | null {
  const code = endpointProblemCode(url, allowPrivate);
  return code ? ENDPOINT_PROBLEMS[code] : null;
}

export interface WebhookRequest { url: string; headers: Record<string, string>; body: string }
/** Sends one request. `allowPrivate`: what endpoints it may reach (privateAllowed() when unset). */
export type WebhookTransport = ((request: WebhookRequest) => Promise<{ status: number }>) & { allowPrivate?: boolean };

/**
 * Sends with node's http(s), checking each resolved address as the connection is made.
 * The response body is read and dropped; redirects count as a failure (3xx is not 2xx).
 */
export function httpTransport(allowPrivate = privateAllowed(), timeoutMs = TIMEOUT_MS): WebhookTransport {
  const lookup = (hostname: string, options: object, callback: (err: Error | null, address: string | LookupAddress[], family?: number) => void) => {
    dnsLookup(hostname, { ...options, all: true }, (err, addresses) => {
      if (err) return callback(err, '');
      const list = addresses as LookupAddress[];
      const refused = list.find((a) => !addressAllowed(a.address));
      if (!allowPrivate && (list.length === 0 || refused)) {
        return callback(new Error(`Refused: ${hostname} resolves to a private address`), '');
      }
      if ((options as { all?: boolean }).all) return callback(null, list);
      return callback(null, list[0]!.address, list[0]!.family);
    });
  };
  const send: WebhookTransport = (request) => new Promise((resolve, reject) => {
    const url = new URL(request.url);
    // A literal address is connected to without a lookup: check it here.
    const literal = url.hostname.replace(/^\[|\]$/g, '');
    if (!allowPrivate && isIP(literal) && !addressAllowed(literal)) {
      reject(new Error(`Refused: ${literal} is a private address`));
      return;
    }
    const client = url.protocol === 'https:' ? https : http;
    const late = () => req.destroy(new Error(`No answer within ${timeoutMs / 1000} seconds`));
    // For the whole exchange: `timeout` below only sees silence, not an answer that trickles in.
    const deadline = setTimeout(late, timeoutMs);
    const req = client.request(url, {
      method: 'POST',
      headers: { ...request.headers, 'Content-Length': String(Buffer.byteLength(request.body)) },
      lookup: lookup as never,
      timeout: timeoutMs,
    }, (res) => {
      res.resume();
      res.on('end', () => resolve({ status: res.statusCode ?? 0 }));
      res.on('error', reject);
    });
    req.on('timeout', late);
    req.on('error', reject);
    req.on('close', () => clearTimeout(deadline));
    req.end(request.body);
  });
  send.allowPrivate = allowPrivate;
  return send;
}

// ── Outbox to deliveries ──────────────────────────────────────────────────

/** The body sent for an event: the same on every attempt. */
export function envelope(event: { id: string; type: string; createdAt: Date | string; tenantId: string; data: unknown }) {
  return {
    id: event.id,
    type: event.type,
    createdAt: new Date(event.createdAt).toISOString(),
    tenantId: event.tenantId,
    data: event.data,
  };
}

/** Turns unpublished outbox events into deliveries and marks them published. Returns how many of each. */
export async function dispatchOutbox(db: Db, options: { tenantId?: string; limit?: number } = {}): Promise<{ events: number; deliveries: number }> {
  return db.transaction(async (client: { query: Db['query'] }) => {
    const events = await client.query(
      `SELECT id, tenant_id, event_type, payload, created_at FROM outbox_event
        WHERE published_at IS NULL AND tenant_id IS NOT NULL AND ($1::uuid IS NULL OR tenant_id = $1::uuid)
        ORDER BY created_at
        LIMIT $2
        FOR UPDATE SKIP LOCKED`,
      [options.tenantId ?? null, options.limit ?? 500]
    );
    if (events.rows.length === 0) return { events: 0, deliveries: 0 };
    let deliveries = 0;
    for (const e of events.rows) {
      const body = envelope({ id: e.id, type: e.event_type, createdAt: e.created_at, tenantId: e.tenant_id, data: e.payload });
      const made = await client.query(
        `INSERT INTO webhook_delivery (tenant_id, subscription_id, outbox_event_id, event_type, payload, status, next_attempt_at)
         SELECT s.tenant_id, s.id, $2::uuid, $3::text, $4::jsonb, 'PENDING', now()
           FROM webhook_subscription s
          WHERE s.tenant_id = $1 AND s.is_active AND $3::text = ANY(s.event_types)
         ON CONFLICT DO NOTHING
         RETURNING id`,
        [e.tenant_id, e.id, e.event_type, JSON.stringify(body)]
      );
      deliveries += made.rows.length;
    }
    await client.query(
      `UPDATE outbox_event SET published_at = now(), attempts = attempts + 1 WHERE id = ANY($1::uuid[])`,
      [events.rows.map((e: { id: string }) => e.id)]
    );
    return { events: events.rows.length, deliveries };
  });
}

/** A connection failure in words, with the technical code kept at the end. */
export function describeFailure(e: unknown): string {
  const code = (e as { code?: string } | null)?.code ?? '';
  const text = e instanceof Error ? e.message : String(e);
  const said: Record<string, string> = {
    ENOTFOUND: 'The address could not be found (no such host name)',
    EAI_AGAIN: 'The host name could not be looked up just now',
    ECONNREFUSED: 'The endpoint refused the connection',
    ECONNRESET: 'The endpoint closed the connection',
    ETIMEDOUT: 'The endpoint did not answer in time',
    CERT_HAS_EXPIRED: 'The endpoint\'s TLS certificate has expired',
    DEPTH_ZERO_SELF_SIGNED_CERT: 'The endpoint\'s TLS certificate is self-signed',
    SELF_SIGNED_CERT_IN_CHAIN: 'The endpoint\'s TLS certificate is not trusted',
    UNABLE_TO_VERIFY_LEAF_SIGNATURE: 'The endpoint\'s TLS certificate could not be verified',
    ERR_TLS_CERT_ALTNAME_INVALID: 'The endpoint\'s TLS certificate is for another name',
  };
  return (said[code] ? `${said[code]} (${code})` : text).slice(0, 500);
}

export function retryDelayMinutes(attempts: number): number {
  return RETRY_MINUTES[Math.min(Math.max(attempts, 1), RETRY_MINUTES.length) - 1]!;
}

export interface DeliveryOutcome { id: string; status: 'DELIVERED' | 'PENDING' | 'FAILED'; httpStatus: number | null; error: string | null }

/** Sends one claimed delivery and records how it went. */
async function sendOne(db: Db, transport: WebhookTransport, row: {
  id: string; subscription_id: string; event_type: string; payload: unknown; attempts: number; endpoint_url: string; signing_secret: string;
}): Promise<DeliveryOutcome> {
  const body = JSON.stringify(row.payload);
  const timestamp = Math.floor(Date.now() / 1000);
  const started = Date.now();
  let httpStatus: number | null = null;
  let error: string | null = null;
  const problem = endpointProblemCode(row.endpoint_url, transport.allowPrivate ?? privateAllowed());
  if (problem) {
    // Ends with its code, like describeFailure, so the web app can say it in the user's language.
    error = `${ENDPOINT_PROBLEMS[problem]} (${problem})`;
  } else {
    try {
      httpStatus = (await transport({
        url: row.endpoint_url,
        headers: {
          'Content-Type': 'application/json',
          'User-Agent': 'ImpactERP-Webhooks/1',
          'X-Impact-Event': row.event_type,
          'X-Impact-Delivery': row.id,
          'X-Impact-Signature': signatureHeader(row.signing_secret, timestamp, body),
        },
        body,
      })).status;
      if (httpStatus < 200 || httpStatus >= 300) error = `HTTP ${httpStatus}`;
    } catch (e) {
      error = describeFailure(e);
    }
  }
  const ok = error === null;
  // A test is tried once: it should say at once whether the endpoint works.
  const status = ok ? 'DELIVERED' : row.attempts >= MAX_ATTEMPTS || row.event_type === TEST_EVENT ? 'FAILED' : 'PENDING';
  await db.query(
    `UPDATE webhook_delivery
        SET status = $2::text, last_http_status = $3, last_error = $4, response_ms = $5, claimed_until = NULL,
            delivered_at = CASE WHEN $2::text = 'DELIVERED' THEN now() ELSE NULL END,
            next_attempt_at = CASE WHEN $2::text = 'PENDING' THEN now() + make_interval(mins => $6) ELSE next_attempt_at END
      WHERE id = $1`,
    [row.id, status, httpStatus, error, Date.now() - started, retryDelayMinutes(row.attempts)]
  );
  // A run of failures switches the subscription off; a success resets the count. Tests don't count.
  if (row.event_type !== TEST_EVENT) await db.query(
    `UPDATE webhook_subscription
        SET consecutive_failures = CASE WHEN $2 THEN 0 ELSE consecutive_failures + 1 END,
            is_active = CASE WHEN NOT $2 AND consecutive_failures + 1 >= $3 THEN false ELSE is_active END,
            status = CASE WHEN NOT $2 AND consecutive_failures + 1 >= $3 THEN 'DISABLED' ELSE status END,
            disabled_reason = CASE WHEN NOT $2 AND consecutive_failures + 1 >= $3
              THEN 'Switched off after ' || $3 || ' failed attempts in a row; the last: ' || $4 ELSE disabled_reason END,
            updated_at = now()
      WHERE id = $1`,
    [row.subscription_id, ok, DISABLE_AFTER, error ?? '']
  );
  return { id: row.id, status, httpStatus, error };
}

// The oldest delivery due of each subscription, except those in $3.
// A CTE, so the LIMIT holds: an IN (subquery) may be run again and claim more rows.
const CLAIM = `
  WITH due AS (
    SELECT d2.id FROM webhook_subscription s2
      JOIN LATERAL (
        SELECT d3.id FROM webhook_delivery d3
         WHERE d3.subscription_id = s2.id AND d3.status = 'PENDING' AND d3.next_attempt_at <= now()
           AND (d3.claimed_until IS NULL OR d3.claimed_until < now())
           AND (s2.is_active OR d3.event_type = '${TEST_EVENT}')
         ORDER BY d3.next_attempt_at, d3.id LIMIT 1) oldest ON true
      JOIN webhook_delivery d2 ON d2.id = oldest.id
     WHERE s2.signing_secret IS NOT NULL AND ($1::uuid IS NULL OR s2.tenant_id = $1::uuid) AND s2.id <> ALL($3::uuid[])
       AND d2.status = 'PENDING' AND (d2.claimed_until IS NULL OR d2.claimed_until < now())
     ORDER BY d2.next_attempt_at
     LIMIT $2
     FOR UPDATE OF d2 SKIP LOCKED)
  UPDATE webhook_delivery d SET attempts = d.attempts + 1, claimed_until = now() + make_interval(secs => ${CLAIM_SECONDS})
    FROM due, webhook_subscription s
   WHERE d.id = due.id AND s.id = d.subscription_id
  RETURNING d.id, d.subscription_id, d.event_type, d.payload, d.attempts, s.endpoint_url, s.signing_secret`;

/** Sends the deliveries that are due (all tenants, or one). Safe to run concurrently. */
export async function deliverDueWebhooks(
  db: Db, transport: WebhookTransport, options: { tenantId?: string; limit?: number } = {}
): Promise<DeliveryOutcome[]> {
  // Deliveries for a subscription switched off or removed meanwhile are not sent.
  await db.query(
    `UPDATE webhook_delivery d SET status = 'CANCELLED', last_error = 'The subscription is switched off', claimed_until = NULL
       FROM webhook_subscription s
      WHERE s.id = d.subscription_id AND d.status = 'PENDING' AND NOT s.is_active AND d.event_type <> $2
        AND ($1::uuid IS NULL OR d.tenant_id = $1::uuid)`,
    [options.tenantId ?? null, TEST_EVENT]
  );
  // One to each subscription at a time, several side by side, claimed just before they are sent: a
  // slow endpoint holds up nobody else, and no claim runs out while its delivery still waits.
  const limit = options.limit ?? 50;
  const outcomes: DeliveryOutcome[] = [];
  const unreachable: string[] = [];
  while (outcomes.length < limit) {
    const claimed = await db.query(CLAIM, [options.tenantId ?? null, Math.min(SIDE_BY_SIDE, limit - outcomes.length), unreachable]);
    if (claimed.rows.length === 0) break;
    const sent = await Promise.all(claimed.rows.map((row: Parameters<typeof sendOne>[2]) => sendOne(db, transport, row)));
    outcomes.push(...sent);
    // It gave no answer: what else it has waits for the next round, a minute later.
    sent.forEach((o, i) => { if (o.error !== null && o.httpStatus === null) unreachable.push(claimed.rows[i].subscription_id); });
  }
  return outcomes;
}

/**
 * Records a test delivery for a subscription (sent even while it is switched off) and sends it now.
 * It is claimed as it is made, or the background sender could take it first and leave nothing to answer with.
 * Null when the subscription has no signing secret.
 */
export async function sendTestEvent(db: Db, transport: WebhookTransport, tenantId: string, subscriptionId: string, userId: string): Promise<DeliveryOutcome | null> {
  const made = await db.query(
    `INSERT INTO webhook_delivery (tenant_id, subscription_id, event_type, payload, status, next_attempt_at, attempts, claimed_until)
     SELECT s.tenant_id, s.id, $3::text, jsonb_build_object('id', gen_random_uuid(), 'type', $3::text, 'createdAt', to_jsonb(now()),
              'tenantId', s.tenant_id, 'data', jsonb_build_object('subscriptionId', s.id, 'requestedBy', $4::uuid)), 'PENDING', now(), 1, now() + make_interval(secs => ${CLAIM_SECONDS})
       FROM webhook_subscription s WHERE s.id = $2 AND s.tenant_id = $1 AND s.signing_secret IS NOT NULL
     RETURNING id, subscription_id, event_type, payload, attempts,
       (SELECT endpoint_url FROM webhook_subscription WHERE id = $2) AS endpoint_url,
       (SELECT signing_secret FROM webhook_subscription WHERE id = $2) AS signing_secret`,
    [tenantId, subscriptionId, TEST_EVENT, userId]
  );
  const claimed = made.rows[0] as Parameters<typeof sendOne>[2] | undefined;
  return claimed ? sendOne(db, transport, claimed) : null;
}
