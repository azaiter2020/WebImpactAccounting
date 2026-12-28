import { describe, expect, it, vi } from 'vitest';
import { MESSAGES } from './i18n';
import { EMAIL_STATUSES, KIND_LABEL, STATUS_LABEL, emailsUrl, listEmails, replaceEmail, retryEmail, type EmailMessage } from './email-outbox';

const reply = (status: number, body?: unknown) =>
  new Response(body === undefined ? null : JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

const email = (id: string, status: EmailMessage['status'] = 'FAILED'): EmailMessage => ({
  id, kind: 'customer_invoice', to: 'buyer@example.test', subject: 'Invoice', status, attempts: 5, lastError: 'SMTP 550',
  createdAt: '2026-12-20T10:00:00.000Z', sentAt: null, nextAttemptAt: null, user: { id: 'u1', name: 'Sam' }, retriable: status === 'FAILED',
});

describe('email outbox', () => {
  it('asks only for the filters given', () => {
    expect(emailsUrl()).toBe('/api/v1/email-messages');
    expect(emailsUrl({ status: '', kind: '', q: '  ' })).toBe('/api/v1/email-messages');
    expect(emailsUrl({ status: 'FAILED', kind: 'customer_invoice', q: ' a@b.c ', before: 'e1', limit: 100 }))
      .toBe('/api/v1/email-messages?status=FAILED&kind=customer_invoice&q=a%40b.c&before=e1&limit=100');
  });

  it('lists and sends again through the API, and says why it could not', async () => {
    const fetcher = vi.fn()
      .mockResolvedValueOnce(reply(200, { emails: [email('e1')], counts: { PENDING: 0, SENT: 0, FAILED: 1, CANCELLED: 0 }, kinds: ['customer_invoice'], more: false }))
      .mockResolvedValueOnce(reply(200, email('e1', 'PENDING')))
      .mockResolvedValueOnce(reply(409, { error: 'Conflict', code: 'email_retry_not_failed', message: 'Only a failed email can be sent again' }));
    expect((await listEmails('t', { status: 'FAILED' }, fetcher)).counts.FAILED).toBe(1);
    expect((await retryEmail('t', 'e1', fetcher)).status).toBe('PENDING');
    await expect(retryEmail('t', 'e1', fetcher)).rejects.toMatchObject({ code: 'email_retry_not_failed' });
    expect(fetcher.mock.calls.map(([url, init]) => [url, (init as { method?: string }).method ?? 'GET'])).toEqual([
      ['/api/v1/email-messages?status=FAILED', 'GET'],
      ['/api/v1/email-messages/e1/retry', 'POST'],
      ['/api/v1/email-messages/e1/retry', 'POST'],
    ]);
  });

  it('replaces the email sent again in place', () => {
    const list = [email('e1'), email('e2'), email('e3')];
    const changed = replaceEmail(list, email('e2', 'PENDING'));
    expect(changed.map((e) => [e.id, e.status])).toEqual([['e1', 'FAILED'], ['e2', 'PENDING'], ['e3', 'FAILED']]);
  });

  it('names every status and kind in both languages', () => {
    for (const key of [...EMAIL_STATUSES.map((s) => STATUS_LABEL[s]), ...Object.values(KIND_LABEL)]) {
      expect(MESSAGES.en[key]).toBeTruthy();
      expect(MESSAGES.ar[key]).toBeTruthy();
      expect(MESSAGES.ar[key]).not.toBe(MESSAGES.en[key]);
    }
  });
});
