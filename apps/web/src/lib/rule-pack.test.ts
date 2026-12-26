import { describe, expect, it } from 'vitest';
import { lbpRateProblem, loadLebanonPayrollItems } from './rule-pack';

describe('Lebanon pack', () => {
  it('takes only a typed LBP rate above zero', () => {
    expect(['89500', '89500.5', ' 1 '].map(lbpRateProblem)).toEqual([false, false, false]);
    expect(['', '0', '-1', 'abc', '1e5', '1.123456789'].map(lbpRateProblem)).toEqual([true, true, true, true, true, true]);
  });

  it('sends the rate only when the company does not keep LBP', async () => {
    const sent: unknown[] = [];
    const fetcher = (async (_url: string, init: { body?: string }) => {
      sent.push(JSON.parse(init.body ?? 'null'));
      return new Response(JSON.stringify({ created: [], skipped: [] }), { status: 200 });
    }) as unknown as typeof fetch;
    await loadLebanonPayrollItems('t', 'e', null, fetcher);
    await loadLebanonPayrollItems('t', 'e', '89500', fetcher);
    expect(sent).toEqual([{}, { lbpPerUnit: '89500' }]);
  });
});
