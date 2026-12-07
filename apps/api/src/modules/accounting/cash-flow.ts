import { Money, type MoneyInput } from '@impact-erp/domain';

export const CASH_FLOW_CLASSIFICATIONS = ['CASH', 'OPERATING', 'INVESTING', 'FINANCING'] as const;
export type CashFlowClassification = (typeof CASH_FLOW_CLASSIFICATIONS)[number];

/** Whether a cash flow classification fits an account type (null always does). */
export function cashFlowClassificationFits(accountType: string, classification: string | null | undefined): boolean {
  if (classification == null) return true;
  if (classification === 'CASH') return accountType === 'ASSET';
  return (CASH_FLOW_CLASSIFICATIONS as readonly string[]).includes(classification);
}

/**
 * One account's posted totals (pg NUMERIC strings): before the window, and
 * inside it.
 */
export interface CashFlowRow {
  account_id: string;
  account_code: string;
  account_name: string;
  account_type: string;
  cash_flow_classification?: CashFlowClassification | string | null;
  before_debit: MoneyInput;
  before_credit: MoneyInput;
  period_debit: MoneyInput;
  period_credit: MoneyInput;
}

export interface CashFlowLine {
  accountId: string;
  accountCode: string;
  accountName: string;
  /** Cash effect: positive is cash in, negative cash out. */
  amount: Money;
}

export interface CashFlowSection {
  accounts: CashFlowLine[];
  total: Money;
}

export interface CashFlowStatement {
  operating: {
    netProfit: Money;
    /** Income and expenses that belong to investing or financing, taken out of operating. */
    reclassified: CashFlowLine[];
    /** Movements of operating balance sheet accounts: working capital, non-cash items. */
    changes: CashFlowLine[];
    total: Money;
  };
  investing: CashFlowSection;
  financing: CashFlowSection;
  /** Balance sheet accounts with no cash flow classification yet. */
  unclassified: CashFlowSection;
  netChange: Money;
  openingCash: Money;
  closingCash: Money;
  /** closingCash - openingCash - netChange; zero when the books balance. */
  difference: Money;
  balanced: boolean;
}

const PROFIT_TYPES = ['REVENUE', 'EXPENSE'];

/**
 * Build a cash flow statement by the indirect method (IAS 7.18(b)).
 *
 * Every journal balances, so the change in cash accounts equals minus the
 * debit movement of every other account. Each account's cash effect is its
 * credit - debit inside the window, grouped by the account's classification:
 *
 * - operating: net profit (all revenue and expense accounts), minus income
 *   and expenses classified investing or financing (a gain on disposal, say),
 *   plus the movements of balance sheet accounts classified operating
 *   (receivables, payables, inventory, accumulated depreciation...);
 * - investing / financing: balance sheet accounts with that classification,
 *   plus the income and expenses taken out of operating;
 * - unclassified: balance sheet accounts with no classification, so the
 *   statement still adds up.
 *
 * openingCash and closingCash are the balances of CASH accounts before and
 * at the end of the window. Accounts with no effect are left out.
 */
export function buildCashFlow(rows: CashFlowRow[]): CashFlowStatement {
  let netProfit: Money = Money.ZERO;
  let openingCash: Money = Money.ZERO;
  let closingCash: Money = Money.ZERO;
  const reclassified: CashFlowLine[] = [];
  const changes: CashFlowLine[] = [];
  const investing: CashFlowLine[] = [];
  const financing: CashFlowLine[] = [];
  const unclassified: CashFlowLine[] = [];

  for (const row of rows) {
    const before = Money.sub(row.before_debit, row.before_credit);
    const movement = Money.sub(row.period_debit, row.period_credit);
    const effect = Money.neg(movement);
    const classification = cashFlowClassificationFits(row.account_type, row.cash_flow_classification)
      ? row.cash_flow_classification ?? null
      : null;

    if (classification === 'CASH') {
      openingCash = Money.add(openingCash, before);
      closingCash = Money.add(closingCash, Money.add(before, movement));
      continue;
    }
    if (Money.isZero(effect)) continue;
    const line = (amount: Money) => ({ accountId: row.account_id, accountCode: row.account_code, accountName: row.account_name, amount });

    if (PROFIT_TYPES.includes(row.account_type)) {
      netProfit = Money.add(netProfit, effect);
      if (classification === 'INVESTING' || classification === 'FINANCING') {
        reclassified.push(line(Money.neg(effect)));
        (classification === 'INVESTING' ? investing : financing).push(line(effect));
      }
      continue;
    }
    switch (classification) {
      case 'OPERATING': changes.push(line(effect)); break;
      case 'INVESTING': investing.push(line(effect)); break;
      case 'FINANCING': financing.push(line(effect)); break;
      default: unclassified.push(line(effect));
    }
  }

  const sum = (lines: CashFlowLine[]) => Money.sum(lines.map((l) => l.amount));
  const section = (lines: CashFlowLine[]): CashFlowSection => ({ accounts: lines, total: sum(lines) });
  const operatingTotal = Money.sum([netProfit, sum(reclassified), sum(changes)]);
  const inv = section(investing);
  const fin = section(financing);
  const unc = section(unclassified);
  const netChange = Money.sum([operatingTotal, inv.total, fin.total, unc.total]);
  const difference = Money.sub(Money.sub(closingCash, openingCash), netChange);

  return {
    operating: { netProfit, reclassified, changes, total: operatingTotal },
    investing: inv,
    financing: fin,
    unclassified: unc,
    netChange,
    openingCash,
    closingCash,
    difference,
    balanced: Money.isZero(difference),
  };
}
