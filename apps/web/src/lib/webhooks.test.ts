import { describe, expect, it, vi } from 'vitest';
import {
  createWebhook, listDeliveries, listWebhooks, removeWebhook, replaceSecret, retryDelivery, retryable, sendTest, updateWebhook, webhookFormProblem,
} from './webhooks';

type Init = { method?: string; body?: unknown };
const reply = (status: number, body?: unknown) =>
  new Response(body === undefined ? null : JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
const calls = (fetcher: ReturnType<typeof vi.fn>) => fetcher.mock.calls.map(([url, init]) => [url, (init as Init).method, (init as Init).body]);

describe('webhooks', () => {
  it('talks to the integrations API', async () => {
    const fetcher = vi.fn().mockImplementation(async (_url: string, init: Init) =>
      (init.method === 'DELETE' ? reply(204) : reply(200, { webhooks: [], events: ['journal_posted'], deliveries: [], signingSecret: 'whsec_x' })));
    expect((await listWebhooks('t', fetcher)).events).toEqual(['journal_posted']);
    expect((await createWebhook('t', { endpointUrl: 'https://h.example.com/x', eventTypes: ['journal_posted'] }, fetcher)).signingSecret).toBe('whsec_x');
    await updateWebhook('t', 'w1', { isActive: false }, fetcher);
    await replaceSecret('t', 'w1', fetcher);
    await sendTest('t', 'w1', fetcher);
    expect(await listDeliveries('t', 'w1', fetcher)).toEqual([]);
    await retryDelivery('t', 'w1', 'd1', fetcher);
    await removeWebhook('t', 'w1', fetcher);
    expect(calls(fetcher)).toEqual([
      ['/api/v1/integrations/webhooks', 'GET', undefined],
      ['/api/v1/integrations/webhooks', 'POST', '{"endpointUrl":"https://h.example.com/x","eventTypes":["journal_posted"]}'],
      ['/api/v1/integrations/webhooks/w1', 'PATCH', '{"isActive":false}'],
      ['/api/v1/integrations/webhooks/w1/secret', 'POST', '{}'],
      ['/api/v1/integrations/webhooks/w1/test', 'POST', '{}'],
      ['/api/v1/integrations/webhooks/w1/deliveries', 'GET', undefined],
      ['/api/v1/integrations/webhooks/w1/deliveries/d1/retry', 'POST', '{}'],
      ['/api/v1/integrations/webhooks/w1', 'DELETE', undefined],
    ]);
  });

  it('passes on what the API refused', async () => {
    const fetcher = vi.fn().mockImplementation(async () => reply(400, { error: 'Webhooks are sent only to public addresses' }));
    await expect(createWebhook('t', { endpointUrl: 'https://10.0.0.1/x', eventTypes: ['journal_posted'] }, fetcher))
      .rejects.toThrow('Webhooks are sent only to public addresses');
  });

  it('checks the form before sending it', () => {
    expect(webhookFormProblem('hooks.example.com', ['journal_posted'])).toBe('hook.err.url');
    expect(webhookFormProblem('http://hooks.example.com/x', ['journal_posted'])).toBe('hook.err.https');
    expect(webhookFormProblem('https://hooks.example.com/x', [])).toBe('hook.err.events');
    expect(webhookFormProblem(' https://hooks.example.com/x ', ['journal_posted'])).toBeNull();
  });

  it('offers to try again only a real delivery that failed or was cancelled', () => {
    expect(retryable({ status: 'FAILED', test: false })).toBe(true);
    expect(retryable({ status: 'CANCELLED', test: false })).toBe(true);
    expect(retryable({ status: 'FAILED', test: true })).toBe(false);
    expect(retryable({ status: 'PENDING', test: false })).toBe(false);
  });
});
