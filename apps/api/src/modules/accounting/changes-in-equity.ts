import { Money, type MoneyInput } from '@impact-erp/domain';

/**
 * One equity, revenue or expense account's posted totals (pg NUMERIC strings).
 * before_net is credit - debit before the window. In the window, increases
 * and decreases are the gross credits and debits of journals that touch
 * something outside equity; transfer_net is credit - debit of journals that
 * move amounts between components: only equity lines, or a year-end close.
 */
export interface ChangesInEquityRow {
  account_id: string;
  account_code: string;
  account_name: string;
  account_type: string;
  before_net: MoneyInput;
  increases: MoneyInput;
  decreases: MoneyInput;
  transfer_net: MoneyInput;
}

export interface EquityMovements {
  opening: Money;
  profit: Money;
  /** Credits from outside equity: shares issued, contributions. */
  increases: Money;
  /** Debits from outside equity, negative: dividends, own shares bought back. */
  decreases: Money;
  /** Moves between equity components; they add up to zero across components. */
  transfers: Money;
  closing: Money;
}

export interface EquityComponent extends EquityMovements {
  /** Null for unclosed earnings, which is the revenue and expense accounts together. */
  accountId: string | null;
  accountCode: string | null;
  name: string;
}

export interface ChangesInEquity {
  components: EquityComponent[];
  total: EquityMovements;
}

export const UNCLOSED_EARNINGS = 'Unclosed earnings';

const zero = (): EquityMovements => ({
  opening: Money.ZERO, profit: Money.ZERO, increases: Money.ZERO, decreases: Money.ZERO, transfers: Money.ZERO, closing: Money.ZERO,
});
const isZero = (m: EquityMovements) =>
  [m.opening, m.profit, m.increases, m.decreases, m.transfers, m.closing].every((x) => Money.isZero(x));

/**
 * Build the statement of changes in equity (IAS 1.106): for each equity
 * account, and for earnings not yet closed to equity, the opening balance,
 * the movements of the window, and the closing balance.
 *
 * Unclosed earnings are all revenue and expense accounts: opening is the
 * profit posted before the window and not yet closed, profit the window's net
 * profit. A year-end close shows as a transfer out of unclosed earnings into
 * retained earnings (its journal counts as a transfer, so transfer_net
 * carries it).
 *
 * The total closing equals the balance sheet's equity at the window end, and
 * the total profit equals the P&L's net profit for the window. Components
 * with no balance and no movement are left out.
 */
export function buildChangesInEquity(rows: ChangesInEquityRow[]): ChangesInEquity {
  const components: EquityComponent[] = [];
  const earnings = zero();

  for (const row of rows) {
    if (row.account_type === 'REVENUE' || row.account_type === 'EXPENSE') {
      earnings.opening = Money.add(earnings.opening, row.before_net);
      earnings.profit = Money.add(earnings.profit, Money.sub(row.increases, row.decreases));
      // A year-end close moves profit out of unclosed earnings into retained earnings.
      earnings.transfers = Money.add(earnings.transfers, row.transfer_net);
      continue;
    }
    if (row.account_type !== 'EQUITY') continue;
    const m: EquityMovements = {
      opening: Money.of(row.before_net),
      profit: Money.ZERO,
      increases: Money.of(row.increases),
      decreases: Money.neg(row.decreases),
      transfers: Money.of(row.transfer_net),
      closing: Money.ZERO,
    };
    m.closing = Money.sum([m.opening, m.increases, m.decreases, m.transfers]);
    if (!isZero(m)) components.push({ accountId: row.account_id, accountCode: row.account_code, name: row.account_name, ...m });
  }

  earnings.closing = Money.sum([earnings.opening, earnings.profit, earnings.transfers]);
  if (!isZero(earnings)) components.push({ accountId: null, accountCode: null, name: UNCLOSED_EARNINGS, ...earnings });

  const sumOf = (k: keyof EquityMovements) => Money.sum(components.map((c) => c[k]));
  return {
    components,
    total: {
      opening: sumOf('opening'),
      profit: sumOf('profit'),
      increases: sumOf('increases'),
      decreases: sumOf('decreases'),
      transfers: sumOf('transfers'),
      closing: sumOf('closing'),
    },
  };
}
