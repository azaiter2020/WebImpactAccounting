import { describe, expect, it } from 'vitest';
import { askForResetLink, chooseNewPassword, tokenFromHash, welcomeFromHash } from './password-reset';

const answer = (status: number, body: unknown = {}) =>
  (async () => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })) as unknown as typeof fetch;

describe('password reset', () => {
  it('reads the token from the link fragment only when it looks like one', () => {
    const token = 'A'.repeat(43);
    expect(tokenFromHash(`#token=${token}`)).toBe(token);
    expect(tokenFromHash('#token=short')).toBeNull();
    expect(tokenFromHash('#token=bad%20token%20with%20spaces%20xx')).toBeNull();
    expect(tokenFromHash('')).toBeNull();
  });

  it('knows an invitation link', () => {
    expect(welcomeFromHash('#token=abc&welcome=1')).toBe(true);
    expect(welcomeFromHash('#token=abc')).toBe(false);
  });

  it('asks for a link and sends the trimmed address', async () => {
    let sent: unknown = null;
    const fetcher = (async (_url: string, init: { body: string }) => {
      sent = JSON.parse(init.body);
      return new Response(JSON.stringify({ message: 'x' }), { status: 202 });
    }) as unknown as typeof fetch;
    expect(await askForResetLink('  a@b.test ', fetcher)).toBe('sent');
    expect(sent).toEqual({ email: 'a@b.test' });
    expect(await askForResetLink('a@b.test', answer(429))).toBe('too-many');
    expect(await askForResetLink('a@b.test', answer(500))).toBe('failed');
    expect(await askForResetLink('a@b.test', (async () => { throw new Error('offline'); }) as unknown as typeof fetch)).toBe('failed');
  });

  it('tells a refused link from other failures', async () => {
    expect(await chooseNewPassword('t', 'p', answer(200, { message: 'ok' }))).toBe('done');
    expect(await chooseNewPassword('t', 'p', answer(400, { error: 'This link is not valid any more.' }))).toBe('invalid');
    expect(await chooseNewPassword('t', 'p', answer(400, { error: 'Validation', issues: [{ message: 'short' }] }))).toBe('failed');
    expect(await chooseNewPassword('t', 'p', answer(429))).toBe('too-many');
    // An easy-to-guess password is its own outcome: the link still works.
    expect(await chooseNewPassword('t', 'p', answer(400, { error: 'Choose...', code: 'password_common_word' }))).toBe('password_common_word');
  });
});
