import { describe, expect, it, vi } from 'vitest';
import { translate } from './i18n';
import { emailReminder, emailState, emailStatusKey, getDueReminders, letterKey, levelKey, parseMinDays, readReminderId, recordReminder, reminderPrintHref } from './payment-reminders';

describe('payment reminders', () => {
  it('names each level and its letter, in both languages', () => {
    expect([1, 2, 3, 4].map((n) => translate('en', levelKey(n)))).toEqual(['Payment reminder', 'Second payment reminder', 'Final notice', 'Final notice']);
    expect(translate('ar', levelKey(3))).toBe('إنذار نهائي');
    expect(translate('en', letterKey(2))).toMatch(/already reminded you/);
    expect(translate('en', letterKey(1))).not.toBe(translate('en', letterKey(3)));
  });

  it('reads the days filter and the reminder in the address', () => {
    expect(parseMinDays('15')).toBe(15);
    expect(parseMinDays(' 0 ')).toBe(0);
    expect(parseMinDays('-1')).toBeNull();
    expect(parseMinDays('4000')).toBeNull();
    expect(parseMinDays('1.5')).toBeNull();
    const id = '0f0fd2d4-68c3-4d23-a25f-874defb6ea26';
    expect(readReminderId(reminderPrintHref(id).split('?')[1]!)).toBe(id);
    expect(readReminderId('?id=nope')).toBeNull();
  });

  it('asks for the customers overdue and records one reminder', async () => {
    const fetcher = vi.fn(async () => new Response(JSON.stringify({ asOf: '2026-12-20', minDays: 10, customers: [] }), { status: 200 }));
    await getDueReminders('tok', 'e1', '2026-12-20', 10, fetcher as unknown as typeof fetch);
    expect((fetcher.mock.calls[0] as unknown as [string])[0]).toBe('/api/v1/entities/e1/payment-reminders/due?asOf=2026-12-20&minDays=10');

    const post = vi.fn(async () => new Response('{}', { status: 201 }));
    await recordReminder('tok', 'e1', 'c1', '2026-12-20', 10, post as unknown as typeof fetch);
    const [url, init] = post.mock.calls[0] as unknown as [string, { method: string; body: string }];
    expect(url).toBe('/api/v1/entities/e1/payment-reminders');
    expect([init.method, JSON.parse(init.body)]).toEqual(['POST', { customerId: 'c1', asOf: '2026-12-20', minDays: 10 }]);
  });
});

describe('emailing a reminder', () => {
  const reminder = (email: string | null, sent: { status: string } | null = null) => ({
    id: 'r1', date: '2026-12-20', level: 1, invoices: [], totals: [], createdBy: { id: 'u', name: 'U' }, createdAt: '2026-12-20T10:00:00Z',
    customer: { id: 'c', code: 'C', name: 'C', nameAr: null, email, phone: null, taxId: null },
    email: sent ? { to: 'c@x.test', at: '2026-12-20T10:00:00Z', by: { id: 'u', name: 'U' }, language: 'en' as const, status: sent.status } : null,
  });

  it('says whether it can go now', () => {
    expect(emailState(reminder('c@x.test'))).toBe('ready');
    expect(emailState(reminder(' '))).toBe('noAddress');
    expect(emailState(reminder('c@x.test', { status: 'PENDING' }))).toBe('emailed');
    expect(emailState(reminder('c@x.test', { status: 'SENT' }))).toBe('emailed');
    expect(emailState(reminder('c@x.test', { status: 'FAILED' }))).toBe('ready');
    expect(emailState(reminder(null, { status: 'CANCELLED' }))).toBe('noAddress');
    expect(['SENT', 'PENDING', 'FAILED', 'CANCELLED', null].map((x) => translate('en', emailStatusKey(x))))
      .toEqual(['sent', 'waiting to go', 'could not be sent, you may send it again', 'cancelled, you may send it again', 'cancelled, you may send it again']);
  });

  it('asks the API to send it in the language chosen', async () => {
    const fetcher = vi.fn(async () => new Response(JSON.stringify(reminder('c@x.test', { status: 'PENDING' })), { status: 200 }));
    await emailReminder('tok', 'e1', 'r1', 'ar', fetcher as unknown as typeof fetch);
    expect(fetcher).toHaveBeenCalledWith('/api/v1/entities/e1/payment-reminders/r1/email', expect.objectContaining({ method: 'POST', body: JSON.stringify({ language: 'ar' }) }));
  });
});
