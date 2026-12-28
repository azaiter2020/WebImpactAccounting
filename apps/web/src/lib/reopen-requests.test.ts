import { describe, expect, it, vi } from 'vitest';
import {
  decideReopen, describeCapacities, listReopenRequests, pendingByPeriod, requestReopen, type ReopenRequest,
} from './reopen-requests';
import { notificationLink } from './notifications';

const reply = (status: number, body?: unknown) =>
  new Response(body === undefined ? null : JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

const request = (over: Partial<ReopenRequest>): ReopenRequest => ({
  id: 'r', periodId: 'p', periodName: 'Jan', fiscalYear: 2026, legalEntityId: 'ent', fromState: 'CLOSED', toState: 'OPEN',
  reason: 'Late invoice', evidence: null, status: 'PENDING', requiredCapacities: ['FINANCE_DIRECTOR', 'CONTROLLER'],
  outstandingCapacities: ['FINANCE_DIRECTOR', 'CONTROLLER'], approvals: [], requestedBy: { id: 'u', email: null },
  requestedAt: '2026-12-08T00:00:00Z', resolvedBy: null, resolvedAt: null, resolutionNote: null, ...over,
});

describe('API calls', () => {
  it('posts a reopen request with its reason and evidence', async () => {
    const fetcher = vi.fn().mockImplementation(async () => reply(201, request({})));
    await requestReopen('tok', 'p1', { reason: 'Audit adjustment', evidence: 'Letter 12' }, fetcher);
    expect(fetcher.mock.calls[0]![0]).toBe('/api/v1/periods/p1/reopen-requests');
    expect(fetcher.mock.calls[0]![1]).toMatchObject({
      method: 'POST', body: '{"reason":"Audit adjustment","evidence":"Letter 12"}',
      headers: { Authorization: 'Bearer tok', 'Content-Type': 'application/json' },
    });
  });

  it('lists an entity\'s requests, narrowed by status', async () => {
    const fetcher = vi.fn().mockImplementation(async () => reply(200, { requests: [request({})] }));
    expect(await listReopenRequests('tok', 'ent', 'PENDING', fetcher)).toHaveLength(1);
    await listReopenRequests('tok', 'ent', undefined, fetcher);
    expect(fetcher.mock.calls.map((c) => c[0])).toEqual([
      '/api/v1/entities/ent/reopen-requests?status=PENDING',
      '/api/v1/entities/ent/reopen-requests',
    ]);
  });

  it('approves, rejects and cancels', async () => {
    const fetcher = vi.fn().mockImplementation(async () => reply(200, request({})));
    await decideReopen('tok', 'r1', 'approve', { capacity: 'CONTROLLER' }, fetcher);
    await decideReopen('tok', 'r1', 'reject', { note: 'No' }, fetcher);
    await decideReopen('tok', 'r1', 'cancel', {}, fetcher);
    expect(fetcher.mock.calls.map((c) => [c[0], c[1].body])).toEqual([
      ['/api/v1/reopen-requests/r1/approve', '{"capacity":"CONTROLLER"}'],
      ['/api/v1/reopen-requests/r1/reject', '{"note":"No"}'],
      ['/api/v1/reopen-requests/r1/cancel', '{}'],
    ]);
  });

  it('reports the API\'s message, or a fallback', async () => {
    const sod = vi.fn().mockImplementation(async () => reply(403, { error: 'You cannot approve your own request' }));
    await expect(decideReopen('tok', 'r1', 'approve', {}, sod)).rejects.toThrow('You cannot approve your own request');
    const issue = vi.fn().mockImplementation(async () => reply(400, { error: 'Invalid request', issues: [{ path: 'evidence', message: 'Evidence is required' }] }));
    await expect(requestReopen('tok', 'p1', { reason: 'x' }, issue)).rejects.toThrow('Evidence is required');
    const broken = vi.fn().mockImplementation(async () => new Response('oops', { status: 500 }));
    await expect(listReopenRequests('tok', 'ent', undefined, broken)).rejects.toThrow('Unable to load reopen requests');
  });
});

describe('helpers', () => {
  it('describes the approvals needed', () => {
    expect(describeCapacities([])).toBe('');
    expect(describeCapacities(['CONTROLLER'])).toBe('Controller');
    expect(describeCapacities(['CFO', 'EXTERNAL_AUDITOR'], 'ar')).toBe('الرئيس التنفيذي للشؤون المالية والمدقق الخارجي');
    expect(describeCapacities(['FINANCE_DIRECTOR', 'CONTROLLER'])).toBe('Finance director and controller');
    expect(describeCapacities(['CFO', 'EXTERNAL_AUDITOR', 'CONTROLLER'])).toBe('CFO, external auditor and controller');
  });

  it('keeps only pending requests, by period', () => {
    const map = pendingByPeriod([
      request({ id: 'a', periodId: 'p1' }),
      request({ id: 'b', periodId: 'p2', status: 'REJECTED' }),
    ]);
    expect([...map.keys()]).toEqual(['p1']);
    expect(map.get('p1')!.id).toBe('a');
  });

  it('links reopen notifications to their period', () => {
    const id = '0b6f3c1e-8a52-4c7e-9d1a-3f2b5e6a7c80';
    const link = (kind: string) => notificationLink({ kind, data: { periodId: id } });
    expect(link('period_reopen_request')).toEqual({ href: `/periods#period-${id}`, label: 'Review request', key: 'notif.link.review' });
    expect(link('period_reopen_decision')).toEqual({ href: `/periods#period-${id}`, label: 'View period', key: 'notif.link.period' });
  });
});
