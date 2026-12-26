import { describe, expect, it } from 'vitest';
import { percentile, summarize, table } from './load-stats.js';

describe('load test figures', () => {
  it('takes percentiles by nearest rank', () => {
    const samples = Array.from({ length: 100 }, (_, i) => i + 1);
    expect(percentile(samples, 50)).toBe(50);
    expect(percentile(samples, 95)).toBe(95);
    expect(percentile(samples, 100)).toBe(100);
    expect(percentile([7], 95)).toBe(7);
    expect(percentile([], 95)).toBeNaN();
  });

  it('holds each kind of call to its PD-011 target, and fails any errors', () => {
    expect(summarize('me', 'api', [10, 20, 150], 0)).toMatchObject({ p95: 150, target: 200, ok: true });
    expect(summarize('me', 'api', [10, 20, 250], 0).ok).toBe(false);
    expect(summarize('me', 'api', [10], 1).ok).toBe(false);
    expect(summarize('post', 'posting', [450], 0).ok).toBe(true);
    expect(summarize('bs', 'report', [2900], 0).ok).toBe(true);
    expect(summarize('none', 'api', [], 0).ok).toBe(false);
  });

  it('prints a table', () => {
    const text = table([summarize('me', 'api', [10, 20], 0), summarize('bs', 'report', [4000], 0)]);
    expect(text.split('\n')).toHaveLength(3);
    expect(text).toContain('OVER');
  });
});
