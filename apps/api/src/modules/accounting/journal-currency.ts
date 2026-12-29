import { Decimal } from 'decimal.js';
import { RATE_SCALE } from '../../utils/decimal.js';

/** Storage precision of journal_line: transaction amounts, functional amounts. */
export const TXN_SCALE = 6;
export const FUNC_SCALE = 4;

const D = Decimal.clone({ precision: 40, rounding: Decimal.ROUND_HALF_UP });

export type CurrencyLine = {
  currency: string;
  exchangeRate: number | string;
  debitTxn?: number | string | undefined;
  creditTxn?: number | string | undefined;
  debitFunc?: number | string | undefined;
  creditFunc?: number | string | undefined;
};

/**
 * The functional amount of a transaction amount: txn x rate, both as stored
 * (6 and up to 16 decimals), rounded half-up to 4 decimals.
 */
export function functionalAmount(txn: Decimal.Value, rate: Decimal.Value): string {
  const amount = new D(txn).toDecimalPlaces(TXN_SCALE).times(new D(rate).toDecimalPlaces(RATE_SCALE));
  return amount.toFixed(FUNC_SCALE);
}

/**
 * Why a manual journal line's currency amounts don't agree, or null.
 *
 * - A line in the entity's own currency has rate 1, and a transaction amount,
 *   if given, equal to its functional amount.
 * - A foreign-currency line needs its transaction amount on the same side as
 *   the functional amount, and the functional amount must be that amount at the
 *   line's rate (rounded half-up to 4 decimals). FX revaluation revalues the
 *   foreign balances, so they must be there and must match.
 */
export function lineCurrencyProblem(line: CurrencyLine, lineNumber: number, functionalCurrency: string): string | null {
  const debitFunc = new D(line.debitFunc ?? 0).toDecimalPlaces(FUNC_SCALE);
  const creditFunc = new D(line.creditFunc ?? 0).toDecimalPlaces(FUNC_SCALE);
  const debitTxn = new D(line.debitTxn ?? 0).toDecimalPlaces(TXN_SCALE);
  const creditTxn = new D(line.creditTxn ?? 0).toDecimalPlaces(TXN_SCALE);
  const side = debitFunc.isPositive() && !debitFunc.isZero() ? 'debit' : 'credit';
  const func = side === 'debit' ? debitFunc : creditFunc;
  const txn = side === 'debit' ? debitTxn : creditTxn;
  const otherTxn = side === 'debit' ? creditTxn : debitTxn;
  const prefix = `Line ${lineNumber}`;

  if (!otherTxn.isZero()) return `${prefix}: the ${line.currency} amount must be a ${side}, like the ${functionalCurrency} amount`;

  if (line.currency === functionalCurrency) {
    if (!new D(line.exchangeRate).equals(1)) return `${prefix}: a ${functionalCurrency} line has exchange rate 1`;
    if (!txn.isZero() && !txn.equals(func)) {
      return `${prefix}: the ${functionalCurrency} amount is given twice and differs (${txn.toFixed()} and ${func.toFixed()})`;
    }
    return null;
  }

  if (txn.isZero()) return `${prefix}: give the ${line.currency} amount (debitTxn or creditTxn) as well as the ${functionalCurrency} amount`;
  const expected = functionalAmount(txn, line.exchangeRate);
  if (!new D(expected).equals(func)) {
    return `${prefix}: ${txn.toFixed()} ${line.currency} at ${new D(line.exchangeRate).toDecimalPlaces(RATE_SCALE).toFixed()} `
      + `is ${expected} ${functionalCurrency}, not ${func.toFixed(FUNC_SCALE)}`;
  }
  return null;
}
