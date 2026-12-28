import { z } from 'zod';

/**
 * An amount, quantity or rate in a request: a decimal string ("12500000000.25") or, as before,
 * a JSON number. Either way the route gets an exact decimal string. A JSON number holds only
 * ~15-16 significant digits, so large LBP amounts are sent as strings (gap G-14); numbers are
 * still accepted so older clients keep working.
 *
 * At most 15 digits before the point (NUMERIC(19,4) holds 15) and 10 after (rates).
 */
const DECIMAL = /^-?\d{1,15}(\.\d{1,10})?$/;

/**
 * Bounds for amounts, quantities and rates sent as plain JSON numbers: NUMERIC(19,4) holds
 * magnitudes below 10^15 and keeps 0.0001; NUMERIC(19,8) (exchange rates) holds below 10^11
 * and keeps 0.00000001. Beyond them the database refused the value (a 500), and a smaller
 * positive value was stored as zero.
 */
export const AMOUNT_LIMIT = 1e15;
export const SMALLEST_AMOUNT = 0.0001;
export const RATE_LIMIT = 1e11;
export const SMALLEST_RATE = 0.00000001;

export const DECIMAL_MESSAGE = 'A decimal number, such as 1250.50';
export const NOT_NEGATIVE_MESSAGE = 'Must not be negative';
export const POSITIVE_MESSAGE = 'Must be greater than zero';

/** A JSON number as a plain decimal string (no exponent), or null when it is not finite. */
export function numberToDecimal(value: number): string | null {
  if (!Number.isFinite(value)) return null;
  const fixed = value.toFixed(10);
  return fixed.includes('.') ? fixed.replace(/0+$/, '').replace(/\.$/, '') : fixed;
}

const isNegative = (v: string) => v.startsWith('-') && /[1-9]/.test(v);
const isZero = (v: string) => !/[1-9]/.test(v);

/**
 * `places` is how many decimals the value is stored with (4 for amounts, 6 for quantities,
 * 8 for rates): a positive value must not be zero at that many.
 */
export function decimal(sign: 'any' | 'nonnegative' | 'positive' = 'any', places = 4) {
  return z.union([z.number(), z.string()])
    .transform((value, ctx) => {
      const text = typeof value === 'number' ? numberToDecimal(value) : value.trim();
      if (text === null || !DECIMAL.test(text)) {
        ctx.addIssue({ code: 'custom', message: DECIMAL_MESSAGE });
        return z.NEVER;
      }
      if (sign !== 'any' && isNegative(text)) {
        ctx.addIssue({ code: 'custom', message: NOT_NEGATIVE_MESSAGE });
        return z.NEVER;
      }
      if (sign === 'positive' && isZero(text.replace(new RegExp(`(\\.\\d{${places}})\\d+$`), '$1'))) {
        ctx.addIssue({ code: 'custom', message: POSITIVE_MESSAGE });
        return z.NEVER;
      }
      // "-0" and "-0.00" are zero.
      return isZero(text) ? text.replace(/^-/, '') : text;
    });
}

/** A decimal string that is zero (any number of zeros after the point). */
export const isZeroDecimal = (value: string | null | undefined) => value === null || value === undefined || isZero(value);

/** A NUMERIC from the database (pg gives a string; a SUM of nothing gives null) as a decimal string for a reply. */
export const decimalText = (value: unknown): string => (value === null || value === undefined ? '0' : String(value));
