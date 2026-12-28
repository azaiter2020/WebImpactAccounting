import { describe, expect, it } from 'vitest';
import { businessToday } from './business-day.js';

describe('businessToday', () => {
  it('is the day in Beirut, in winter and summer time', () => {
    expect(businessToday(new Date('2026-12-28T21:59:59Z'))).toBe('2026-12-28');
    expect(businessToday(new Date('2026-12-28T22:00:00Z'))).toBe('2026-12-29');
    expect(businessToday(new Date('2026-07-01T20:59:59Z'))).toBe('2026-07-01');
    expect(businessToday(new Date('2026-07-01T21:00:00Z'))).toBe('2026-07-02');
    expect(businessToday(new Date('2026-12-31T23:30:00Z'))).toBe('2027-01-01');
  });
});
