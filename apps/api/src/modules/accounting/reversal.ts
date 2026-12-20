import { Money, type MoneyInput } from '@impact-erp/domain';
import { refusal, type Refusal } from '../../utils/refusal.js';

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
  debitFunc?: number | string | undefined;
  creditFunc?: number | string | undefined;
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

const TXN_SCALE = 6;

/**
 * Sources of journals the reverse route takes: entered by hand, or FX revaluations
 * (no record keeps a balance behind either). A journal an invoice, receipt, payment,
 * stock movement, asset, depreciation run or payroll run posted is refused: reversing
 * it would leave that record standing with its ledger entry undone.
 */
export const REVERSIBLE_SOURCES: readonly string[] = ['MANUAL', 'FX_REVALUATION'];

/** Why a posted journal from `source` can't be reversed here, or null when it can. */
export function reversalSourceProblem(source: string): Refusal | null {
  if (REVERSIBLE_SOURCES.includes(source)) return null;
  if (source === 'REVERSAL') return refusal('reversal_of_reversal', "A reversal can't itself be reversed; post the entry again as a new journal");
  // The statements treat closing journals specially; a reversal of one would read as income and expenses.
  if (source === 'YEAR_END_CLOSE') {
    return refusal('reversal_of_year_end', "A year-end closing journal can't be reversed; post the adjustment and close the year again");
  }
  return refusal('reversal_of_document', `A ${source} journal was posted by its document and can't be reversed here: the document would still stand. Correct the document, or post an adjusting manual journal`, { source });
}

export const NOTHING_LEFT = 'Nothing left to reverse: the journal is fully reversed, or reversals of the rest are in progress';

/**
 * True when posted reversals (`postedReversed`: original line id -> amount)
 * cover every line of the original in full.
 */
export function isFullyReversed(
  originalLines: Array<{ id: string; debit_func: MoneyInput; credit_func: MoneyInput }>,
  postedReversed: ReadonlyMap<string, MoneyInput>
): boolean {
  return originalLines.every((line) => !Money.lt(Money.orZero(postedReversed.get(line.id)), lineAmount(line)));
} // journal_line.debit_txn / credit_txn are NUMERIC(19,6)

/** The original amount scaled by `ratio`, rounded to `scale` places; null stays null. */
function scaled(value: string | null, ratio: Money, scale: number): Money | null {
  if (value === null || value === undefined) return null;
  return Money.round(Money.mul(value, ratio), scale);
}

const orNull = (m: Money | null, scale: number) => (m === null || Money.isZero(m) ? null : Money.toString(m, scale));

/** The amount on a line, whichever side it is on. */
export const lineAmount = (line: { debit_func: MoneyInput; credit_func: MoneyInput }): Money =>
  Money.add(line.debit_func, line.credit_func);

/**
 * Build the lines of a reversal journal: each reversed line swaps the
 * original's debit and credit.
 *
 * `alreadyReversed` maps original line id -> amount already taken by other
 * reversals of this journal (posted or still in progress), so a line is never
 * reversed for more than it holds across several reversals.
 *
 * FULL and ADJUSTMENT reverse whatever is left of every line. PARTIAL reverses
 * only the requested lines, by the requested amounts, and is rejected unless
 * every request names a line of this journal once, stays on that line's side,
 * does not exceed what is left of it, and the result balances exactly.
 */
export function buildReversalLines(
  originalLines: OriginalLine[],
  reversalType: 'FULL' | 'PARTIAL' | 'ADJUSTMENT',
  requested: PartialLineRequest[] | undefined,
  alreadyReversed: ReadonlyMap<string, MoneyInput> = new Map()
): { lines: ReversalLine[] } | Refusal {
  if (originalLines.length === 0) return refusal('reversal_no_lines', 'Journal has no lines to reverse');
  const remaining = (line: OriginalLine) => Money.sub(lineAmount(line), Money.orZero(alreadyReversed.get(line.id)));

  if (reversalType !== 'PARTIAL') {
    if (requested && requested.length > 0) {
      return refusal('reversal_amounts_partial_only', `Line amounts are only accepted for a PARTIAL reversal, not ${reversalType}`);
    }
    const lines: ReversalLine[] = [];
    for (const line of originalLines) {
      const left = remaining(line);
      if (!Money.isPositive(left)) continue;
      const whole = lineAmount(line);
      const ratio = Money.eq(left, whole) ? Money.of(1) : Money.div(left, whole);
      // The original's debit becomes the reversal's credit and vice versa.
      lines.push(Money.isPositive(line.debit_func)
        ? reversedLine(line, ratio, Money.ZERO, left)
        : reversedLine(line, ratio, left, Money.ZERO));
    }
    if (lines.length === 0) return refusal('reversal_nothing_left', NOTHING_LEFT);
    return { lines };
  }

  if (!requested || requested.length === 0) {
    return refusal('reversal_partial_needs_lines', 'A PARTIAL reversal needs at least one line');
  }

  const byId = new Map(originalLines.map((line) => [line.id, line]));
  const seen = new Set<string>();
  const lines: ReversalLine[] = [];

  for (const request of requested) {
    const original = byId.get(request.lineId);
    if (!original) return refusal('reversal_line_not_in_journal', `Line ${request.lineId} is not part of this journal`, { lineId: request.lineId });
    if (seen.has(request.lineId)) return refusal('reversal_line_repeated', `Line ${request.lineId} is listed more than once`, { lineId: request.lineId });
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
    const left = remaining(original);
    const side = isDebitLine ? 'debit' : 'credit';

    if (!Money.isZero(otherSide)) {
      return refusal(`reversal_${side}_line`, `Line ${request.lineId} is a ${side} line; give the amount to reverse as ${side}Func`, { lineId: request.lineId });
    }
    if (!Money.isPositive(amount)) {
      return refusal('reversal_amount_positive', `Line ${request.lineId}: amount to reverse must be greater than zero`, { lineId: request.lineId });
    }
    if (Money.gt(amount, left)) {
      const amounts = { lineId: request.lineId, amount: Money.toString(amount), total: Money.toString(originalAmount) };
      return Money.eq(left, originalAmount)
        ? refusal('reversal_more_than_line', `Line ${request.lineId}: cannot reverse ${Money.toString(amount)}, the line is ${Money.toString(originalAmount)}`, amounts)
        : refusal('reversal_more_than_left',
          `Line ${request.lineId}: cannot reverse ${Money.toString(amount)}, only ${Money.toString(left)} of ${Money.toString(originalAmount)} is not already reversed`,
          { ...amounts, left: Money.toString(left) });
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
    return refusal('reversal_unbalanced', `Partial reversal unbalanced: DR ${Money.toString(totalDebit)} ≠ CR ${Money.toString(totalCredit)}`,
      { debit: Money.toString(totalDebit), credit: Money.toString(totalCredit) });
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
