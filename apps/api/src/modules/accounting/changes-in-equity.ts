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
  /** Set on equity reserves that hold other comprehensive income. */
  oci_classification?: string | null;
  before_net: MoneyInput;
  increases: MoneyInput;
  decreases: MoneyInput;
  transfer_net: MoneyInput;
}

export interface EquityMovements {
  opening: Money;
  profit: Money;
  /** Movements of OCI reserves from outside equity (net, after any tax booked to the reserve). */
  otherComprehensiveIncome: Money;
  /** profit + otherComprehensiveIncome */
  comprehensiveIncome: Money;
  /** Transactions with owners: credits from outside equity, such as shares issued. */
  contributions: Money;
  /** Transactions with owners: debits from outside equity, negative, such as dividends or own shares bought back. */
  distributions: Money;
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

const KEYS = ['opening', 'profit', 'otherComprehensiveIncome', 'comprehensiveIncome', 'contributions', 'distributions', 'transfers', 'closing'] as const;

const zero = (): EquityMovements => Object.fromEntries(KEYS.map((k) => [k, Money.ZERO])) as unknown as EquityMovements;
const isZero = (m: EquityMovements) => KEYS.every((k) => Money.isZero(m[k]));
const finish = (m: EquityMovements): EquityMovements => {
  m.comprehensiveIncome = Money.add(m.profit, m.otherComprehensiveIncome);
  m.closing = Money.sum([m.opening, m.comprehensiveIncome, m.contributions, m.distributions, m.transfers]);
  return m;
};

/**
 * Build the statement of changes in equity (IAS 1.106): for each equity
 * account, and for earnings not yet closed to equity, the opening balance,
 * total comprehensive income (profit and OCI), transactions with owners,
 * transfers between components, and the closing balance.
 *
 * Unclosed earnings are all revenue and expense accounts: opening is the
 * profit posted before the window and not yet closed, profit the window's net
 * profit. A year-end close shows as a transfer out of unclosed earnings into
 * retained earnings (its journal counts as a transfer, so transfer_net
 * carries it).
 *
 * An equity account with an OCI classification is an OCI reserve: its
 * movements from outside equity are other comprehensive income. Every other
 * equity account's movements from outside equity are transactions with owners.
 *
 * The total closing equals the balance sheet's equity at the window end, the
 * total profit the P&L's net profit, and the total OCI the P&L's other
 * comprehensive income. Components with no balance and no movement are left
 * out.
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
    const m = zero();
    m.opening = Money.of(row.before_net);
    m.transfers = Money.of(row.transfer_net);
    if (row.oci_classification) {
      m.otherComprehensiveIncome = Money.sub(row.increases, row.decreases);
    } else {
      m.contributions = Money.of(row.increases);
      m.distributions = Money.neg(row.decreases);
    }
    finish(m);
    if (!isZero(m)) components.push({ accountId: row.account_id, accountCode: row.account_code, name: row.account_name, ...m });
  }

  finish(earnings);
  if (!isZero(earnings)) components.push({ accountId: null, accountCode: null, name: UNCLOSED_EARNINGS, ...earnings });

  const total = Object.fromEntries(KEYS.map((k) => [k, Money.sum(components.map((c) => c[k]))])) as unknown as EquityMovements;
  return { components, total };
}
