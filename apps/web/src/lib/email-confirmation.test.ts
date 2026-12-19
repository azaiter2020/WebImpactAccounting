import { describe, expect, it, vi } from 'vitest';
import { askForConfirmation, confirmEmail, emailStatus } from './email-confirmation';

const reply = (status: number, body: unknown) => new Response(JSON.stringify(body), { status });
const fetcher = (status: number, body: unknown) => vi.fn(async () => reply(status, body)) as unknown as typeof fetch;

describe('email confirmation', () => {
  it('says how the link went', async () => {
    const ok = fetcher(200, { confirmed: true });
    expect(await confirmEmail('t'.repeat(43), ok)).toBe('confirmed');
    const [url, init] = (ok as unknown as ReturnType<typeof vi.fn>).mock.calls[0] as [string, { method: string; body: string }];
    expect(url).toBe('/api/v1/email/confirm');
    expect(JSON.parse(init.body)).toEqual({ token: 't'.repeat(43) });
    expect(await confirmEmail('x', fetcher(400, { error: 'gone', code: 'confirm_link_invalid' }))).toBe('invalid');
    expect(await confirmEmail('x', fetcher(429, {}))).toBe('too-many');
    expect(await confirmEmail('x', fetcher(502, {}))).toBe('failed');
    expect(await confirmEmail('x', vi.fn(async () => { throw new Error('offline'); }) as unknown as typeof fetch)).toBe('failed');
  });

  it('reads whether the address is confirmed, and asks for a link', async () => {
    expect(await emailStatus('tok', fetcher(200, { email: 'a@b.test', emailVerified: false }))).toEqual({ email: 'a@b.test', emailVerified: false });
    expect(await askForConfirmation('tok', fetcher(202, { sent: true, hours: 24 }))).toBe(24);
    await expect(askForConfirmation('tok', fetcher(409, { error: 'Your email address is already confirmed', code: 'email_already_confirmed' })))
      .rejects.toMatchObject({ code: 'email_already_confirmed' });
  });
});
