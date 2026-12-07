import { Money, type MoneyInput } from '@impact-erp/domain';

export const INCOME_CLASSIFICATIONS = ['REVENUE', 'OTHER_INCOME', 'FINANCE_INCOME'] as const;
export const EXPENSE_CLASSIFICATIONS = [
  'COST_OF_SALES', 'DISTRIBUTION', 'ADMINISTRATIVE', 'OTHER_EXPENSES', 'FINANCE_COSTS', 'INCOME_TAX',
] as const;
export const OCI_CLASSIFICATIONS = ['NOT_RECLASSIFIED', 'MAY_BE_RECLASSIFIED'] as const;
export type OciClassification = (typeof OCI_CLASSIFICATIONS)[number];

/** Whether an OCI classification fits an account type (null always does): equity reserves only. */
export function ociClassificationFits(accountType: string, classification: string | null | undefined): boolean {
  return classification == null || (accountType === 'EQUITY' && (OCI_CLASSIFICATIONS as readonly string[]).includes(classification));
}

export type PlClassification = (typeof INCOME_CLASSIFICATIONS)[number] | (typeof EXPENSE_CLASSIFICATIONS)[number];

/** Whether a P&L classification fits an account type (null always does). */
export function plClassificationFits(accountType: string, classification: string | null | undefined): boolean {
  if (classification == null) return true;
  if (accountType === 'REVENUE') return (INCOME_CLASSIFICATIONS as readonly string[]).includes(classification);
  if (accountType === 'EXPENSE') return (EXPENSE_CLASSIFICATIONS as readonly string[]).includes(classification);
  return false;
}

/** Posted debits and credits of one account inside the report window (pg NUMERIC strings). */
export interface ProfitAndLossRow {
  account_id: string;
  account_code: string;
  account_name: string;
  account_type: 'REVENUE' | 'EXPENSE' | string;
  pl_classification?: PlClassification | string | null;
  /** On an equity reserve: its movements (from journals that touch anything outside equity) are OCI. */
  oci_classification?: OciClassification | string | null;
  debit: MoneyInput;
  credit: MoneyInput;
}

export interface ProfitAndLossLine {
  accountId: string;
  accountCode: string;
  accountName: string;
  amount: Money;
}

export interface ProfitAndLossSection {
  accounts: ProfitAndLossLine[];
  total: Money;
}

/**
 * IAS 1 "by function" layout. Income sections are positive for income,
 * expense sections positive for expenses; the profit lines are running
 * results, negative for a loss.
 */
export interface ProfitAndLoss {
  revenue: ProfitAndLossSection;
  costOfSales: ProfitAndLossSection;
  grossProfit: Money;
  otherIncome: ProfitAndLossSection;
  distributionCosts: ProfitAndLossSection;
  administrativeExpenses: ProfitAndLossSection;
  otherExpenses: ProfitAndLossSection;
  /** Expense accounts with no classification yet, counted as operating. */
  unclassifiedExpenses: ProfitAndLossSection;
  operatingProfit: Money;
  financeIncome: ProfitAndLossSection;
  financeCosts: ProfitAndLossSection;
  profitBeforeTax: Money;
  incomeTax: ProfitAndLossSection;
  netProfit: Money;
  /** IAS 1.82A: OCI grouped by whether it will be reclassified to profit or loss. */
  otherComprehensiveIncome: {
    notReclassified: ProfitAndLossSection;
    mayBeReclassified: ProfitAndLossSection;
    total: Money;
  };
  /** netProfit + otherComprehensiveIncome.total */
  totalComprehensiveIncome: Money;
}

type SectionKey =
  | 'revenue' | 'costOfSales' | 'otherIncome' | 'distributionCosts' | 'administrativeExpenses'
  | 'otherExpenses' | 'unclassifiedExpenses' | 'financeIncome' | 'financeCosts' | 'incomeTax'
  | 'ociNotReclassified' | 'ociMayBeReclassified';

const SECTION: Record<PlClassification, SectionKey> = {
  REVENUE: 'revenue',
  OTHER_INCOME: 'otherIncome',
  FINANCE_INCOME: 'financeIncome',
  COST_OF_SALES: 'costOfSales',
  DISTRIBUTION: 'distributionCosts',
  ADMINISTRATIVE: 'administrativeExpenses',
  OTHER_EXPENSES: 'otherExpenses',
  FINANCE_COSTS: 'financeCosts',
  INCOME_TAX: 'incomeTax',
};

