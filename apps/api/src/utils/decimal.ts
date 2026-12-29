import { Decimal } from 'decimal.js';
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
 * magnitudes below 10^15 and keeps 0.0001; an exchange rate is below 10^11 and at least
 * 0.00000001. Beyond them the database refused the value (a 500), and a smaller
 * positive value was stored as zero.
 */
export const AMOUNT_LIMIT = 1e15;
export const SMALLEST_AMOUNT = 0.0001;
export const RATE_LIMIT = 1e11;
export const SMALLEST_RATE = 0.00000001;

/** Decimals an exchange rate is written with: 8, and up to 16 when it has more (migration 20261231090000). */
export const RATE_SCALE = 16;
const RATE_SHOWN = 8;
const R = Decimal.clone({ precision: 40, rounding: Decimal.ROUND_HALF_UP });

/** An exchange rate as it is stored and shown: "1.10000000", "0.0000111731843575". */
export function rateText(rate: Decimal.Value): string {
  const value = new R(rate).toDecimalPlaces(RATE_SCALE);
  return value.toFixed(Math.max(RATE_SHOWN, value.decimalPlaces()));
}

/** The rate the other way round, to 12 significant digits (at least 8 decimals): exact to the cent on billions of LBP. */
export function inverseRateText(rate: Decimal.Value): string {
  const value = new R(1).div(rate);
  return rateText(value.toDecimalPlaces(Math.min(RATE_SCALE, Math.max(RATE_SHOWN, 11 - value.e))));
}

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
 * `places` is how many decimals the value is stored with (4 for amounts, 6 for quantities; an
 * exchange rate is a rateDecimal): a positive value must not be zero at that many.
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

/** An exchange rate in a request, as rateText writes it. */
export function rateDecimal() {
  return z.union([z.number(), z.string()])
    .transform((value, ctx) => {
      const text = typeof value === 'number' ? (Number.isFinite(value) ? new R(value).toFixed() : '') : value.trim();
      const refuse = (message: string) => { ctx.addIssue({ code: 'custom', message }); return z.NEVER; };
      if (!/^-?\d{1,15}(\.\d{1,20})?$/.test(text)) return refuse(DECIMAL_MESSAGE);
      if (isNegative(text)) return refuse(NOT_NEGATIVE_MESSAGE);
      if (new R(text).lt(SMALLEST_RATE)) return refuse(POSITIVE_MESSAGE);
      if (new R(text).gte(RATE_LIMIT)) return refuse(DECIMAL_MESSAGE);
      return rateText(text);
    });
}

/** A decimal string that is zero (any number of zeros after the point). */
export const isZeroDecimal = (value: string | null | undefined) => value === null || value === undefined || isZero(value);

/** A NUMERIC from the database (pg gives a string; a SUM of nothing gives null) as a decimal string for a reply. */
export const decimalText = (value: unknown): string => (value === null || value === undefined ? '0' : String(value));
