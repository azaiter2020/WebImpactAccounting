import { createHmac, randomUUID } from 'node:crypto';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { TestData, call, integrationEnabled, login, startApp, type TestTenant } from '../../test/fixtures.js';
import {
  DISABLE_AFTER, MAX_ATTEMPTS, addressAllowed, describeFailure, deliverDueWebhooks, dispatchOutbox, endpointProblem, endpointProblemCode, httpTransport,
  retryDelayMinutes, sendTestEvent, signatureHeader,
} from './webhooks.js';

/** A local endpoint that records what it is sent and answers with `status`. */
async function receiver() {
  const got: Array<{ headers: http.IncomingHttpHeaders; body: string }> = [];
  const state = { status: 200 };
  const server = http.createServer((req, res) => {
    let body = '';
    req.on('data', (c) => { body += c; });
    req.on('end', () => {
      got.push({ headers: req.headers, body });
      res.statusCode = state.status;
      res.end('ok');
    });
  });
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  const { port } = server.address() as AddressInfo;
  return { got, state, port, url: `http://127.0.0.1:${port}/hook`, close: () => new Promise((done) => server.close(done)) };
}

describe('webhook signing and where requests may go', () => {
  it('signs the timestamp and body with the secret', () => {
    const header = signatureHeader('whsec_abc', 1_800_000_000, '{"a":1}');
    const expected = createHmac('sha256', 'whsec_abc').update('1800000000.{"a":1}').digest('hex');
    expect(header).toBe(`t=1800000000,v1=${expected}`);
  });

  it.each([
    ['8.8.8.8', true], ['2606:4700:4700::1111', true], ['10.1.2.3', false], ['127.0.0.1', false], ['169.254.169.254', false],
    ['172.20.0.1', false], ['192.168.1.1', false], ['100.64.0.1', false], ['0.0.0.0', false], ['::1', false], ['fd00::1', false],
    ['fe80::1', false], ['::ffff:127.0.0.1', false], ['::ffff:8.8.8.8', true], ['not-an-ip', false],
  ])('allows %s: %s', (address, allowed) => {
    expect(addressAllowed(address)).toBe(allowed);
  });

  it('takes only public https endpoints, unless private ones are allowed (development)', () => {
    expect(endpointProblem('https://hooks.example.com/impact', false)).toBeNull();
    expect(endpointProblem('http://hooks.example.com/impact', false)).toBe('Webhooks are sent only to https:// addresses');
    expect(endpointProblem('https://127.0.0.1/x', false)).toBe('Webhooks are sent only to public addresses');
    expect(endpointProblem('https://[::1]/x', false)).toBe('Webhooks are sent only to public addresses');
    expect(endpointProblem('https://localhost/x', false)).toBe('Webhooks are sent only to public addresses');
    expect(endpointProblem('https://metadata.google.internal/x', false)).toBe('Webhooks are sent only to public addresses');
    expect(endpointProblem('https://user:pw@hooks.example.com/x', false)).toBe('Leave the user name and password out of the address');
    expect(endpointProblem('hooks.example.com', false)).toMatch(/^Give a full address/);
    expect(endpointProblem('ftp://hooks.example.com', true)).toBe('Webhooks are sent only to https:// addresses');
    expect(endpointProblem('http://127.0.0.1:9000/x', true)).toBeNull();
    // Each refusal has a code, which the web app shows in the user's language.
    expect(['hooks.example.com', 'http://hooks.example.com/x', 'https://u:p@hooks.example.com/x', `https://hooks.example.com/${'x'.repeat(2000)}`, 'https://10.1.2.3/x']
      .map((url) => endpointProblemCode(url, false)))
      .toEqual(['endpoint_invalid', 'endpoint_not_https', 'endpoint_credentials', 'endpoint_too_long', 'endpoint_private']);
  });

  it('gives up on an answer that trickles in without end', async () => {
    const server = http.createServer((_req, res) => {
      res.writeHead(200);
      const drip = setInterval(() => res.write('.'), 50);
      res.on('close', () => clearInterval(drip));
    });
    await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
    try {
      const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/hook`;
      await expect(httpTransport(true, 400)({ headers: {}, body: '{}', url })).rejects.toThrow('No answer within 0.4 seconds');
    } finally {
      await new Promise((done) => server.close(done));
    }
  });

  it('refuses to connect to a private address, given as an address or found by name', async () => {
    const r = await receiver();
    try {
      const send = httpTransport(false);
      const request = { headers: {}, body: '{}' };
      await expect(send({ ...request, url: r.url })).rejects.toThrow('127.0.0.1 is a private address');
      await expect(send({ ...request, url: `http://localhost:${r.port}/hook` })).rejects.toThrow('resolves to a private address');
      expect(r.got).toHaveLength(0);
      expect((await httpTransport(true)({ ...request, url: r.url })).status).toBe(200);
    } finally {
      await r.close();
    }
  });

  it('says in words why a connection failed', () => {
    expect(describeFailure(Object.assign(new Error('getaddrinfo ENOTFOUND x.example.com'), { code: 'ENOTFOUND' })))
      .toBe('The address could not be found (no such host name) (ENOTFOUND)');
    expect(describeFailure(new Error('something else'))).toBe('something else');
  });

  it('waits longer after each failed attempt', () => {
    expect([1, 2, 3, 4, 5, 6].map(retryDelayMinutes)).toEqual([1, 5, 15, 60, 240, 240]);
  });
});

