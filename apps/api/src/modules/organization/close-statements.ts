import { balanceSheetBody, profitAndLossBody, type Query } from '../accounting/statements.js';

/**
 * For the period close: what the financial statement preview found. The
 * balance sheet at the period's end (it must balance), the profit for the
 * period, and the accounts the statements cannot place yet: assets and
 * liabilities with no current / non-current classification, expenses with no
 * function on the P&L. The statements are built the same way as the reports.
 */

export type StatementFacts = {
  /** Balance sheet at the period's end, in the functional currency. */
  assets: string;
  liabilitiesAndEquity: string;
  difference: string;
  balanced: boolean;
  /** The period's net profit (negative: a loss). */
  netProfit: string;
  /** Asset and liability accounts with a balance but no current / non-current classification. */
  unclassifiedBalanceSheet: string[];
  /** Expense accounts with movements in the period but no P&L function. */
  unclassifiedExpenses: string[];
};

export async function statementFacts(db: { query: Query }, entityId: string, startDate: string, endDate: string): Promise<StatementFacts> {
  const q: Query = (sql, params) => db.query(sql, params);
  const [sheet, pl] = await Promise.all([
    balanceSheetBody(q, entityId, endDate),
    profitAndLossBody(q, entityId, startDate, endDate),
  ]);
  const codes = (accounts: Array<{ accountCode: string }>) => accounts.map((a) => a.accountCode);
  return {
    assets: sheet.assets.total,
    liabilitiesAndEquity: sheet.totalLiabilitiesAndEquity,
    difference: sheet.difference,
    balanced: sheet.balanced,
    netProfit: pl.netProfit,
    unclassifiedBalanceSheet: [...codes(sheet.assets.unclassified.accounts), ...codes(sheet.liabilities.unclassified.accounts)].sort(),
    unclassifiedExpenses: codes(pl.unclassifiedExpenses.accounts),
  };
}
