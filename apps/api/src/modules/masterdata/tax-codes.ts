/**
 * Rules for changing a tax code. A code that a journal line, an invoice line or
 * a tax transaction names is their record: what it charged (code, rate, type,
 * start date, recoverability, calculation basis) stays as it is. A new rate is a
 * new version: end this one (effective_to) and add the code again from the next
 * day. Versions of one code never overlap in time.
 */

/** Whether anything names the tax code. $1 is its id. */
export const TAX_CODE_USED_SQL = `SELECT 1 FROM journal_line WHERE tax_code_id = $1
  UNION ALL SELECT 1 FROM ar_invoice_line WHERE tax_code_id = $1
  UNION ALL SELECT 1 FROM ap_invoice_line WHERE tax_code_id = $1
  UNION ALL SELECT 1 FROM tax_transaction WHERE tax_code_id = $1
  LIMIT 1`;

/**
 * Another version of the same code whose dates meet [from, to] (an open end is
 * open). $1 entity, $2 code, $3 from, $4 to (null: open), $5 the code's own id
 * when it is being changed (null on create).
 */
export const TAX_CODE_OVERLAP_SQL = `SELECT effective_from::text AS effective_from, effective_to::text AS effective_to FROM tax_code
  WHERE legal_entity_id = $1 AND code = $2 AND ($5::uuid IS NULL OR id <> $5::uuid)
    AND daterange(effective_from, effective_to, '[]') && daterange($3::date, $4::date, '[]')
  ORDER BY effective_from LIMIT 1`;

export type TaxCodeFields = {
  code: string; rate: number; type: string; recoverability: string | null; calculationBasis: string | null;
  effectiveFrom: string; effectiveTo: string | null;
};

/** What a used tax code keeps as it is: what it charged and from when. */
export const LOCKED_WHEN_USED = ['code', 'rate', 'type', 'effectiveFrom', 'recoverability', 'calculationBasis'] as const;

const LABELS: Record<(typeof LOCKED_WHEN_USED)[number], string> = {
  code: 'code', rate: 'rate', type: 'type', effectiveFrom: 'start date', recoverability: 'recoverability', calculationBasis: 'calculation basis',
};

/** The locked fields a change would alter, as words for the refusal (empty: none). */
export function lockedChanges(current: TaxCodeFields, change: { [K in keyof TaxCodeFields]?: TaxCodeFields[K] | undefined }): string[] {
  return LOCKED_WHEN_USED.filter((field) => {
    if (!(field in change) || change[field] === undefined) return false;
    const next = change[field];
    const now = current[field];
    return field === 'rate' ? Number(next) !== Number(now) : (next ?? null) !== (now ?? null);
  }).map((field) => LABELS[field]);
}

export const usedRefusal = (fields: string[]) =>
  `This tax code is already used, so its ${fields.join(', ')} stay${fields.length === 1 ? 's' : ''} as they are. `
  + 'For a new rate, end this version (effective to) and add the code again from the next day.';

/** The end is not before the start (an open end is fine). */
export const datesInOrder = (from: string, to: string | null | undefined) => !to || to >= from;

export const overlapRefusal = (code: string, other: { effective_from: string; effective_to: string | null }) =>
  `Tax code ${code} already has a version from ${other.effective_from}${other.effective_to ? ` to ${other.effective_to}` : ' with no end date'}: versions of a code must not overlap`;

/** SQL for "something names this tax code", on a row of tax_code (for listing). */
export const TAX_CODE_IN_USE_SQL = `(EXISTS (SELECT 1 FROM journal_line l WHERE l.tax_code_id = tax_code.id)
  OR EXISTS (SELECT 1 FROM ar_invoice_line l WHERE l.tax_code_id = tax_code.id)
  OR EXISTS (SELECT 1 FROM ap_invoice_line l WHERE l.tax_code_id = tax_code.id)
  OR EXISTS (SELECT 1 FROM tax_transaction l WHERE l.tax_code_id = tax_code.id))`;
