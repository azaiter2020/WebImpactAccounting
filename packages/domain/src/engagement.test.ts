import { describe, expect, it } from 'vitest';
import { engagementEndDate, engagementEndProblem, engagementExpiresAt, latestEngagementEnd } from './engagement.js';

describe('engagement dates', () => {
  it('end within a year, and access lasts through the end date', () => {
    expect(latestEngagementEnd('2026-12-08')).toBe('2027-12-09');
    expect(engagementEndProblem('2026-12-08', '2026-12-08')).toBeNull();
    expect(engagementEndProblem('2027-12-09', '2026-12-08')).toBeNull();
    expect(engagementEndProblem('2026-12-07', '2026-12-08')).toBe('The end date is in the past');
    expect(engagementEndProblem('2027-12-10', '2026-12-08')).toMatch(/at most 366 days ahead/);
    expect(engagementEndProblem('2027-02-30', '2026-12-08')).toBe('The end date must be a date (YYYY-MM-DD)');
    expect(engagementExpiresAt('2027-03-31').toISOString()).toBe('2027-04-01T00:00:00.000Z');
    expect(engagementEndDate(engagementExpiresAt('2027-12-31'))).toBe('2027-12-31');
  });
});
