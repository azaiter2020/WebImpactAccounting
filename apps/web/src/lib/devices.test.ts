import { describe, expect, it, vi } from 'vitest';
import { describeAgent, listDevices, localTime, signOutDevice, signOutOtherDevices, type Device } from './devices';

const reply = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

const device = (id: string, lastUsedAt: string, current = false): Device => ({
  id, createdAt: '2026-12-01T08:00:00.000Z', lastUsedAt, expiresAt: '2026-12-23T08:00:00.000Z',
  userAgent: null, ip: '10.0.0.5', companyName: 'Cedar Trading', current,
});

describe('signed-in devices', () => {
  it('lists this device first, then the most recently used', async () => {
    const fetcher = vi.fn().mockImplementation(async () => reply(200, {
      sessions: [device('a', '2026-12-15T09:00:00Z'), device('b', '2026-12-16T09:00:00Z'), device('c', '2026-12-14T09:00:00Z', true)],
    }));
    expect((await listDevices('at', fetcher)).map((d) => d.id)).toEqual(['c', 'b', 'a']);
    expect(fetcher.mock.calls[0]![0]).toBe('/api/v1/me/sessions');
    expect(fetcher.mock.calls[0]![1]).toMatchObject({ headers: { Authorization: 'Bearer at' }, cache: 'no-store' });
  });

  it('signs one device out, or all the others', async () => {
    const fetcher = vi.fn().mockImplementation(async () => reply(200, { ended: true }));
    await signOutDevice('at', 'a/b', fetcher);
    expect(fetcher.mock.calls[0]![0]).toBe('/api/v1/me/sessions/a%2Fb');
    expect(fetcher.mock.calls[0]![1]).toMatchObject({ method: 'DELETE' });

    const others = vi.fn().mockImplementation(async () => reply(200, { ended: 3 }));
    expect(await signOutOtherDevices('at', others)).toBe(3);
    expect(others.mock.calls[0]![0]).toBe('/api/v1/me/sessions/end-others');
  });

  it('passes on what the server says went wrong', async () => {
    const fetcher = vi.fn().mockImplementation(async () => reply(404, { error: 'That device is not signed in' }));
    await expect(signOutDevice('at', 'x', fetcher)).rejects.toThrow('That device is not signed in');
    await expect(listDevices('at', vi.fn().mockImplementation(async () => new Response('oops', { status: 500 }))))
      .rejects.toThrow('Unable to load your signed-in devices');
  });

  it('shows times in the browser time zone', () => {
    const at = new Date(2026, 11, 16, 7, 5);
    expect(localTime(at.toISOString())).toBe('2026-12-16 07:05');
    expect(localTime(null)).toBe('');
    expect(localTime('not a time')).toBe('');
  });

  it.each([
    ['Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36 Edg/131.0.0.0', 'Edge', 'Windows'],
    ['Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36', 'Chrome', 'Windows'],
    ['Mozilla/5.0 (Macintosh; Intel Mac OS X 14_6) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Safari/605.1.15', 'Safari', 'macOS'],
    ['Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1', 'Safari', 'iOS'],
    ['Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36', 'Chrome', 'Android'],
    ['Mozilla/5.0 (X11; Linux x86_64; rv:133.0) Gecko/20100101 Firefox/133.0', 'Firefox', 'Linux'],
    ['curl/8.9.1', null, null],
    [null, null, null],
  ])('names the browser and system of %s', (agent, browser, system) => {
    expect(describeAgent(agent)).toEqual({ browser, system });
  });
});
