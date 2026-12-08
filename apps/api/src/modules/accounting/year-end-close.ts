import { Money, type MoneyInput } from '@impact-erp/domain';

/** The journal source of closing journals; statements recognise it. */
export const YEAR_END_CLOSE_SOURCE = 'YEAR_END_CLOSE';

/** A revenue or expense account's posted totals for the fiscal year (pg NUMERIC strings). */
export interface ClosingBalanceRow {
  account_id: string;
  account_code: string;
  debit: MoneyInput;
  credit: MoneyInput;
}

export interface ClosingLine {
  accountId: string;
  debit: Money;
  credit: Money;
  description: string;
}

export interface ClosingEntry {
  lines: ClosingLine[];
  /** Credit - debit of the accounts closed: profit is positive, a loss negative. */
  netProfit: Money;
  accountsClosed: number;
}

/**
 * The closing journal of a fiscal year: one line per revenue or expense
 * account that still has a balance, taking it to zero, and one line to
 * retained earnings for the net profit (a credit) or loss (a debit).
 *
 * The rows include earlier closing journals of the same year, so closing
 * again after a late adjustment closes only what is left. Returns no lines
 * when every account is already at zero.
 */
export function buildClosingEntry(rows: ClosingBalanceRow[], retainedEarningsAccountId: string, label: string): ClosingEntry {
  const lines: ClosingLine[] = [];
  let netProfit: Money = Money.ZERO;

  for (const row of rows) {
    const balance = Money.sub(row.credit, row.debit);
    if (Money.isZero(balance)) continue;
    netProfit = Money.add(netProfit, balance);
    lines.push({
      accountId: row.account_id,
      // A credit balance is closed with a debit, and the other way round.
      debit: Money.isPositive(balance) ? balance : Money.ZERO,
      credit: Money.isNegative(balance) ? Money.neg(balance) : Money.ZERO,
      description: `${label}: close ${row.account_code}`,
    });
  }
  const accountsClosed = lines.length;

  if (!Money.isZero(netProfit)) {
    lines.push({
      accountId: retainedEarningsAccountId,
      debit: Money.isNegative(netProfit) ? Money.neg(netProfit) : Money.ZERO,
      credit: Money.isPositive(netProfit) ? netProfit : Money.ZERO,
      description: `${label}: ${Money.isNegative(netProfit) ? 'loss' : 'profit'} to retained earnings`,
    });
  }
  return { lines, netProfit, accountsClosed };
}
