import { Money, type MoneyInput } from '@impact-erp/domain';
import type { PostingLine } from '../ar-ap-cash/document-posting.js';

/**
 * Payroll's journals and its reconciliation to the ledger (migration
 * 20261214120000).
 *
 * A run posts, in one journal with the run:
 *
 *   Dr wages expense                    gross pay
 *   Dr employer contributions expense   employer contributions
 *     Cr net pay payable                  gross less employee deductions
 *     Cr employee deductions payable      employee deductions
 *     Cr employer contributions payable   employer contributions
 *
 * Paying a run's net pay posts Dr net pay payable, Cr the account paid from.
 * Deductions and contributions are paid over to the authorities outside
 * payroll (a supplier invoice, a manual journal): the reconciliation lists
 * those entries, which is what explains those liabilities going down.
 */

export type PayrollAccounts = {
  wagesExpenseAccountId: string;
  employerCostExpenseAccountId: string;
  netPayAccountId: string;
  deductionsAccountId: string;
  contributionsAccountId: string;
};

/** Each payroll account, the account type it must be. */
export const PAYROLL_ACCOUNTS = [
  { field: 'wagesExpenseAccountId', column: 'wages_expense_account_id', label: 'wages expense', role: 'wages_expense', type: 'EXPENSE' },
  { field: 'employerCostExpenseAccountId', column: 'employer_cost_expense_account_id', label: 'employer contributions expense', role: 'employer_cost_expense', type: 'EXPENSE' },
  { field: 'netPayAccountId', column: 'net_pay_account_id', label: 'net pay payable', role: 'net_pay', type: 'LIABILITY' },
  { field: 'deductionsAccountId', column: 'deductions_account_id', label: 'employee deductions payable', role: 'deductions_payable', type: 'LIABILITY' },
  { field: 'contributionsAccountId', column: 'contributions_account_id', label: 'employer contributions payable', role: 'contributions_payable', type: 'LIABILITY' },
] as const;

export type PayrollLineInput = { employeeId: string; grossPay: MoneyInput; employeeDeductions: MoneyInput; employerContributions: MoneyInput };
export type PayrollTotals = { gross: string; deductions: string; net: string; contributions: string };

/** A line's amounts at storage precision, or why it cannot be paid. */
export function payrollLineAmounts(line: PayrollLineInput): { gross: string; deductions: string; contributions: string; net: string } | { problem: string; code: string } {
  const gross = Money.round(line.grossPay);
  const deductions = Money.round(line.employeeDeductions);
  const contributions = Money.round(line.employerContributions);
  if (Money.isNegative(gross) || Money.isNegative(deductions) || Money.isNegative(contributions)) {
    return { problem: 'Payroll amounts cannot be negative', code: 'payroll_amount_negative' };
  }
  const net = Money.sub(gross, deductions);
  if (Money.isNegative(net)) return { problem: 'An employee\'s deductions cannot be more than their gross pay', code: 'payroll_deductions_exceed' };
  return { gross: Money.toString(gross), deductions: Money.toString(deductions), contributions: Money.toString(contributions), net: Money.toString(net) };
}

export function payrollTotals(lines: Array<{ gross: string; deductions: string; contributions: string; net: string }>): PayrollTotals {
  return {
    gross: Money.toString(Money.sum(lines.map((l) => l.gross))),
    deductions: Money.toString(Money.sum(lines.map((l) => l.deductions))),
    net: Money.toString(Money.sum(lines.map((l) => l.net))),
    contributions: Money.toString(Money.sum(lines.map((l) => l.contributions))),
  };
}

/** The run's journal lines, in the company currency; zero amounts are left out. */
export function payrollJournalLines(totals: PayrollTotals, accounts: PayrollAccounts): PostingLine[] {
  const lines: Array<{ accountId: string; side: 'debit' | 'credit'; amount: string }> = [
    { accountId: accounts.wagesExpenseAccountId, side: 'debit', amount: totals.gross },
    { accountId: accounts.employerCostExpenseAccountId, side: 'debit', amount: totals.contributions },
    { accountId: accounts.netPayAccountId, side: 'credit', amount: totals.net },
    { accountId: accounts.deductionsAccountId, side: 'credit', amount: totals.deductions },
    { accountId: accounts.contributionsAccountId, side: 'credit', amount: totals.contributions },
  ];
  return lines
    .filter((l) => Money.isPositive(l.amount))
    .map((l) => ({ accountId: l.accountId, side: l.side, txn: l.amount, func: l.amount }));
}

