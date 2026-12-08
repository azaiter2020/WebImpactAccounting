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

/** Ten-thousandths as a plain decimal string ("1234.5"), for the API. */
export function amountString(scaled: bigint): string {
  const negative = scaled < BigInt(0);
  const abs = negative ? -scaled : scaled;
  const whole = abs / FACTOR;
  const fraction = (abs % FACTOR).toString().padStart(SCALE, '0').replace(/0+$/, '');
  return `${negative ? '-' : ''}${whole}${fraction ? `.${fraction}` : ''}`;
}

/** An exact decimal string (or a number) with thousands separators, rounded to `places` (half away from zero). */
export function formatAmount(value: string | number, places = 2): string {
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

/** A number as plain decimal digits (no exponent), to the ledger's four places. */
function numberText(value: number): string {
  if (!Number.isFinite(value)) return String(value);
  return value.toFixed(SCALE).replace(/\.?0+$/, '');
}