describe.skipIf(!integrationEnabled)('webhooks', () => {
  let app: FastifyInstance;
  let data: TestData;
  let T: TestTenant;
  let other: TestTenant;
  let admin: string;
  let otherAdmin: string;
  let r: Awaited<ReturnType<typeof receiver>>;
  const local = httpTransport(true);

  beforeAll(async () => {
    app = await startApp();
    data = new TestData();
    T = await data.tenant('hooks');
    other = await data.tenant('hooks-other');
    admin = (await login(app, (await data.user('hooks-admin', { tenant: T, role: 'tenant_admin' })).email)).accessToken;
    otherAdmin = (await login(app, (await data.user('hooks-other', { tenant: other, role: 'tenant_admin' })).email)).accessToken;
    r = await receiver();
  });

  afterAll(async () => {
    await r?.close();
    await app?.close();
    await data?.cleanup();
  });

  /** Makes a subscription through the API, then points it at the local receiver (the API takes public https only). */
  async function subscribe(description: string) {
    const made = await call(app, 'POST', '/integrations/webhooks', {
      token: admin, body: { endpointUrl: 'https://hooks.example.com/impact', eventTypes: ['journal_posted'], description },
    });
    expect(made.status).toBe(201);
    await data.owner.query('UPDATE webhook_subscription SET endpoint_url = $2 WHERE id = $1', [made.body.id, r.url]);
    return made.body as { id: string; signingSecret: string };
  }
  const event = async (tenant: TestTenant) => (await data.owner.query(
    `INSERT INTO outbox_event (tenant_id, aggregate_type, aggregate_id, event_type, payload)
     VALUES ($1, 'journal_entry', $2::uuid, 'journal_posted', jsonb_build_object('journalId', $2::text, 'journalNumber', 'JE-77'))
     RETURNING id`, [tenant.tenantId, randomUUID()])).rows[0].id as string;

  it('takes only public https endpoints and known events, and shows the signing secret once', async () => {
    for (const [endpointUrl, code] of [['http://hooks.example.com/x', 'endpoint_not_https'], ['https://10.0.0.5/x', 'endpoint_private'], ['https://localhost/x', 'endpoint_private']]) {
      const res = await call(app, 'POST', '/integrations/webhooks', { token: admin, body: { endpointUrl, eventTypes: ['journal_posted'] } });
      expect(res.status).toBe(400);
      expect(res.body.code).toBe(code);
    }
    expect((await call(app, 'POST', '/integrations/webhooks', {
      token: admin, body: { endpointUrl: 'https://hooks.example.com/x', eventTypes: ['everything'] },
    })).status).toBe(400);

    const hook = await subscribe('Listed');
    expect(hook.signingSecret).toMatch(/^whsec_[A-Za-z0-9_-]{43}$/);
    const listed = await call(app, 'GET', '/integrations/webhooks', { token: admin });
    expect(listed.body.events).toEqual(['journal_posted', 'customer_invoice_posted', 'customer_invoice_paid', 'customer_receipt_recorded', 'supplier_invoice_posted', 'supplier_invoice_paid', 'supplier_payment_recorded']);
    expect(listed.body.webhooks.find((w: { id: string }) => w.id === hook.id)).toMatchObject({ description: 'Listed', isActive: true });
    expect(JSON.stringify(listed.body)).not.toContain(hook.signingSecret);
    // Another company sees none of it.
    expect((await call(app, 'GET', '/integrations/webhooks', { token: otherAdmin })).body.webhooks).toEqual([]);
    const theirs = await call(app, 'PATCH', `/integrations/webhooks/${hook.id}`, { token: otherAdmin, body: { isActive: false } });
    expect(theirs.status).toBe(404);
    expect(theirs.body.code).toBe('webhook_not_found');
    // The secret never reaches the audit trail.
    const audited = (await data.owner.query(
      `SELECT after_state ->> 'signing_secret' AS secret FROM audit_event WHERE subject_type = 'webhook_subscription' AND subject_id = $1`, [hook.id]
    )).rows;
    expect(audited.length).toBeGreaterThan(0);
    expect(new Set(audited.map((a) => a.secret))).toEqual(new Set(['[REDACTED]']));
    await call(app, 'DELETE', `/integrations/webhooks/${hook.id}`, { token: admin });
  });

  it('delivers each outbox event once to its own company\'s subscriptions, signed', async () => {
    const hook = await subscribe('Delivered');
    const mine = await event(T);
    const theirs = await event(other);
    expect(await dispatchOutbox(app.pg.system, { tenantId: other.tenantId })).toMatchObject({ deliveries: 0 });
    const dispatched = await dispatchOutbox(app.pg.system, { tenantId: T.tenantId });
    expect(dispatched.deliveries).toBe(1);
    expect(await dispatchOutbox(app.pg.system, { tenantId: T.tenantId })).toEqual({ events: 0, deliveries: 0 });
    expect((await data.owner.query('SELECT published_at IS NOT NULL AS done FROM outbox_event WHERE id = ANY($1::uuid[])', [[mine, theirs]])).rows)
      .toEqual([{ done: true }, { done: true }]);

    const before = r.got.length;
    const [outcome] = await deliverDueWebhooks(app.pg.system, local, { tenantId: T.tenantId });
    expect(outcome).toMatchObject({ status: 'DELIVERED', httpStatus: 200 });
    const sent = r.got.slice(before);
    expect(sent).toHaveLength(1);
    const body = JSON.parse(sent[0]!.body);
    expect(body).toMatchObject({ id: mine, type: 'journal_posted', tenantId: T.tenantId, data: { journalNumber: 'JE-77' } });
    const headers = sent[0]!.headers;
    expect(headers['x-impact-event']).toBe('journal_posted');
    expect(headers['x-impact-delivery']).toBe(outcome!.id);
    const [, t, v1] = /^t=(\d+),v1=([0-9a-f]{64})$/.exec(String(headers['x-impact-signature']))!;
    expect(v1).toBe(createHmac('sha256', hook.signingSecret).update(`${t}.${sent[0]!.body}`).digest('hex'));

    const deliveries = await call(app, 'GET', `/integrations/webhooks/${hook.id}/deliveries`, { token: admin });
    expect(deliveries.body.deliveries[0]).toMatchObject({ eventId: mine, status: 'DELIVERED', httpStatus: 200, attempts: 1 });
    await call(app, 'DELETE', `/integrations/webhooks/${hook.id}`, { token: admin });
  });

  it('does not let one unreachable endpoint hold up the others', async () => {
    const [slow, fine] = [await subscribe('Slow'), await subscribe('Fine')];
    await data.owner.query(`UPDATE webhook_subscription SET endpoint_url = 'http://127.0.0.1:9/slow' WHERE id = $1`, [slow.id]);
    for (let i = 0; i < 3; i++) await event(T);
    await dispatchOutbox(app.pg.system, { tenantId: T.tenantId });
    let atOnce = 0;
    let most = 0;
    const transport = Object.assign(async (request: { url: string }) => {
      most = Math.max(most, ++atOnce);
      await new Promise((done) => setTimeout(done, request.url.endsWith('/slow') ? 300 : 20));
      atOnce--;
      if (request.url.endsWith('/slow')) throw new Error('No answer');
      return { status: 200 };
    }, { allowPrivate: true });
    const outcomes = await deliverDueWebhooks(app.pg.system, transport, { tenantId: T.tenantId });
    expect(most).toBe(2);
    // The slow one is tried once; the other gets all of its events in the same round.
    expect(outcomes.map((o) => o.status).sort()).toEqual(['DELIVERED', 'DELIVERED', 'DELIVERED', 'PENDING']);
    for (const hook of [slow, fine]) await call(app, 'DELETE', `/integrations/webhooks/${hook.id}`, { token: admin });
  });

  it('retries a failure with back-off, gives up after the last attempt, and can be tried again', async () => {
    const hook = await subscribe('Failing');
    await event(T);
    await dispatchOutbox(app.pg.system, { tenantId: T.tenantId });
    r.state.status = 500;
    try {
      const [first] = await deliverDueWebhooks(app.pg.system, local, { tenantId: T.tenantId });
      expect(first).toMatchObject({ status: 'PENDING', httpStatus: 500, error: 'HTTP 500' });
      // Not due again for a minute.
      expect(await deliverDueWebhooks(app.pg.system, local, { tenantId: T.tenantId })).toEqual([]);
      await data.owner.query('UPDATE webhook_delivery SET next_attempt_at = now(), attempts = $2 - 1 WHERE id = $1', [first!.id, MAX_ATTEMPTS]);
      const [last] = await deliverDueWebhooks(app.pg.system, local, { tenantId: T.tenantId });
      expect(last).toMatchObject({ id: first!.id, status: 'FAILED' });

      r.state.status = 204;
      const retry = await call(app, 'POST', `/integrations/webhooks/${hook.id}/deliveries/${first!.id}/retry`, { token: admin, body: {} });
      expect(retry.status).toBe(200);
      const [again] = await deliverDueWebhooks(app.pg.system, local, { tenantId: T.tenantId });
      expect(again).toMatchObject({ id: first!.id, status: 'DELIVERED', httpStatus: 204 });
      const twice = await call(app, 'POST', `/integrations/webhooks/${hook.id}/deliveries/${first!.id}/retry`, { token: admin, body: {} });
      expect(twice.status).toBe(409);
      expect(twice.body.code).toBe('delivery_not_retryable');
    } finally {
      r.state.status = 200;
      await call(app, 'DELETE', `/integrations/webhooks/${hook.id}`, { token: admin });
    }
  });

  it('switches a subscription off after failing again and again, and cancels what it still had to send or retry', async () => {
    const hook = await subscribe('Broken');
    await data.owner.query('UPDATE webhook_subscription SET consecutive_failures = $2 WHERE id = $1', [hook.id, DISABLE_AFTER - 1]);
    await event(T);
    await event(T);
    await dispatchOutbox(app.pg.system, { tenantId: T.tenantId });
    r.state.status = 503;
    try {
      const outcomes = await deliverDueWebhooks(app.pg.system, local, { tenantId: T.tenantId, limit: 1 });
      expect(outcomes).toHaveLength(1);
    } finally {
      r.state.status = 200;
    }
    const listed = (await call(app, 'GET', '/integrations/webhooks', { token: admin })).body.webhooks.find((w: { id: string }) => w.id === hook.id);
    expect(listed.isActive).toBe(false);
    expect(listed.disabledReason).toContain(`after ${DISABLE_AFTER} failed attempts in a row`);
    expect(await deliverDueWebhooks(app.pg.system, local, { tenantId: T.tenantId })).toEqual([]);
    const statuses = (await data.owner.query('SELECT status FROM webhook_delivery WHERE subscription_id = $1 ORDER BY status', [hook.id])).rows;
    expect(statuses.map((s) => s.status)).toEqual(['CANCELLED', 'CANCELLED']);

    // Switching it on again starts the count afresh.
    const on = await call(app, 'PATCH', `/integrations/webhooks/${hook.id}`, { token: admin, body: { isActive: true } });
    expect(on.body).toMatchObject({ isActive: true, disabledReason: null, consecutiveFailures: 0 });
    await call(app, 'DELETE', `/integrations/webhooks/${hook.id}`, { token: admin });
  });

  it('sends a test event at once, and a new secret replaces the old one', async () => {
    const hook = await subscribe('Tested');
    // Other webhooks of this file may be delivered to the same receiver meanwhile: pick out this one's tests.
    const testsReceived = () => r.got.filter((g) => {
      const body = JSON.parse(g.body);
      return body.type === 'webhook_test' && body.data?.subscriptionId === hook.id;
    });
    const outcome = await sendTestEvent(app.pg.system, local, T.tenantId, hook.id, randomUUID());
    expect(outcome).toMatchObject({ status: 'DELIVERED', httpStatus: 200 });
    expect(testsReceived()).toHaveLength(1);
    // A failing test is tried once and says so, without counting against the webhook.
    r.state.status = 500;
    try {
      expect(await sendTestEvent(app.pg.system, local, T.tenantId, hook.id, randomUUID())).toMatchObject({ status: 'FAILED', httpStatus: 500 });
    } finally {
      r.state.status = 200;
    }
    const tests = (await call(app, 'GET', `/integrations/webhooks/${hook.id}/deliveries`, { token: admin })).body.deliveries;
    expect(tests[0]).toMatchObject({ test: true, status: 'FAILED', attempts: 1 });
    expect((await call(app, 'GET', '/integrations/webhooks', { token: admin })).body.webhooks.find((w: { id: string }) => w.id === hook.id).consecutiveFailures).toBe(0);

    const rotated = await call(app, 'POST', `/integrations/webhooks/${hook.id}/secret`, { token: admin, body: {} });
    expect(rotated.body.signingSecret).not.toBe(hook.signingSecret);
    await sendTestEvent(app.pg.system, local, T.tenantId, hook.id, randomUUID());
    const last = testsReceived().at(-1)!;
    const [, t, v1] = /^t=(\d+),v1=([0-9a-f]{64})$/.exec(String(last.headers['x-impact-signature']))!;
    expect(v1).toBe(createHmac('sha256', rotated.body.signingSecret).update(`${t}.${last.body}`).digest('hex'));
    await call(app, 'DELETE', `/integrations/webhooks/${hook.id}`, { token: admin });
  });

  it('sends its own test when the background sender runs in between', async () => {
    const hook = await subscribe('Raced');
    // Right after the test is queued, the sender takes everything that is due.
    const raced = {
      query: async (text: string, values?: unknown[]) => {
        const result = await app.pg.system.query(text, values);
        if (/INSERT INTO webhook_delivery/.test(text)) await deliverDueWebhooks(app.pg.system, local, { tenantId: T.tenantId });
        return result;
      },
    } as unknown as typeof app.pg.system;
    expect(await sendTestEvent(raced, local, T.tenantId, hook.id, randomUUID())).toMatchObject({ status: 'DELIVERED', httpStatus: 200 });
    expect(r.got.filter((g) => JSON.parse(g.body).data?.subscriptionId === hook.id)).toHaveLength(1);
    await call(app, 'DELETE', `/integrations/webhooks/${hook.id}`, { token: admin });
  });

  it('answers a test sent through the API with what happened, for its own company only', async () => {
    const hook = await subscribe('Route test');
    const send = (id: string, token = admin) => call(app, 'POST', `/integrations/webhooks/${id}/test`, { token, body: {} });
    // The API's own transport refuses the local receiver (plain http on a private address). It says why, and records the attempt.
    const sent = await send(hook.id);
    expect(sent.status).toBe(200);
    expect(sent.body).toMatchObject({ delivered: false });
    expect(String(sent.body.error)).toMatch(/https/);
    const deliveries = (await call(app, 'GET', `/integrations/webhooks/${hook.id}/deliveries`, { token: admin })).body.deliveries;
    expect(deliveries[0]).toMatchObject({ test: true, status: 'FAILED', attempts: 1 });

    expect((await send(hook.id, otherAdmin)).status).toBe(404);
    expect((await send(randomUUID())).body.code).toBe('webhook_not_found');
    await data.owner.query('UPDATE webhook_subscription SET is_active = false, signing_secret = NULL WHERE id = $1', [hook.id]);
    const unsigned = await send(hook.id);
    expect(unsigned.status).toBe(409);
    expect(unsigned.body.code).toBe('webhook_no_secret');
    await call(app, 'DELETE', `/integrations/webhooks/${hook.id}`, { token: admin });
  });

  it('is for those who manage integrations only', async () => {
    const clerk = (await login(app, (await data.user('hooks-clerk', { tenant: T, role: 'ar_clerk' })).email)).accessToken;
    expect((await call(app, 'GET', '/integrations/webhooks', { token: clerk })).status).toBe(403);
    expect((await call(app, 'POST', '/integrations/webhooks', {
      token: clerk, body: { endpointUrl: 'https://hooks.example.com/x', eventTypes: ['journal_posted'] },
    })).status).toBe(403);
  });
});
