import { refusal, type Refusal } from '../../utils/refusal.js';

/** A conflict the database refused (overlap, range, uniqueness, reference), as a message; otherwise null. */
export function constraintConflict(error: unknown): string | null {
  const e = error as { code?: string; constraint?: string };
  switch (e?.code) {
    case '23P01':
      return e.constraint === 'fiscal_calendar_no_overlap'
        ? 'The fiscal year overlaps another fiscal year of this entity'
        : 'The period overlaps another period of its fiscal year';
    case '23505':
      return e.constraint?.startsWith('period_')
        ? 'That period number is already used in this fiscal year'
        : 'This entity already has a fiscal year for that year';
    case '23514':
      return e.constraint === 'period_within_fiscal_year' ? 'The period is outside its fiscal year' : null;
    case '23503':
      return 'Other records refer to this fiscal year';
    default:
      return null;
  }
}

/** The conflict the database refused, with its code; otherwise null. */
export function constraintRefusal(error: unknown): Refusal | null {
  const words = constraintConflict(error);
  if (!words) return null;
  const e = error as { code?: string; constraint?: string };
  const code = e.code === '23P01'
    ? (e.constraint === 'fiscal_calendar_no_overlap' ? 'fiscal_year_overlaps_other' : 'period_overlaps_other')
    : e.code === '23505'
      ? (e.constraint?.startsWith('period_') ? 'period_number_taken' : 'fiscal_year_taken')
      : e.code === '23514' ? 'period_outside_year_db' : 'fiscal_year_referenced';
  return refusal(code, words);
}
