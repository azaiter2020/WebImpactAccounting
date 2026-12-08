import { describe, expect, it, vi } from 'vitest';
import { ENDED_MESSAGES, endedMessage, endedReason, sessionEndedBy, sessionEndedUrl, watchSessionEnded } from './session-ended';

const reply = (status: number, body?: unknown) =>
  new Response(body === undefined ? null : JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
const ended = (error: string) => reply(401, { error, sessionEnded: true });

describe('session ended', () => {
  it('maps the API messages to reasons', () => {
    expect(endedReason('You no longer have access to this company')).toBe('access');
    expect(endedReason('Your account is not active')).toBe('inactive');
    expect(endedReason('Your password was reset: sign in again')).toBe('password-reset');
    expect(endedReason('Something else')).toBe('ended');
    expect(endedReason(undefined)).toBe('ended');
  });

  it('recognises only 401 answers marked sessionEnded, leaving the body readable', async () => {
    const response = ended('Your account is not active');
    expect(await sessionEndedBy(response)).toBe('inactive');
    expect((await response.json()).error).toBe('Your account is not active');
    expect(await sessionEndedBy(reply(401, { error: 'Invalid or expired token' }))).toBeNull();
    expect(await sessionEndedBy(reply(403, { error: 'x', sessionEnded: true }))).toBeNull();
    expect(await sessionEndedBy(new Response('not json', { status: 401 }))).toBeNull();
  });

  it('watches API calls through fetch and reports once', async () => {
    const responses = [reply(200, { ok: true }), ended('You no longer have access to this company'), ended('Your account is not active')];
    const original = vi.fn(async () => responses.shift()!);
    const target = { fetch: original as unknown as typeof fetch };
    const onEnded = vi.fn();
    const stop = watchSessionEnded(target, onEnded);

    expect((await target.fetch('/api/v1/periods')).status).toBe(200);
    const res = await target.fetch(new URL('http://localhost/api/v1/users'));
    expect(res.status).toBe(401);
    expect((await res.json()).sessionEnded).toBe(true);
    await target.fetch('/api/v1/me');
    expect(onEnded.mock.calls).toEqual([['access']]);

    stop();
    expect(target.fetch).toBe(original);
  });

  it('ignores other addresses', async () => {
    const target = { fetch: (async () => ended('Your account is not active')) as unknown as typeof fetch };
    const onEnded = vi.fn();
    watchSessionEnded(target, onEnded);
    await target.fetch('https://elsewhere.test/thing');
    expect(onEnded).not.toHaveBeenCalled();
  });

  it('sends the user to sign in and back to where they were', () => {
    expect(sessionEndedUrl('access', '/users?x=1')).toBe('/sign-in?ended=access&next=%2Fusers%3Fx%3D1');
    expect(sessionEndedUrl('inactive', '/sign-in')).toBe('/sign-in?ended=inactive');
    expect(sessionEndedUrl('ended', '//evil.test')).toBe('/sign-in?ended=ended');
  });

  it('shows fixed messages only', () => {
    expect(endedMessage('?ended=password-reset&next=%2Fusers')).toBe(ENDED_MESSAGES['password-reset']);
    expect(endedMessage('?ended=Click%20here')).toBeNull();
    expect(endedMessage('?ended=constructor')).toBeNull();
    expect(endedMessage('')).toBeNull();
  });
});
