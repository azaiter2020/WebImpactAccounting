import { Money, type MoneyInput } from '@impact-erp/domain';

/** Posted debits and credits of one account inside the report window (pg NUMERIC strings). */
export interface ProfitAndLossRow {
  account_id: string;
  account_code: string;
  account_name: string;
  account_type: 'REVENUE' | 'EXPENSE' | string;
  debit: MoneyInput;
  credit: MoneyInput;
}

export interface ProfitAndLossLine {
  accountId: string;
  accountCode: string;
  accountName: string;
  amount: Money;
}

export interface ProfitAndLoss {
  revenue: { accounts: ProfitAndLossLine[]; total: Money };
  expenses: { accounts: ProfitAndLossLine[]; total: Money };
  /** revenue.total - expenses.total; negative for a loss. */
  netProfit: Money;
}

/**
 * Build a profit and loss statement from the posted movements of the window.
 *
 * Revenue is credit - debit and expenses debit - credit, so an account on the
 * other side (sales returns booked to revenue, an expense refund) shows as a
 * negative amount in its section instead of being dropped. Accounts whose
 * movements net to zero are left out. Other account types are ignored: their
 * movements are balance sheet items.
 *
 * netProfit for a window equals the change in the balance sheet's unclosed
 * earnings over the same dates.
 */
export function buildProfitAndLoss(rows: ProfitAndLossRow[]): ProfitAndLoss {
  const revenue: ProfitAndLossLine[] = [];
  const expenses: ProfitAndLossLine[] = [];

  for (const row of rows) {
    const debitBalance = Money.sub(row.debit, row.credit);
    const line = (amount: Money) => ({ accountId: row.account_id, accountCode: row.account_code, accountName: row.account_name, amount });
    if (row.account_type === 'REVENUE') {
      const amount = Money.neg(debitBalance);
      if (!Money.isZero(amount)) revenue.push(line(amount));
    } else if (row.account_type === 'EXPENSE') {
      if (!Money.isZero(debitBalance)) expenses.push(line(debitBalance));
    }
  }

  const total = (lines: ProfitAndLossLine[]) => Money.sum(lines.map((l) => l.amount));
  const revenueTotal = total(revenue);
  const expensesTotal = total(expenses);
  return {
    revenue: { accounts: revenue, total: revenueTotal },
    expenses: { accounts: expenses, total: expensesTotal },
    netProfit: Money.sub(revenueTotal, expensesTotal),
  };
}
