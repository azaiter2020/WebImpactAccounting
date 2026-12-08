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
