import { Money, type MoneyInput } from '@impact-erp/domain';

/**
 * Posted totals for one account (pg NUMERIC strings): everything before the
 * report window, and the movements inside it.
 */
export interface TrialBalanceRow {
  account_id: string;
  account_code: string;
  account_name_en: string;
  account_name_ar: string;
  account_type: string;
  before_debit: MoneyInput;
  before_credit: MoneyInput;
  period_debit: MoneyInput;
  period_credit: MoneyInput;
}

export interface TrialBalanceLine {
  accountId: string;
  accountCode: string;
  accountNameEn: string;
  accountNameAr: string;
  accountType: string;
  openingDebit: Money;
  openingCredit: Money;
  periodDebit: Money;
  periodCredit: Money;
  closingDebit: Money;
  closingCredit: Money;
}

export interface TrialBalance {
  accounts: TrialBalanceLine[];
  totals: {
    totalOpeningDebit: Money;
    totalOpeningCredit: Money;
    totalPeriodDebit: Money;
    totalPeriodCredit: Money;
    totalClosingDebit: Money;
    totalClosingCredit: Money;
  };
}

/** A net balance in the debit or the credit column (the other is zero). */
function split(net: Money): { debit: Money; credit: Money } {
  return Money.isNegative(net) ? { debit: Money.ZERO, credit: Money.neg(net) } : { debit: net, credit: Money.ZERO };
}

/**
 * Opening and closing are net balances, each in one column: opening is
 * everything posted before the window, closing is opening plus the window's
 * movements. Period debits and credits are the gross movements. When the
 * books balance, each pair of totals is equal.
 *
 * Accounts with no opening balance and no movements are left out unless
 * includeZeroBalances is set. An account whose movements cancel out (closing
 * zero) is kept, since it had activity in the window.
 */
export function buildTrialBalance(rows: TrialBalanceRow[], includeZeroBalances = false): TrialBalance {
  const accounts: TrialBalanceLine[] = [];
  for (const row of rows) {
    const openingNet = Money.sub(row.before_debit, row.before_credit);
    const periodDebit = Money.of(row.period_debit);
    const periodCredit = Money.of(row.period_credit);
    const closingNet = Money.add(openingNet, Money.sub(periodDebit, periodCredit));

    const idle = Money.isZero(openingNet) && Money.isZero(periodDebit) && Money.isZero(periodCredit);
    if (idle && !includeZeroBalances) continue;

    const opening = split(openingNet);
    const closing = split(closingNet);
    accounts.push({
      accountId: row.account_id,
      accountCode: row.account_code,
      accountNameEn: row.account_name_en,
      accountNameAr: row.account_name_ar,
      accountType: row.account_type,
      openingDebit: opening.debit,
      openingCredit: opening.credit,
      periodDebit,
      periodCredit,
      closingDebit: closing.debit,
      closingCredit: closing.credit,
    });
  }

  const sum = (pick: (l: TrialBalanceLine) => Money) => Money.sum(accounts.map(pick));
  return {
    accounts,
    totals: {
      totalOpeningDebit: sum((l) => l.openingDebit),
      totalOpeningCredit: sum((l) => l.openingCredit),
      totalPeriodDebit: sum((l) => l.periodDebit),
      totalPeriodCredit: sum((l) => l.periodCredit),
      totalClosingDebit: sum((l) => l.closingDebit),
      totalClosingCredit: sum((l) => l.closingCredit),
    },
  };
}