/** Where an account goes; null when it is not a P&L account. */
function sectionOf(row: ProfitAndLossRow): SectionKey | null {
  const fits = plClassificationFits(row.account_type, row.pl_classification);
  if (row.account_type === 'REVENUE') return fits && row.pl_classification ? SECTION[row.pl_classification as PlClassification] : 'revenue';
  if (row.account_type === 'EXPENSE') return fits && row.pl_classification ? SECTION[row.pl_classification as PlClassification] : 'unclassifiedExpenses';
  if (row.account_type === 'EQUITY' && ociClassificationFits(row.account_type, row.oci_classification)) {
    if (row.oci_classification === 'NOT_RECLASSIFIED') return 'ociNotReclassified';
    if (row.oci_classification === 'MAY_BE_RECLASSIFIED') return 'ociMayBeReclassified';
  }
  return null;
}

/**
 * Build a profit and loss statement from the posted movements of the window.
 *
 * Income is credit - debit and expenses debit - credit, so an account on the
 * other side (sales returns booked to revenue, an expense refund) shows as a
 * negative amount in its section instead of being dropped. Accounts whose
 * movements net to zero are left out. Other balance sheet accounts are ignored.
 *
 * Revenue accounts without a classification count as revenue; expense
 * accounts without one go to unclassifiedExpenses, inside operating profit.
 * The subtotals are:
 *   grossProfit      = revenue - costOfSales
 *   operatingProfit  = grossProfit + otherIncome - distribution - administrative - other - unclassified
 *   profitBeforeTax  = operatingProfit + financeIncome - financeCosts
 *   netProfit        = profitBeforeTax - incomeTax
 *
 * netProfit for a window equals the change in the balance sheet's unclosed
 * earnings over the same dates, whatever the classification.
 *
 * Other comprehensive income is the movement (credit - debit) of equity
 * reserves with an OCI classification; the caller passes only movements from
 * journals that touch something outside equity, so transfers between equity
 * components are not OCI. totalComprehensiveIncome = netProfit + OCI.
 */
export function buildProfitAndLoss(rows: ProfitAndLossRow[]): ProfitAndLoss {
  const lines: Record<SectionKey, ProfitAndLossLine[]> = {
    revenue: [], costOfSales: [], otherIncome: [], distributionCosts: [], administrativeExpenses: [],
    otherExpenses: [], unclassifiedExpenses: [], financeIncome: [], financeCosts: [], incomeTax: [],
    ociNotReclassified: [], ociMayBeReclassified: [],
  };

  for (const row of rows) {
    const key = sectionOf(row);
    if (!key) continue;
    const debitBalance = Money.sub(row.debit, row.credit);
    // Income and OCI are credit - debit; expenses debit - credit.
    const amount = row.account_type === 'EXPENSE' ? debitBalance : Money.neg(debitBalance);
    if (Money.isZero(amount)) continue;
    lines[key].push({ accountId: row.account_id, accountCode: row.account_code, accountName: row.account_name, amount });
  }

  const s = Object.fromEntries(
    Object.entries(lines).map(([k, l]) => [k, { accounts: l, total: Money.sum(l.map((x) => x.amount)) }])
  ) as Record<SectionKey, ProfitAndLossSection>;

  const grossProfit = Money.sub(s.revenue.total, s.costOfSales.total);
  const operatingProfit = Money.sub(
    Money.add(grossProfit, s.otherIncome.total),
    Money.sum([s.distributionCosts.total, s.administrativeExpenses.total, s.otherExpenses.total, s.unclassifiedExpenses.total])
  );
  const profitBeforeTax = Money.sub(Money.add(operatingProfit, s.financeIncome.total), s.financeCosts.total);
  const netProfit = Money.sub(profitBeforeTax, s.incomeTax.total);
  const ociTotal = Money.add(s.ociNotReclassified.total, s.ociMayBeReclassified.total);

  return {
    revenue: s.revenue,
    costOfSales: s.costOfSales,
    grossProfit,
    otherIncome: s.otherIncome,
    distributionCosts: s.distributionCosts,
    administrativeExpenses: s.administrativeExpenses,
    otherExpenses: s.otherExpenses,
    unclassifiedExpenses: s.unclassifiedExpenses,
    operatingProfit,
    financeIncome: s.financeIncome,
    financeCosts: s.financeCosts,
    profitBeforeTax,
    incomeTax: s.incomeTax,
    netProfit,
    otherComprehensiveIncome: {
      notReclassified: s.ociNotReclassified,
      mayBeReclassified: s.ociMayBeReclassified,
      total: ociTotal,
    },
    totalComprehensiveIncome: Money.add(netProfit, ociTotal),
  };
}
