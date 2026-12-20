import { describe, expect, it, vi } from 'vitest';
import { translate } from './i18n';
import { getDueReminders, letterKey, levelKey, parseMinDays, readReminderId, recordReminder, reminderPrintHref } from './payment-reminders';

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
