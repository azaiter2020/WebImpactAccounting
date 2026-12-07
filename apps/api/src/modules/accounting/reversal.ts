import { Money } from '@impact-erp/domain';

/** journal_line columns a reversal line copies unchanged from the original. */
export interface LineDimensions {
  currency: string;
  exchange_rate: string;
  customer_id: string | null;
  supplier_id: string | null;
  employee_id: string | null;
  asset_id: string | null;
  project_id: string | null;
  cost_center_id: string | null;
  department_id: string | null;
  profit_center_id: string | null;
  branch_id: string | null;
  tax_code_id: string | null;
  tax_classification: string | null;
  description_ar: string | null;
}

/** A journal_line row as pg returns it (NUMERIC columns arrive as strings). */
export interface OriginalLine extends LineDimensions {
  id: string;
  account_id: string;
  debit_txn: string | null;
  credit_txn: string | null;
  debit_func: string;
  credit_func: string;
  tax_amount_func: string | null;
  description: string | null;
}

/**
 * For a partial reversal: how much of an original line to reverse, given on
 * the same side as the original line (to reverse 40 of a 100 debit, send
 * debitFunc: 40). The reversal line then credits that 40.
 */
export interface PartialLineRequest {
  lineId: string;
  debitFunc?: number | undefined;
  creditFunc?: number | undefined;
}

export interface ReversalLine extends LineDimensions {
  account_id: string;
  debit_txn: string | null;
  credit_txn: string | null;
  debit_func: string;
  credit_func: string;
  tax_amount_func: string | null;
  description: string;
  source_line_reference: string;
}

const TXN_SCALE = 6; // journal_line.debit_txn / credit_txn are NUMERIC(19,6)

/** The original amount scaled by `ratio`, rounded to `scale` places; null stays null. */
function scaled(value: string | null, ratio: Money, scale: number): Money | null {
  if (value === null || value === undefined) return null;
  return Money.round(Money.mul(value, ratio), scale);
}

const orNull = (m: Money | null, scale: number) => (m === null || Money.isZero(m) ? null : Money.toString(m, scale));

/**
 * Build the lines of a reversal journal: each reversed line swaps the
 * original's debit and credit.
 *
 * FULL and ADJUSTMENT reverse every line in full. PARTIAL reverses only the
 * requested lines, by the requested amounts, and is rejected unless every
 * request names a line of this journal once, stays on that line's side, does
 * not exceed it, and the result balances exactly.
 */
export function buildReversalLines(
  originalLines: OriginalLine[],
  reversalType: 'FULL' | 'PARTIAL' | 'ADJUSTMENT',
  requested: PartialLineRequest[] | undefined
): { lines: ReversalLine[] } | { error: string } {
  if (originalLines.length === 0) return { error: 'Journal has no lines to reverse' };

  if (reversalType !== 'PARTIAL') {
    if (requested && requested.length > 0) {
      return { error: `Line amounts are only accepted for a PARTIAL reversal, not ${reversalType}` };
    }
    return {
      // The original's debit becomes the reversal's credit and vice versa.
      lines: originalLines.map((line) => reversedLine(line, Money.of(1), Money.of(line.credit_func), Money.of(line.debit_func))),
    };
  }

  if (!requested || requested.length === 0) {
    return { error: 'A PARTIAL reversal needs at least one line' };
  }

  const byId = new Map(originalLines.map((line) => [line.id, line]));
  const seen = new Set<string>();
  const lines: ReversalLine[] = [];

  for (const request of requested) {
    const original = byId.get(request.lineId);
    if (!original) return { error: `Line ${request.lineId} is not part of this journal` };
    if (seen.has(request.lineId)) return { error: `Line ${request.lineId} is listed more than once` };
    seen.add(request.lineId);

    const debit = Money.round(request.debitFunc ?? 0);
    const credit = Money.round(request.creditFunc ?? 0);
    const originalDebit = Money.of(original.debit_func);
    const originalCredit = Money.of(original.credit_func);
    const isDebitLine = Money.isPositive(originalDebit);

    // Same side as the original line, and only that side.
    const amount = isDebitLine ? debit : credit;
    const otherSide = isDebitLine ? credit : debit;
    const originalAmount = isDebitLine ? originalDebit : originalCredit;
    const side = isDebitLine ? 'debit' : 'credit';

    if (!Money.isZero(otherSide)) {
      return { error: `Line ${request.lineId} is a ${side} line; give the amount to reverse as ${side}Func` };
    }
    if (!Money.isPositive(amount)) {
      return { error: `Line ${request.lineId}: amount to reverse must be greater than zero` };
    }
    if (Money.gt(amount, originalAmount)) {
      return {
        error: `Line ${request.lineId}: cannot reverse ${Money.toString(amount)}, the line is ${Money.toString(originalAmount)}`,
      };
    }

    // Exactly 1 when the whole line is reversed, so no rounding creeps in.
    const ratio = Money.eq(amount, originalAmount) ? Money.of(1) : Money.div(amount, originalAmount);
    lines.push(isDebitLine
      ? reversedLine(original, ratio, Money.ZERO, amount)
      : reversedLine(original, ratio, amount, Money.ZERO));
  }

  const totalDebit = Money.sum(lines.map((l) => l.debit_func));
  const totalCredit = Money.sum(lines.map((l) => l.credit_func));
  if (!Money.eq(totalDebit, totalCredit)) {
    return {
      error: `Partial reversal unbalanced: DR ${Money.toString(totalDebit)} ≠ CR ${Money.toString(totalCredit)}`,
    };
  }
  return { lines };
}

/**
 * A reversal line for `line` with the given functional debit and credit.
 * Transaction amounts and tax are the original's scaled by `ratio` (the share
 * of the line being reversed), with transaction debit and credit swapped.
 */
function reversedLine(line: OriginalLine, ratio: Money, debitFunc: Money, creditFunc: Money): ReversalLine {
  const tax = scaled(line.tax_amount_func, ratio, 4);
  const { id, debit_txn, credit_txn, description } = line;

  return {
    currency: line.currency,
    exchange_rate: line.exchange_rate,
    customer_id: line.customer_id,
    supplier_id: line.supplier_id,
    employee_id: line.employee_id,
    asset_id: line.asset_id,
    project_id: line.project_id,
    cost_center_id: line.cost_center_id,
    department_id: line.department_id,
    profit_center_id: line.profit_center_id,
    branch_id: line.branch_id,
    tax_code_id: line.tax_code_id,
    tax_classification: line.tax_classification,
    description_ar: line.description_ar,
    account_id: line.account_id,
    debit_txn: orNull(scaled(credit_txn, ratio, TXN_SCALE), TXN_SCALE),
    credit_txn: orNull(scaled(debit_txn, ratio, TXN_SCALE), TXN_SCALE),
    debit_func: Money.toString(debitFunc),
    credit_func: Money.toString(creditFunc),
    tax_amount_func: tax === null ? null : Money.isZero(tax) ? Money.toString(0) : Money.toString(Money.neg(tax)),
    description: `Reversal: ${description ?? ''}`,
    source_line_reference: id,
  };
}
