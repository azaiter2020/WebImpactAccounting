import { describe, expect, it, vi } from 'vitest';
import {
  defaultEndDate, describeEngagement, eligibleMembers, endDateProblem, endEngagement, endingSoon, engage, engagementEndProblem, listEngagements,
  listMembers, sortEngagements, type Engagement, type Member,
} from './external-auditors';

const reply = (status: number, body?: unknown) =>
  new Response(body === undefined ? null : JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

const member = (over: Partial<Member>): Member => ({
  id: 'm', email: 'm@x.test', firstName: 'M', lastName: 'X', status: 'ACTIVE', roles: [], createdAt: '2026-01-01T00:00:00Z', ...over,
});
const engagement = (over: Partial<Engagement> & { userId?: string }): Engagement => ({
  user: { id: over.userId ?? 'a', email: 'a@x.test', firstName: 'A', lastName: 'Uditor', status: 'ACTIVE' },
  endDate: '2027-06-30', expiresAt: '2027-07-01T00:00:00.000Z', active: true,
  grantedBy: { id: 'admin', email: 'admin@x.test' }, grantedAt: '2026-12-08T10:00:00.000Z', ...over,
});

describe('API calls', () => {
  it('lists engagements', async () => {
    const fetcher = vi.fn().mockImplementation(async () => reply(200, { externalAuditors: [engagement({})] }));
    expect(await listEngagements('tok', fetcher)).toHaveLength(1);
    expect(fetcher.mock.calls[0]![0]).toBe('/api/v1/external-auditors');
    expect(fetcher.mock.calls[0]![1]).toMatchObject({ headers: { Authorization: 'Bearer tok' } });
  });

  it('follows every page of members', async () => {
    const fetcher = vi.fn()
      .mockImplementationOnce(async () => reply(200, { users: [member({ id: 'm1' })], nextCursor: 'm1' }))
      .mockImplementationOnce(async () => reply(200, { users: [member({ id: 'm2' })], nextCursor: null }));
    expect((await listMembers('tok', fetcher)).map((m) => m.id)).toEqual(['m1', 'm2']);
    expect(fetcher.mock.calls.map((c) => c[0])).toEqual(['/api/v1/users?limit=100', '/api/v1/users?limit=100&cursor=m1']);
  });

  it('engages with an end date and ends an engagement', async () => {
    const fetcher = vi.fn()
      .mockImplementationOnce(async () => reply(200, engagement({})))
      .mockImplementationOnce(async () => reply(204));
    await engage('tok', 'u1', '2027-06-30', fetcher);
    await endEngagement('tok', 'u1', fetcher);
    expect(fetcher.mock.calls.map((c) => [c[0], c[1].method, c[1].body])).toEqual([
      ['/api/v1/external-auditors/u1', 'PUT', '{"endDate":"2027-06-30"}'],
      ['/api/v1/external-auditors/u1', 'DELETE', undefined],
    ]);
  });

  it('reports the API\'s message, or a fallback', async () => {
    const conflict = vi.fn().mockImplementation(async () => reply(409, { error: 'An external auditor must hold no other role; this user holds cashier' }));
    await expect(engage('tok', 'u1', '2027-06-30', conflict)).rejects.toThrow('this user holds cashier');
    const broken = vi.fn().mockImplementation(async () => new Response('oops', { status: 500 }));
    await expect(endEngagement('tok', 'u1', broken)).rejects.toThrow('Unable to end the engagement');
  });
});

describe('helpers', () => {
  it('offers only active members without roles who are not engaged', () => {
    const members = [
      member({ id: 'z', firstName: 'Zed' }), member({ id: 'b', firstName: 'Bea' }),
      member({ id: 'r', roles: ['cashier'] }), member({ id: 's', status: 'SUSPENDED' }), member({ id: 'a' }),
    ];
    const engagements = [engagement({ userId: 'a' }), engagement({ userId: 'z', active: false })];
    expect(eligibleMembers(members, engagements).map((m) => m.id)).toEqual(['b', 'z']);
  });

  it('defaults to a year and checks the end date like the API', () => {
    expect(defaultEndDate('2026-12-08')).toBe('2027-12-08');
    expect(engagementEndProblem(defaultEndDate('2026-12-08'), '2026-12-08')).toBeNull();
    expect(engagementEndProblem('2028-01-01', '2026-12-08')).toMatch(/at most 366 days/);
  });

  it('describes and orders engagements', () => {
    expect(describeEngagement({ endDate: '2026-12-08', active: true }, '2026-12-08')).toBe('Ends today');
    expect(describeEngagement({ endDate: '2026-12-09', active: true }, '2026-12-08')).toBe('Ends tomorrow');
    expect(describeEngagement({ endDate: '2026-12-20', active: true }, '2026-12-08')).toBe('Ends in 12 days');
    expect(describeEngagement({ endDate: '2026-11-30', active: false }, '2026-12-08')).toBe('Ended 2026-11-30');
    expect(endingSoon({ endDate: '2027-01-07', active: true }, '2026-12-08')).toBe(true);
    expect(endingSoon({ endDate: '2027-01-08', active: true }, '2026-12-08')).toBe(false);
    expect(endingSoon({ endDate: '2026-12-01', active: false }, '2026-12-08')).toBe(false);
    const sorted = sortEngagements([
      engagement({ userId: 'old', active: false, endDate: '2026-01-31' }), engagement({ userId: 'late', endDate: '2027-09-30' }),
      engagement({ userId: 'recent', active: false, endDate: '2026-11-30' }), engagement({ userId: 'soon', endDate: '2027-01-31' }),
    ]);
    expect(sorted.map((e) => e.user.id)).toEqual(['soon', 'late', 'recent', 'old']);
  });
});

describe('external auditors in Arabic', () => {
  it('describes engagements and end-date problems in Arabic', () => {
    expect(describeEngagement({ endDate: '2026-12-12', active: true }, '2026-12-11', 'ar')).toBe('ينتهي غداً');
    expect(describeEngagement({ endDate: '2026-12-21', active: true }, '2026-12-11', 'ar')).toBe('الأيام المتبقية: 10');
    expect(endDateProblem('2026-12-01', '2026-12-11', 'ar')).toBe('تاريخ الانتهاء في الماضي');
    expect(endDateProblem('2029-12-01', '2026-12-11', 'ar')).toMatch(/^لا يتجاوز تاريخ الانتهاء \d+ يوماً/);
    expect(endDateProblem('2026-12-01', '2026-12-11')).toBe(engagementEndProblem('2026-12-01', '2026-12-11'));
  });
});
