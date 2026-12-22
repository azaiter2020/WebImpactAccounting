import { describe, expect, it } from 'vitest';
import { failureReason } from './report-words.js';

describe('failureReason', () => {
  it('words a known code in Arabic with its facts', () => {
    expect(failureReason('ar', 'No fiscal period covers 2027-01-31', 'no_period_covers', { day: '2027-01-31' })).toBe('لا توجد فترة مالية تشمل 2027-01-31');
    expect(failureReason('ar', 'Report type DASHBOARD has no report engine yet', 'report_no_engine', { type: 'DASHBOARD' }))
      .toBe('لا يوجد بعد محرك لتقارير من نوع DASHBOARD: تعمل تقارير القوائم المالية والنسب الرئيسية فقط');
  });

  it('keeps the English words in English, for an unknown code, a missing fact, or a run from before codes', () => {
    expect(failureReason('en', 'Period not found for this entity', 'period_not_found', null)).toBe('Period not found for this entity');
    expect(failureReason('ar', 'Something new', 'something_new', null)).toBe('Something new');
    expect(failureReason('ar', 'No fiscal period covers 2027-01-31', 'no_period_covers', {})).toBe('No fiscal period covers 2027-01-31');
    expect(failureReason('ar', 'Old reason', null, null)).toBe('Old reason');
    expect(failureReason('ar', null, null, null)).toBeNull();
  });
});
