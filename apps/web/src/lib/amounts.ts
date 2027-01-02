/**
 * Exact money arithmetic for forms and tables. Amounts are kept as integers of
 * ten-thousandths (the ledger stores NUMERIC(19,4)), so typed amounts add up
 * exactly as the API will check them.
 */

/** Decimal places the ledger stores. */
export const SCALE = 4;
const FACTOR = BigInt(10) ** BigInt(SCALE);

/**
 * A typed amount as ten-thousandths: digits, an optional point and up to four
 * decimals; commas between digits are allowed. Blank is zero; anything else
 * (negative, too many decimals, letters) is null.
 */
export function parseAmount(text: string): bigint | null {
  const trimmed = text.trim().replace(/(\d),(?=\d)/g, '$1');
  if (trimmed === '') return BigInt(0);
  const match = /^(\d*)(?:\.(\d{0,4}))?$/.exec(trimmed);
  if (!match || (match[1] === '' && !match[2])) return null;
  return BigInt(match[1] || '0') * FACTOR + BigInt((match[2] ?? '').padEnd(SCALE, '0') || '0');
}

/** The most decimal places the ledger stores for an exchange rate. */
export const RATE_SCALE = 16;
const RATE_FACTOR = BigInt(10) ** BigInt(RATE_SCALE);

/** A typed exchange rate scaled by RATE_SCALE: at least 0.00000001, at most sixteen decimals; anything else is null. */
export function parseRate(text: string): bigint | null {
  const match = /^(\d*)(?:\.(\d{0,16}))?$/.exec(text.trim());
  if (!match || (match[1] === '' && !match[2])) return null;
  const rate = BigInt(match[1] || '0') * RATE_FACTOR + BigInt((match[2] ?? '').padEnd(RATE_SCALE, '0') || '0');
  return rate >= RATE_FACTOR / BigInt(100_000_000) ? rate : null;
}

/** A scaled rate as a plain decimal string ("1.15"). */
export function rateString(rate: bigint): string {
  const fraction = (rate % RATE_FACTOR).toString().padStart(RATE_SCALE, '0').replace(/0+$/, '');
  return `${rate / RATE_FACTOR}${fraction ? `.${fraction}` : ''}`;
}

/** An amount (ten-thousandths) at a scaled rate, rounded half-up to ten-thousandths, as the API checks it. */
export function convert(amount: bigint, rate: bigint): bigint {
  const product = amount * rate;
  const half = RATE_FACTOR / BigInt(2);
  return product >= BigInt(0) ? (product + half) / RATE_FACTOR : -((-product + half) / RATE_FACTOR);
}

/** Ten-thousandths as a plain decimal string ("1234.5"), for the API. */
export function amountString(scaled: bigint): string {
  const negative = scaled < BigInt(0);
  const abs = negative ? -scaled : scaled;
  const whole = abs / FACTOR;
  const fraction = (abs % FACTOR).toString().padStart(SCALE, '0').replace(/0+$/, '');
  return `${negative ? '-' : ''}${whole}${fraction ? `.${fraction}` : ''}`;
}

/** What a figure left out of the API's answer is shown as: one the reader may not see (access.ts, seeCosts and the rest). */
export const HIDDEN = '—';

/** An exact decimal string (or a number) with thousands separators, rounded to `places` (half away from zero); HIDDEN when there is none. */
export function formatAmount(value: string | number | null | undefined, places = 2): string {
  if (value === null || value === undefined) return HIDDEN;
  const text = typeof value === 'number' ? numberText(value) : value.trim();
  const match = /^(-?)(\d+)(?:\.(\d+))?$/.exec(text);
  if (!match) return text;
  const [, sign, whole, fraction = ''] = match;
  let digits = (whole! + fraction.padEnd(places, '0').slice(0, places)).replace(/^0+(?=\d)/, '');
  if (Number(fraction[places] ?? '0') >= 5) {
    digits = (BigInt(digits) + BigInt(1)).toString();
  }
  digits = digits.padStart(places + 1, '0');
  const intPart = digits.slice(0, digits.length - places).replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  const decPart = places > 0 ? `.${digits.slice(-places)}` : '';
  const isZero = /^[0,]*$/.test(intPart) && /^\.?0*$/.test(decPart);
  return `${sign && !isZero ? '-' : ''}${intPart}${decPart}`;
}

/** An amount shown as taken away (cash not yet applied, say): formatted with its sign turned over. */
export function formatDeducted(value: string, places = 2): string {
  const text = value.trim();
  return formatAmount(text.startsWith('-') ? text.slice(1) : `-${text}`, places);
}

/** A number as plain decimal digits (no exponent), to the ledger's four places. */
function numberText(value: number): string {
  if (!Number.isFinite(value)) return String(value);
  return value.toFixed(SCALE).replace(/\.?0+$/, '');
}

/**
 * A typed amount as the API takes it: a plain decimal string, exact (gap G-14). Thousands
 * separators and spaces are dropped; blank is "0". The caller has already checked it is a number.
 */
export function typedAmount(typed: string): string {
  const text = typed.trim().replace(/(\d),(?=\d)/g, '$1');
  return text === '' ? '0' : text;
}

/** A typed amount as ten-thousandths, blank as zero, rounded past four decimals; null when it is not a number of zero or more. */
export function typedScaled(typed: string): bigint | null {
  const value = Number(typed);
  if (!Number.isFinite(value) || value < 0) return null;
  return parseAmount(typed) ?? scaledAmount(value);
}

/**
 * An amount from the API (an exact decimal string such as "-1250.5000", or a number) as
 * signed ten-thousandths; beyond four decimals it rounds half away from zero. Not a number: 0.
 */
export function scaledAmount(value: string | number | null | undefined): bigint {
  const text = typeof value === 'number' ? numberText(value) : (value ?? '').trim();
  const match = /^(-?)(\d+)(?:\.(\d+))?$/.exec(text);
  if (!match) return BigInt(0);
  const [, sign, whole, fraction = ''] = match;
  let scaled = BigInt(whole!) * FACTOR + BigInt(fraction.padEnd(SCALE, '0').slice(0, SCALE) || '0');
  if (Number(fraction[SCALE] ?? '0') >= 5) scaled += BigInt(1);
  return sign ? -scaled : scaled;
}

/** Whether an amount from the API is zero (to the ledger's four places). */
export const isZeroAmount = (value: string | number | null | undefined) => scaledAmount(value) === BigInt(0);
/** Whether an amount from the API is below zero. */
export const isNegativeAmount = (value: string | number | null | undefined) => scaledAmount(value) < BigInt(0);

/** a - b, exactly, as a decimal string. */
export const subtractAmounts = (a: string | number | null | undefined, b: string | number | null | undefined) =>
  amountString(scaledAmount(a) - scaledAmount(b));

/** The sum of figures that may be hidden: null when one of them is. */
export const sumShown = (values: Array<string | number | null | undefined>) =>
  (values.some((v) => v === null || v === undefined) ? null : sumAmounts(values));

/** The sum of amounts from the API, exactly, as a decimal string. */
export const sumAmounts = (values: Array<string | number | null | undefined>) =>
  amountString(values.reduce<bigint>((total, v) => total + scaledAmount(v), BigInt(0)));
