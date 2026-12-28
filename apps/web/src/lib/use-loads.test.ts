import { describe, expect, it } from 'vitest';
import { readApiError } from './api-error';
import { isRefusal } from './use-loads';

const failed = (status: number, body: unknown) => readApiError(new Response(JSON.stringify(body), { status }), 'Unable to load');

describe('what counts as a part that could not be loaded', () => {
  it('a missing permission or a switched-off module does not: the menu explains it', async () => {
    expect(isRefusal(await failed(403, { error: 'No', code: 'permission_denied' }))).toBe(true);
  });
  it('a server error, a missing answer and an unreachable server do', async () => {
    expect(isRefusal(await failed(500, {}))).toBe(false);
    expect(isRefusal(await failed(404, { error: 'None' }))).toBe(false);
    expect(isRefusal(new TypeError('Failed to fetch'))).toBe(false);
  });
});