type Queryable = { query: (text: string, params?: unknown[]) => Promise<{ rows: unknown[] }> };

export type PayrollReconciliation = {
  asOfDate: string;
  currency: string;
  /** Runs dated on or before the date. */
  runCount: number;
  /** Net pay of posted runs not paid by the date. */
  unpaidNetPay: string;
  /** What payroll says is owed on its liability accounts (a credit balance, shown positive). */
  register: string;
  ledgerBalance: string;
  /** Ledger less register. */
  difference: string;
  accounts: Array<{
    accountId: string; code: string; name: string;
    netPay: string; deductions: string; contributions: string;
    register: string; ledger: string; difference: string;
  }>;
  /** Entries on those accounts that no payroll run, payment or remittance made. */
  otherEntries: Array<{
    journalId: string; journalNumber: string; accountingDate: string; source: string; description: string | null;
    accountCode: string; amount: string;
  }>;
  otherEntriesTotal: string;
  /** Runs recorded without a journal (before payroll posted in full): not in the register or the ledger. */
  unpostedRuns: Array<{ runId: string; runNumber: string; payrollDate: string; gross: string; net: string }>;
  /** Difference less the other entries: zero when payroll and its journals agree. */
  unexplained: string;
};

const OWN_SOURCES = ['PAYROLL', 'PAYROLL_PAYMENT', 'PAYROLL_REMITTANCE'];

