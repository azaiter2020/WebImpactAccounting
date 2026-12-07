import { Money, type MoneyInput } from '@impact-erp/domain';

/** Posted debits and credits of one account up to the report date (pg NUMERIC strings). */
export interface AccountBalanceRow {
  account_code: string;
  account_name: string;
  account_type: 'ASSET' | 'LIABILITY' | 'EQUITY' | 'REVENUE' | 'EXPENSE' | string;
  debit: MoneyInput;
  credit: MoneyInput;
}

export interface StatementLine {
  accountCode: string;
  accountName: string;
  amount: Money;
}

export interface BalanceSheet {
  assets: { accounts: StatementLine[]; total: Money };
  liabilities: { accounts: StatementLine[]; total: Money };
  equity: { accounts: StatementLine[]; currentEarnings: Money; total: Money };
  totalLiabilitiesAndEquity: Money;
  /** assets.total - totalLiabilitiesAndEquity; zero when the books balance. */
  difference: Money;
  balanced: boolean;
}

/**
 * Build a balance sheet from posted account balances.
 *
 * Assets = Liabilities + Equity, where equity includes earnings not yet
 * closed to equity (revenue - expenses posted up to the report date). Every
 * posted journal balances, so the identity holds whenever every account has
 * one of the five types; a difference means unbalanced or unclassified data.
 *
 * Amounts are signed by the section's normal side: assets are debit - credit,
 * liabilities and equity credit - debit. An account on the other side (for
 * example accumulated depreciation, a contra asset with a credit balance)
 * shows as a negative amount in its section instead of being dropped.
 * Accounts with a zero balance are left out.
 */
export function buildBalanceSheet(rows: AccountBalanceRow[]): BalanceSheet {
  const assets: StatementLine[] = [];
  const liabilities: StatementLine[] = [];
  const equity: StatementLine[] = [];
  let currentEarnings: Money = Money.ZERO;

  for (const row of rows) {
    const debitBalance = Money.sub(row.debit, row.credit);
    const creditBalance = Money.neg(debitBalance);
    const line = (amount: Money) => ({ accountCode: row.account_code, accountName: row.account_name, amount });

    switch (row.account_type) {
      case 'ASSET':
        if (!Money.isZero(debitBalance)) assets.push(line(debitBalance));
        break;
      case 'LIABILITY':
        if (!Money.isZero(creditBalance)) liabilities.push(line(creditBalance));
        break;
      case 'EQUITY':
        if (!Money.isZero(creditBalance)) equity.push(line(creditBalance));
        break;
      case 'REVENUE':
      case 'EXPENSE':
        currentEarnings = Money.add(currentEarnings, creditBalance);
        break;
      default:
        // Not on the statement; its balance shows up as a difference.
        break;
    }
  }

  const total = (lines: StatementLine[]) => Money.sum(lines.map((l) => l.amount));
  const assetsTotal = total(assets);
  const liabilitiesTotal = total(liabilities);
  const equityTotal = Money.add(total(equity), currentEarnings);
  const totalLiabilitiesAndEquity = Money.add(liabilitiesTotal, equityTotal);
  const difference = Money.sub(assetsTotal, totalLiabilitiesAndEquity);

  return {
    assets: { accounts: assets, total: assetsTotal },
    liabilities: { accounts: liabilities, total: liabilitiesTotal },
    equity: { accounts: equity, currentEarnings, total: equityTotal },
    totalLiabilitiesAndEquity,
    difference,
    balanced: Money.isZero(difference),
  };
}
