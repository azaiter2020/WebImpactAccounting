import { Money, type MoneyInput } from '@impact-erp/domain';

/** Posted debits and credits of one account up to the report date (pg NUMERIC strings). */
export interface AccountBalanceRow {
  account_code: string;
  account_name: string;
  account_type: 'ASSET' | 'LIABILITY' | 'EQUITY' | 'REVENUE' | 'EXPENSE' | string;
  /** CURRENT or NON_CURRENT on assets and liabilities; null when not classified. */
  balance_sheet_classification?: 'CURRENT' | 'NON_CURRENT' | string | null;
  debit: MoneyInput;
  credit: MoneyInput;
}

export interface StatementLine {
  accountCode: string;
  accountName: string;
  amount: Money;
}

export interface StatementGroup {
  accounts: StatementLine[];
  total: Money;
}

/** Assets or liabilities, split by current / non-current classification. */
export interface ClassifiedSection {
  current: StatementGroup;
  nonCurrent: StatementGroup;
  /** Accounts with no classification yet; empty once the chart is fully classified. */
  unclassified: StatementGroup;
  total: Money;
}

export interface BalanceSheet {
  assets: ClassifiedSection;
  liabilities: ClassifiedSection;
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
 *
 * Assets and liabilities are grouped as current or non-current by each
 * account's classification (IAS 1). Accounts not classified yet go in an
 * `unclassified` group so the totals, and the identity, are unaffected.
 */
export function buildBalanceSheet(rows: AccountBalanceRow[]): BalanceSheet {
  const assets = new SectionBuilder();
  const liabilities = new SectionBuilder();
  const equity: StatementLine[] = [];
  let currentEarnings: Money = Money.ZERO;

  for (const row of rows) {
    const debitBalance = Money.sub(row.debit, row.credit);
    const creditBalance = Money.neg(debitBalance);
    const line = (amount: Money) => ({ accountCode: row.account_code, accountName: row.account_name, amount });

    switch (row.account_type) {
      case 'ASSET':
        if (!Money.isZero(debitBalance)) assets.add(row.balance_sheet_classification, line(debitBalance));
        break;
      case 'LIABILITY':
        if (!Money.isZero(creditBalance)) liabilities.add(row.balance_sheet_classification, line(creditBalance));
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
  const assetsSection = assets.build();
  const liabilitiesSection = liabilities.build();
  const assetsTotal = assetsSection.total;
  const liabilitiesTotal = liabilitiesSection.total;
  const equityTotal = Money.add(total(equity), currentEarnings);
  const totalLiabilitiesAndEquity = Money.add(liabilitiesTotal, equityTotal);
  const difference = Money.sub(assetsTotal, totalLiabilitiesAndEquity);

  return {
    assets: assetsSection,
    liabilities: liabilitiesSection,
    equity: { accounts: equity, currentEarnings, total: equityTotal },
    totalLiabilitiesAndEquity,
    difference,
    balanced: Money.isZero(difference),
  };
}

const groupTotal = (lines: StatementLine[]): StatementGroup => ({ accounts: lines, total: Money.sum(lines.map((l) => l.amount)) });

class SectionBuilder {
  private readonly current: StatementLine[] = [];
  private readonly nonCurrent: StatementLine[] = [];
  private readonly unclassified: StatementLine[] = [];

  add(classification: string | null | undefined, line: StatementLine): void {
    if (classification === 'CURRENT') this.current.push(line);
    else if (classification === 'NON_CURRENT') this.nonCurrent.push(line);
    else this.unclassified.push(line);
  }

  build(): ClassifiedSection {
    const current = groupTotal(this.current);
    const nonCurrent = groupTotal(this.nonCurrent);
    const unclassified = groupTotal(this.unclassified);
    return { current, nonCurrent, unclassified, total: Money.sum([current.total, nonCurrent.total, unclassified.total]) };
  }
}
