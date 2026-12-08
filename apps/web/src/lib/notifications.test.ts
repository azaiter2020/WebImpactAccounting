import { describe, expect, it, vi } from 'vitest';
import {
  afterRead, afterReadAll, fetchNotifications, fetchUnreadCount, kindLabel, markAllRead, markRead, timeAgo,
  type Notification, type NotificationList,
} from './notifications';

const note = (id: string, readAt: string | null = null): Notification => ({
  id, kind: 'period_close_reminder', title: `T${id}`, body: 'b', data: {}, legalEntityId: null,
  readAt, createdAt: '2026-12-08T09:00:00.000Z', updatedAt: '2026-12-08T09:00:00.000Z',
});
const list: NotificationList = { notifications: [note('1'), note('2', '2026-12-07T10:00:00.000Z'), note('3')], unreadCount: 2 };
const now = new Date('2026-12-08T12:00:00.000Z');

const reply = (status: number, body?: unknown) =>
  new Response(body === undefined ? null : JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

describe('API calls', () => {
  it('lists unread or all notifications with the bearer token', async () => {
    const fetcher = vi.fn().mockImplementation(async () => reply(200, list));
    expect(await fetchNotifications('tok', 'unread', fetcher)).toEqual(list);
    await fetchNotifications('tok', 'all', fetcher);
    expect(fetcher.mock.calls.map((c) => c[0])).toEqual(['/api/v1/notifications?unread=true&limit=200', '/api/v1/notifications?limit=200']);
    expect(fetcher.mock.calls[0]![1]).toMatchObject({ headers: { Authorization: 'Bearer tok' }, cache: 'no-store' });
  });

  it('reads the unread count', async () => {
    const fetcher = vi.fn().mockResolvedValue(reply(200, { notifications: [], unreadCount: 4 }));
    expect(await fetchUnreadCount('tok', fetcher)).toBe(4);
    expect(fetcher.mock.calls[0]![0]).toBe('/api/v1/notifications?unread=true&limit=1');
  });

  it('marks one or all as read', async () => {
    const one = vi.fn().mockResolvedValue(reply(204));
    await markRead('tok', 'abc', one);
    expect(one.mock.calls[0]![0]).toBe('/api/v1/notifications/abc/read');
    expect(one.mock.calls[0]![1]).toMatchObject({ method: 'POST' });
    const all = vi.fn().mockResolvedValue(reply(200, { updated: 3 }));
    expect(await markAllRead('tok', all)).toBe(3);
    expect(all.mock.calls[0]![0]).toBe('/api/v1/notifications/read-all');
  });

  it("throws the API's error message, or a fallback", async () => {
    await expect(markRead('tok', 'x', vi.fn().mockResolvedValue(reply(404, { error: 'Notification not found' })))).rejects.toThrow('Notification not found');
    await expect(fetchNotifications('tok', 'all', vi.fn().mockResolvedValue(new Response('oops', { status: 502 })))).rejects.toThrow('Unable to load notifications');
  });
});

describe('afterRead', () => {
  it('drops the notification from the unread view', () => {
    const next = afterRead(list, '1', 'unread', now);
    expect(next.notifications.map((n) => n.id)).toEqual(['2', '3']);
    expect(next.unreadCount).toBe(1);
  });

  it('stamps it in the full view', () => {
    const next = afterRead(list, '3', 'all', now);
    expect(next.notifications.map((n) => n.readAt)).toEqual([null, '2026-12-07T10:00:00.000Z', now.toISOString()]);
    expect(next.unreadCount).toBe(1);
  });

  it('changes nothing for one already read or unknown', () => {
    expect(afterRead(list, '2', 'all', now)).toBe(list);
    expect(afterRead(list, 'nope', 'all', now)).toBe(list);
  });
});

describe('afterReadAll', () => {
  it('empties the unread view and stamps the full view', () => {
    expect(afterReadAll(list, 'unread', now)).toEqual({ notifications: [], unreadCount: 0 });
    const all = afterReadAll(list, 'all', now);
    expect(all.unreadCount).toBe(0);
    expect(all.notifications.map((n) => n.readAt)).toEqual([now.toISOString(), '2026-12-07T10:00:00.000Z', now.toISOString()]);
  });
});

describe('timeAgo', () => {
  it.each([
    ['2026-12-08T11:59:30.000Z', 'just now'],
    ['2026-12-08T11:59:00.000Z', '1 minute ago'],
    ['2026-12-08T11:15:00.000Z', '45 minutes ago'],
    ['2026-12-08T09:00:00.000Z', '3 hours ago'],
    ['2026-12-07T12:00:00.000Z', '1 day ago'],
    ['2026-12-02T12:00:00.000Z', '6 days ago'],
    ['2026-11-30T12:00:00.000Z', '2026-11-30'],
    ['2026-12-08T13:00:00.000Z', 'just now'],
  ])('%s -> %s', (iso, expected) => {
    expect(timeAgo(iso, now)).toBe(expected);
  });
});

describe('kindLabel', () => {
  it('names known kinds and tidies unknown ones', () => {
    expect(kindLabel('period_close_reminder')).toBe('Period close');
    expect(kindLabel('invoice_overdue')).toBe('Invoice overdue');
  });
});
