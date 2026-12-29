import { Decimal } from 'decimal.js';
import { SMALLEST_RATE, rateText } from '../../utils/decimal.js';
import { FUNC_SCALE, functionalAmount } from '../accounting/journal-currency.js';

/**
 * The functional-currency arithmetic of AR/AP documents (migration 20261208230000).
 *
 * - An invoice's lines are each txn x rate (half-up, 4 decimals); the receivable
 *   or payable line takes the sum, so rounding never unbalances the journal.
 * - A receipt or payment is worth txn x its own rate. Each invoice it settles is
 *   relieved at that invoice's rate (the last settlement relieves exactly what is
 *   left of the invoice); the difference is a realized FX gain or loss.
 *
 * Amounts are decimal strings; nothing here touches the database.
 */

const D = Decimal.clone({ precision: 40, rounding: Decimal.ROUND_HALF_UP });
const fixed = (value: Decimal.Value) => new D(value).toFixed(FUNC_SCALE);

/** A rate as stored (rateText), or why it can't be one. */
export function storedRate(rate: number | string): { rate: string } | { error: string; code: string } {
  const value = new D(rate);
  if (!value.isFinite() || value.lt(SMALLEST_RATE)) return { error: 'The exchange rate must be above zero', code: 'rate_not_positive' };
  if (value.gte(new D(10).pow(11))) return { error: 'The exchange rate is too large', code: 'rate_too_large' };
  return { rate: rateText(value) };
}

export type InvoiceLineAmount = { txn: string };

/** Each line's functional amount, and the control (receivable/payable) line's: their sum. */
export function invoiceFunctional(lines: InvoiceLineAmount[], rate: string): { lines: string[]; total: string } {
  const funcs = lines.map((l) => functionalAmount(l.txn, rate));
  return { lines: funcs, total: fixed(funcs.reduce((sum, f) => sum.plus(f), new D(0))) };
}

export type OpenInvoice = {
  invoiceId: string;
  /** Allocated now, in the document currency. */
  amount: string;
  /** The invoice as posted. */
  rate: string;
  total: string;
  totalFunc: string;
  /** Before this allocation. */
  paid: string;
  settledFunc: string;
};

export type SettledAllocation = {
  invoiceId: string;
  amount: string;
  /** The invoice's functional amount relieved, at the invoice's rate. */
  settledFunc: string;
  /** The same amount at the receipt's or payment's rate. */
  documentFunc: string;
  /** The company's gain (positive) or loss (negative). */
  realizedFx: string;
};

export type Settlement = {
  /** The cash line: the whole amount at the document's rate. */
  cashFunc: string;
  allocations: SettledAllocation[];
  /** The part not allocated, left on the customer's or supplier's account at the document's rate. */
  unapplied: { txn: string; func: string } | null;
  /** Total gain (positive) or loss (negative). */
  realizedFx: string;
};

/**
 * Splits a receipt (side 'receivable') or payment (side 'payable') of `amount`
 * at `rate` over the invoices it settles.
 */
export function settle(side: 'receivable' | 'payable', amount: string, rate: string, invoices: OpenInvoice[]): Settlement {
  const cashFunc = functionalAmount(amount, rate);
  const allocated = invoices.reduce((sum, i) => sum.plus(i.amount), new D(0));
  const unappliedTxn = new D(amount).minus(allocated);
  // Each portion at the document's rate; the last takes the rounding so they add up to the cash line.
  const portions = [...invoices.map((i) => i.amount), ...(unappliedTxn.gt(0) ? [unappliedTxn.toFixed()] : [])];
  const portionFuncs = portions.map((p) => new D(functionalAmount(p, rate)));
  if (portionFuncs.length > 0) {
    const others = portionFuncs.slice(0, -1).reduce((sum, f) => sum.plus(f), new D(0));
    portionFuncs[portionFuncs.length - 1] = new D(cashFunc).minus(others);
  }

  const allocations = invoices.map((invoice, index): SettledAllocation => {
    const closes = new D(invoice.paid).plus(invoice.amount).gte(invoice.total);
    const settledFunc = closes
      ? new D(invoice.totalFunc).minus(invoice.settledFunc)
      : new D(functionalAmount(invoice.amount, invoice.rate));
    const documentFunc = portionFuncs[index]!;
    const realized = side === 'receivable' ? documentFunc.minus(settledFunc) : settledFunc.minus(documentFunc);
    return {
      invoiceId: invoice.invoiceId,
      amount: invoice.amount,
      settledFunc: fixed(settledFunc),
      documentFunc: fixed(documentFunc),
      realizedFx: fixed(realized),
    };
  });

  return {
    cashFunc,
    allocations,
    unapplied: unappliedTxn.gt(0) ? { txn: unappliedTxn.toFixed(), func: fixed(portionFuncs[portionFuncs.length - 1]!) } : null,
    realizedFx: fixed(allocations.reduce((sum, a) => sum.plus(a.realizedFx), new D(0))),
  };
}