/** Payroll's liabilities against the ledger, as of a date, in the company's currency. */
export async function reconcilePayroll(db: Queryable, entityId: string, asOf: string): Promise<PayrollReconciliation> {
  const entity = (await db.query('SELECT base_currency FROM legal_entity WHERE id = $1', [entityId])).rows[0] as { base_currency: string } | undefined;
  // What each posted run left owing on each account, by component.
  const owed = (await db.query(
    `SELECT account_id, component, SUM(amount)::text AS amount FROM (
       SELECT payroll_liability_account_id AS account_id, 'netPay' AS component, net_total - advance_recovery_total AS amount
       FROM payroll_run WHERE legal_entity_id = $1 AND journal_id IS NOT NULL AND payroll_date <= $2::date
       UNION ALL
       SELECT payroll_liability_account_id, 'netPay', -(net_total - advance_recovery_total)
       FROM payroll_run WHERE legal_entity_id = $1 AND payment_journal_id IS NOT NULL AND paid_date <= $2::date
       UNION ALL
       SELECT deductions_account_id, 'deductions', deduction_total
       FROM payroll_run WHERE legal_entity_id = $1 AND journal_id IS NOT NULL AND payroll_date <= $2::date AND deductions_account_id IS NOT NULL
       UNION ALL
       SELECT contributions_account_id, 'contributions', employer_cost_total
       FROM payroll_run WHERE legal_entity_id = $1 AND journal_id IS NOT NULL AND payroll_date <= $2::date AND contributions_account_id IS NOT NULL
       UNION ALL
       SELECT liability_account_id, CASE kind WHEN 'DEDUCTIONS' THEN 'deductions' ELSE 'contributions' END, -amount
       FROM payroll_remittance WHERE legal_entity_id = $1 AND payment_date <= $2::date
     ) owed WHERE account_id IS NOT NULL
     GROUP BY account_id, component`,
    [entityId, asOf]
  )).rows as Array<{ account_id: string; component: 'netPay' | 'deductions' | 'contributions'; amount: string }>;
  // The accounts: those runs used, and those set now.
  const accounts = (await db.query(
    `SELECT a.id, a.code, a.name_en FROM account a
     WHERE a.id IN (
       SELECT payroll_liability_account_id FROM payroll_run WHERE legal_entity_id = $1 AND journal_id IS NOT NULL
       UNION SELECT deductions_account_id FROM payroll_run WHERE legal_entity_id = $1
       UNION SELECT contributions_account_id FROM payroll_run WHERE legal_entity_id = $1
       UNION SELECT liability_account_id FROM payroll_remittance WHERE legal_entity_id = $1
       UNION SELECT net_pay_account_id FROM payroll_accounts WHERE legal_entity_id = $1
       UNION SELECT deductions_account_id FROM payroll_accounts WHERE legal_entity_id = $1
       UNION SELECT contributions_account_id FROM payroll_accounts WHERE legal_entity_id = $1)
     ORDER BY a.code`,
    [entityId]
  )).rows as Array<{ id: string; code: string; name_en: string }>;
  const ids = accounts.map((a) => a.id);
  const ledger = (await db.query(
    `SELECT l.account_id, SUM(l.credit_func - l.debit_func)::text AS amount
     FROM journal_line l JOIN journal_header h ON h.id = l.journal_id
     WHERE h.legal_entity_id = $1 AND h.posted_at IS NOT NULL AND h.accounting_date <= $2::date AND l.account_id = ANY($3::uuid[])
     GROUP BY l.account_id`,
    [entityId, asOf, ids]
  )).rows as Array<{ account_id: string; amount: string }>;
  const others = (await db.query(
    `SELECT h.id, h.journal_number, h.accounting_date::text AS accounting_date, h.source, h.description, a.code,
            SUM(l.credit_func - l.debit_func)::text AS amount
     FROM journal_line l JOIN journal_header h ON h.id = l.journal_id JOIN account a ON a.id = l.account_id
     WHERE h.legal_entity_id = $1 AND h.posted_at IS NOT NULL AND h.accounting_date <= $2::date AND l.account_id = ANY($3::uuid[])
       AND h.source <> ALL($4::text[])
     GROUP BY h.id, a.code
     ORDER BY h.accounting_date, h.journal_number, a.code`,
    [entityId, asOf, ids, OWN_SOURCES]
  )).rows as Array<{ id: string; journal_number: string; accounting_date: string; source: string; description: string | null; code: string; amount: string }>;
  const runs = (await db.query(
    `SELECT count(*)::int AS n,
            COALESCE(SUM(net_total - advance_recovery_total) FILTER (WHERE journal_id IS NOT NULL AND (paid_date IS NULL OR paid_date > $2::date)), 0)::text AS unpaid
     FROM payroll_run WHERE legal_entity_id = $1 AND status = 'POSTED' AND payroll_date <= $2::date`,
    [entityId, asOf]
  )).rows[0] as { n: number; unpaid: string };
  const unposted = (await db.query(
    `SELECT id, run_number, payroll_date::text AS payroll_date, gross_total::text AS gross, net_total::text AS net
     FROM payroll_run WHERE legal_entity_id = $1 AND status = 'POSTED' AND journal_id IS NULL AND payroll_date <= $2::date
     ORDER BY payroll_date, run_number`,
    [entityId, asOf]
  )).rows as Array<{ id: string; run_number: string; payroll_date: string; gross: string; net: string }>;

  const money = (m: MoneyInput) => Money.toString(m);
  const ledgerOf = new Map(ledger.map((l) => [l.account_id, l.amount]));
  const part = (accountId: string, component: string) =>
    Money.sum(owed.filter((o) => o.account_id === accountId && o.component === component).map((o) => o.amount));
  const accountRows = accounts.map((a) => {
    const netPay = part(a.id, 'netPay');
    const deductions = part(a.id, 'deductions');
    const contributions = part(a.id, 'contributions');
    const register = Money.sum([netPay, deductions, contributions]);
    const led = Money.orZero(ledgerOf.get(a.id));
    return {
      accountId: a.id, code: a.code, name: a.name_en,
      netPay: money(netPay), deductions: money(deductions), contributions: money(contributions),
      register: money(register), ledger: money(led), difference: money(Money.sub(led, register)),
    };
  });
  const register = Money.sum(accountRows.map((a) => a.register));
  const ledgerBalance = Money.sum(accountRows.map((a) => a.ledger));
  const difference = Money.sub(ledgerBalance, register);
  const otherEntries = others.map((o) => ({
    journalId: o.id, journalNumber: o.journal_number, accountingDate: o.accounting_date, source: o.source,
    description: o.description, accountCode: o.code, amount: money(o.amount),
  }));
  const otherEntriesTotal = Money.sum(otherEntries.map((o) => o.amount));
  return {
    asOfDate: asOf,
    currency: String(entity?.base_currency ?? '').trim(),
    runCount: runs.n,
    unpaidNetPay: money(runs.unpaid),
    register: money(register),
    ledgerBalance: money(ledgerBalance),
    difference: money(difference),
    accounts: accountRows,
    otherEntries,
    otherEntriesTotal: money(otherEntriesTotal),
    unpostedRuns: unposted.map((u) => ({ runId: u.id, runNumber: u.run_number, payrollDate: u.payroll_date, gross: money(u.gross), net: money(u.net) })),
    unexplained: money(Money.sub(difference, otherEntriesTotal)),
  };
}
