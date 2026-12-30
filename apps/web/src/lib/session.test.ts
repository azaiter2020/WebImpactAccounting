import { describe, expect, it, vi } from 'vitest';
import {
  RACE_RETRY_MS, SignInError, afterOperatorSignIn, afterSignIn, isPlatformOperator, changePassword, changePasswordAndSignIn, listCompanies, listEntities, switchCompany, withCompanyName, newPasswordProblem, loadSession, refreshDelay, refreshSession, saveSession, sessionFromEnv, signIn, signOutOnServer,
  OtherSessionError, refreshFailure, refreshRetryDelay, tokenExpiry, userInitials, userName, type Session,
} from './session';

const reply = (status: number, body?: unknown) =>
  new Response(body === undefined ? null : JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
const jwt = (payload: object) => `h.${globalThis.btoa(JSON.stringify(payload)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')}.s`;
const user = { id: 'u', email: 'a@x.test', firstName: 'Ada', lastName: 'L', tenantId: 't', roles: ['tenant_admin'] };
const session: Session = { accessToken: 'at', refreshable: true, user, entityId: 'e1', entityName: 'Main' };

function memoryStore() {
  const items = new Map<string, string>();
  return {
    getItem: (k: string) => items.get(k) ?? null,
    setItem: (k: string, v: string) => { items.set(k, v); },
    removeItem: (k: string) => { items.delete(k); },
  };
}

describe('signing in', () => {
  it('posts the credentials and starts a session without an entity, the refresh token left to the cookie', async () => {
    // Even if a refresh token came in the body, the session would not keep it.
    const fetcher = vi.fn().mockImplementation(async () => reply(200, { accessToken: 'at', refreshToken: 'rt', user }));
    const started = await signIn({ email: 'a@x.test', password: 'pw' }, fetcher);
    expect(started).toEqual({ ...session, entityId: null, entityName: null });
    expect(JSON.stringify(started)).not.toContain('rt');
    expect(fetcher.mock.calls[0]![0]).toBe('/api/v1/login');
    expect(fetcher.mock.calls[0]![1]).toMatchObject({
      method: 'POST', credentials: 'same-origin', headers: { 'X-Token-Transport': 'cookie' }, body: '{"email":"a@x.test","password":"pw"}',
    });
  });

  it('says when an authenticator code is needed, and passes other refusals on', async () => {
    const mfa = vi.fn().mockImplementation(async () => reply(401, { error: 'MFA required', mfaRequired: true }));
    const error = await signIn({ email: 'a@x.test', password: 'pw' }, mfa).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(SignInError);
    expect(error).toMatchObject({ message: 'MFA required', mfaRequired: true });
    const wrong = vi.fn().mockImplementation(async () => reply(401, { error: 'Invalid credentials' }));
    await expect(signIn({ email: 'a@x.test', password: 'x' }, wrong)).rejects.toMatchObject({ message: 'Invalid credentials', mfaRequired: false });
  });

  it('refreshes the access token from the cookie, keeping the entity', async () => {
    const fetcher = vi.fn().mockImplementation(async () => reply(200, { accessToken: 'at2' }));
    expect(await refreshSession(session, fetcher)).toEqual({ ...session, accessToken: 'at2' });
    expect(fetcher.mock.calls[0]![0]).toBe('/api/v1/refresh');
    expect(fetcher.mock.calls[0]![1]).toMatchObject({
      method: 'POST', credentials: 'same-origin', headers: { 'X-Token-Transport': 'cookie', 'Content-Type': 'application/json' }, body: '{}',
    });
    await expect(refreshSession({ ...session, refreshable: false }, fetcher)).rejects.toThrow('cannot be refreshed');
    await expect(refreshSession(session, vi.fn().mockImplementation(async () => reply(401, { error: 'Invalid refresh token' }))))
      .rejects.toThrow('Invalid refresh token');
  });

  it('tries once more when another tab refreshed with the same cookie a moment before', async () => {
    const fetcher = vi.fn()
      .mockImplementationOnce(async () => reply(409, { error: 'Your session was just refreshed: try again', retry: true }))
      .mockImplementationOnce(async () => reply(200, { accessToken: 'at3' }));
    const pause = vi.fn().mockResolvedValue(undefined);
    expect(await refreshSession(session, fetcher, pause)).toEqual({ ...session, accessToken: 'at3' });
    expect(pause).toHaveBeenCalledWith(RACE_RETRY_MS);
    expect(fetcher).toHaveBeenCalledTimes(2);

    // Only once: after a second race the caller tries again later.
    const twice = vi.fn().mockImplementation(async () => reply(409, { error: 'Your session was just refreshed: try again', retry: true }));
    await expect(refreshSession(session, twice, pause)).rejects.toThrow('try again');
    expect(twice).toHaveBeenCalledTimes(2);
  });

  it('does not become another user or company when another tab signed in differently', async () => {
    const mine = { ...session, accessToken: jwt({ sub: 'u', tenant_id: 't' }) };
    const answering = (claims: object) => vi.fn().mockImplementation(async () => reply(200, { accessToken: jwt(claims) }));
    await expect(refreshSession(mine, answering({ sub: 'someone', tenant_id: 't' }))).rejects.toBeInstanceOf(OtherSessionError);
    await expect(refreshSession(mine, answering({ sub: 'u', tenant_id: 'other' }))).rejects.toBeInstanceOf(OtherSessionError);
    expect((await refreshSession(mine, answering({ sub: 'u', tenant_id: 't', exp: 5 }))).accessToken).toBe(jwt({ sub: 'u', tenant_id: 't', exp: 5 }));
  });

  it('ends the session only when the API says it is over, and tries again after anything else', async () => {
    const failing = async (fetcher: ReturnType<typeof vi.fn>) =>
      refreshFailure(await refreshSession(session, fetcher as never, async () => undefined).catch((e: unknown) => e));
    expect(await failing(vi.fn().mockImplementation(async () => reply(401, { error: 'Invalid refresh token' })))).toBe('ended');
    for (const status of [409, 429, 500, 502, 503]) {
      expect(await failing(vi.fn().mockImplementation(async () => reply(status, { error: 'x' }))), String(status)).toBe('retry');
    }
    expect(await failing(vi.fn().mockRejectedValue(new TypeError('Failed to fetch')))).toBe('retry');
    expect(refreshFailure(new OtherSessionError())).toBe('other');
    expect([1, 2, 3, 4, 5, 9].map(refreshRetryDelay)).toEqual([5_000, 10_000, 20_000, 40_000, 60_000, 60_000]);
  });

  it('signs out on the server, unless the token came from the environment', async () => {
    const fetcher = vi.fn().mockImplementation(async () => reply(200, { message: 'ok' }));
    await signOutOnServer(session, fetcher);
    await signOutOnServer({ ...session, refreshable: false }, fetcher);
    expect(fetcher.mock.calls).toHaveLength(1);
    expect(fetcher.mock.calls[0]![1]).toMatchObject({ method: 'POST', headers: { Authorization: 'Bearer at' } });
  });

  it('lists the active entities by name, across pages', async () => {
    const entity = (id: string, name: string) => ({ id, name, legalName: `${name} SAL`, baseCurrency: 'USD', status: 'ACTIVE' });
    const fetcher = vi.fn()
      .mockImplementationOnce(async () => reply(200, { entities: [entity('2', 'Zahle')], nextCursor: '2' }))
      .mockImplementationOnce(async () => reply(200, { entities: [entity('1', 'Beirut')], nextCursor: null }));
    expect((await listEntities('at', fetcher)).map((e) => e.name)).toEqual(['Beirut', 'Zahle']);
    expect(fetcher.mock.calls.map((c) => c[0])).toEqual(['/api/v1/entities?status=ACTIVE&limit=100', '/api/v1/entities?status=ACTIVE&limit=100&cursor=2']);
  });
});

describe('keeping the session', () => {
  it('reads when a token expires and refreshes a minute early', () => {
    expect(tokenExpiry(jwt({ exp: 1_800_000_000 }))).toBe(1_800_000_000_000);
    expect(tokenExpiry(jwt({ sub: 'u' }))).toBeNull();
    expect(tokenExpiry('not-a-jwt')).toBeNull();
    expect(refreshDelay(1_000_000 + 15 * 60_000, 1_000_000)).toBe(14 * 60_000);
    expect(refreshDelay(1_000_000 + 90_000, 1_000_000)).toBe(45_000);
    expect(refreshDelay(1_000_000 - 5_000, 1_000_000)).toBe(0);
  });

  it('stores the session for the tab, and forgets it', () => {
    const store = memoryStore();
    expect(loadSession(store)).toBeNull();
    saveSession(store, session);
    expect(loadSession(store)).toEqual(session);
    saveSession(store, null);
    expect(loadSession(store)).toBeNull();
    store.setItem('impact-erp.session', '{broken');
    expect(loadSession(store)).toBeNull();
  });

  it('drops a refresh token saved by an earlier version, and the session can no longer be refreshed', () => {
    const store = memoryStore();
    store.setItem('impact-erp.session', JSON.stringify({ accessToken: 'at', refreshToken: 'old-rt', user, entityId: 'e1', entityName: 'Main' }));
    expect(loadSession(store)).toEqual({ ...session, refreshable: false });
    expect(store.getItem('impact-erp.session')).not.toContain('old-rt');
  });

  it('falls back to the environment token', () => {
    expect(sessionFromEnv(undefined, 'e1')).toBeNull();
    expect(sessionFromEnv('at', 'e1')).toEqual({ accessToken: 'at', refreshable: false, user: null, entityId: 'e1', entityName: null });
    expect(sessionFromEnv('at', '')).toMatchObject({ entityId: null });
  });

  it('returns only to pages of this app after signing in', () => {
    expect(afterSignIn('/fiscal-years')).toBe('/fiscal-years');
    expect(afterSignIn(null)).toBe('/overview');
    // A platform operator has no companies to choose: the page asked for, else Tenants.
    expect(afterOperatorSignIn(null)).toBe('/platform/tenants');
    expect(afterOperatorSignIn('/platform/currencies')).toBe('/platform/currencies');
    expect(afterOperatorSignIn('//evil.example')).toBe('/platform/tenants');
    expect(isPlatformOperator({ roles: ['platform_operator'] })).toBe(true);
    expect(isPlatformOperator({ roles: ['tenant_admin'] })).toBe(false);
    expect(isPlatformOperator(null)).toBe(false);
    expect(afterSignIn('https://evil.test')).toBe('/overview');
    expect(afterSignIn('//evil.test')).toBe('/overview');
    for (const other of ['/\\evil.test', '/\t/evil.test', '/\n\\evil.test', '/.//evil.test', '/x/..//evil.test', '\\\\evil.test', '//']) {
      expect(afterSignIn(other), JSON.stringify(other)).toBe('/overview');
    }
    expect(afterSignIn('/journals?id=1&next=//x#lines')).toBe('/journals?id=1&next=//x#lines');
    expect(afterSignIn('/sign-in')).toBe('/overview');
    expect(userName(user)).toBe('Ada L');
    expect(userName({ ...user, firstName: '', lastName: '' })).toBe('a@x.test');
    expect(userInitials(user)).toBe('AL');
    expect(userInitials({ ...user, firstName: 'ada', lastName: '' })).toBe('A');
    expect(userInitials({ ...user, firstName: '', lastName: '' })).toBe('A');
  });
});

describe('changing the password', () => {
  it('sends the current and new password with the session token', async () => {
    const fetcher = vi.fn().mockImplementation(async () => reply(200, { message: 'Password changed successfully' }));
    await changePassword('at', 'Temporary-pass-77', 'My-own-password-42', fetcher);
    expect(fetcher.mock.calls[0]![0]).toBe('/api/v1/me/password');
    expect(fetcher.mock.calls[0]![1]).toMatchObject({
      method: 'POST', headers: { Authorization: 'Bearer at', 'Content-Type': 'application/json' },
      body: '{"currentPassword":"Temporary-pass-77","newPassword":"My-own-password-42"}',
    });
    const wrong = vi.fn().mockImplementation(async () => reply(400, { error: 'Current password is incorrect' }));
    await expect(changePassword('at', 'x', 'My-own-password-42', wrong)).rejects.toThrow('Current password is incorrect');
  });

  it('checks the new password before sending it', () => {
    expect(newPasswordProblem('Temporary-pass-77', 'My-own-password-42', 'My-own-password-42')).toBeNull();
    expect(newPasswordProblem(null, 'My-own-password-42', 'My-own-password-42')).toBeNull();
    expect(newPasswordProblem('', 'My-own-password-42', 'My-own-password-42')?.text).toBe('Enter your current password.');
    expect(newPasswordProblem(null, 'short', 'short')?.text).toMatch(/at least 12/);
    expect(newPasswordProblem(null, 'My-own-password-42', 'My-own-password-43')?.text).toBe('The two new passwords do not match.');
    expect(newPasswordProblem('Same-password-123', 'Same-password-123', 'Same-password-123')?.text).toMatch(/different/);
  });
});

describe('changing the password and signing in again', () => {
  it('keeps the chosen entity on the fresh session', async () => {
    const fetcher = vi.fn()
      .mockImplementationOnce(async () => reply(200, { message: 'Password changed successfully' }))
      .mockImplementationOnce(async () => reply(200, { accessToken: 'at2', refreshToken: 'rt2', user }));
    expect(await changePasswordAndSignIn(session, 'Old-password-123', 'New-password-456', fetcher)).toEqual({
      session: { accessToken: 'at2', refreshable: true, user, entityId: 'e1', entityName: 'Main' },
    });
    expect(JSON.parse(fetcher.mock.calls[1]![1].body)).toEqual({ email: 'a@x.test', password: 'New-password-456', tenantId: 't' });
  });

  it('leaves signing in to the user when it needs more (an authenticator code)', async () => {
    const fetcher = vi.fn()
      .mockImplementationOnce(async () => reply(200, { message: 'Password changed successfully' }))
      .mockImplementationOnce(async () => reply(401, { error: 'MFA required', mfaRequired: true }));
    expect(await changePasswordAndSignIn(session, 'Old-password-123', 'New-password-456', fetcher)).toEqual({ session: null });
  });

  it('stops when the change is refused', async () => {
    const fetcher = vi.fn().mockImplementation(async () => reply(400, { error: 'Current password is incorrect' }));
    await expect(changePasswordAndSignIn(session, 'wrong', 'New-password-456', fetcher)).rejects.toThrow('Current password is incorrect');
    expect(fetcher).toHaveBeenCalledTimes(1);
  });
});

describe('choosing the company', () => {
  const companies = [{ id: 't', name: 'Alpha', current: true }, { id: 't2', name: 'Beta', current: false }];

  it('lists the companies the user belongs to', async () => {
    const fetcher = vi.fn().mockImplementation(async () => reply(200, { tenants: companies }));
    expect(await listCompanies('at', fetcher)).toEqual(companies);
    expect(fetcher.mock.calls[0]![0]).toBe('/api/v1/me/tenants');
    expect(fetcher.mock.calls[0]![1]).toMatchObject({ headers: { Authorization: 'Bearer at' } });
    await expect(listCompanies('at', vi.fn().mockImplementation(async () => reply(401, { error: 'Unauthorized' })))).rejects.toThrow('Unauthorized');
  });

  it('switches company: new tokens, no entity until one is chosen there', async () => {
    const other = { ...user, tenantId: 't2', roles: ['ar_clerk'] };
    const fetcher = vi.fn().mockImplementation(async () => reply(200, { accessToken: 'at2', refreshToken: 'rt2', user: other }));
    expect(await switchCompany(session, companies[1]!, fetcher)).toEqual({
      accessToken: 'at2', refreshable: true, user: other, entityId: null, entityName: null, companyName: 'Beta',
    });
    expect(fetcher.mock.calls[0]![0]).toBe('/api/v1/me/tenant');
    expect(fetcher.mock.calls[0]![1]).toMatchObject({
      method: 'POST', credentials: 'same-origin', headers: { Authorization: 'Bearer at', 'X-Token-Transport': 'cookie' }, body: '{"tenantId":"t2"}',
    });
    const refused = vi.fn().mockImplementation(async () => reply(403, { error: 'You are not an active member of that company' }));
    await expect(switchCompany(session, companies[1]!, refused)).rejects.toThrow('not an active member');
  });

  it('keeps the company name only when there is more than one to tell apart', () => {
    expect(withCompanyName(session, companies).companyName).toBe('Alpha');
    expect(withCompanyName(session, [companies[0]!])).toBe(session);
    expect(withCompanyName({ ...session, companyName: 'Alpha' }, [companies[0]!]).companyName).toBeNull();
    const named = { ...session, companyName: 'Alpha' };
    expect(withCompanyName(named, companies)).toBe(named);
  });
});

describe('password checks in Arabic', () => {
  it('explains a weak or mismatched new password in Arabic', () => {
    expect(newPasswordProblem(null, 'short', 'short', 'ar')?.text).toBe('يجب ألا تقل كلمة مرورك الجديدة عن 12 حرفاً.');
    expect(newPasswordProblem(null, 'My-own-password-42', 'My-own-password-43', 'ar')?.text).toBe('كلمتا المرور الجديدتان غير متطابقتين.');
  });
});
