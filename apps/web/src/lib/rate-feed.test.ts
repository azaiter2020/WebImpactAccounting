import { describe, expect, it, vi } from 'vitest';
import { describeRun, describeSchedule, getFeedStatus, runFeedNow, type FeedRun } from './rate-feed';

const run = (over: Partial<FeedRun> = {}): FeedRun => ({
  id: 'r1', provider: 'p', rate_date: '2026-12-08', status: 'SUCCEEDED', rates_created: 4, rates_unchanged: 0, skipped_currencies: [],
  error: null, source_reference: null, requested_by: null, started_at: '2026-12-08T18:00:00Z', finished_at: '2026-12-08T18:00:01Z', ...over,
});

describe('exchange-rate feed', () => {
  it('describes the schedule and each run', () => {
    expect(describeSchedule('0 18 * * 1-5')).toBe('Weekdays at 18:00 UTC');
    expect(describeSchedule('*/5 * * * *')).toBe('*/5 * * * *');
    expect(describeRun(run())).toBe('4 new rates.');
    expect(describeRun(run({ rates_created: 1, rates_unchanged: 3, skipped_currencies: ['LBP'] }))).toBe('1 new rate, 3 already on file. Left out: LBP.');
    expect(describeRun(run({ status: 'FAILED', error: 'service unavailable', rates_created: 0 }))).toBe('Failed: service unavailable.');
  });

  it('reads the status and runs the feed, reporting the API error', async () => {
    const fetcher = vi.fn()
      .mockResolvedValueOnce(new Response(JSON.stringify({ provider: null, runs: [] }), { status: 200 }))
      .mockResolvedValueOnce(new Response(JSON.stringify({ error: 'No exchange-rate source is set up' }), { status: 409 }))
      .mockResolvedValueOnce(new Response(JSON.stringify(run()), { status: 201 }));
    expect((await getFeedStatus('tok', fetcher)).provider).toBeNull();
    await expect(runFeedNow('tok', undefined, fetcher)).rejects.toThrow('No exchange-rate source is set up');
    expect(fetcher).toHaveBeenLastCalledWith('/api/v1/platform/exchange-rate-feed/runs', expect.objectContaining({ method: 'POST', body: '{}' }));
    expect((await runFeedNow('tok', '2026-12-08', fetcher)).status).toBe('SUCCEEDED');
    expect(fetcher).toHaveBeenLastCalledWith('/api/v1/platform/exchange-rate-feed/runs', expect.objectContaining({ body: '{"rateDate":"2026-12-08"}' }));
  });
});

describe('the feed in Arabic', () => {
  it('describes the schedule and runs', () => {
    expect(describeSchedule('0 18 * * 1-5', 'ar')).toBe('أيام العمل الساعة 18:00 بالتوقيت العالمي');
    expect(describeRun(run({ rates_created: 2, rates_unchanged: 1, skipped_currencies: ['LBP'] }), 'ar')).toBe('أسعار جديدة: 2، موجودة مسبقاً: 1. المستبعدة: LBP.');
    expect(describeRun(run({ status: 'FAILED', error: null }), 'ar')).toBe('فشل: دون ذكر السبب.');
  });
});
