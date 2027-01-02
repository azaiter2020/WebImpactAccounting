/**
 * Money that moved through a cash or bank account with no receipt, payment or cash transaction of its
 * own: salaries paid, payroll deductions and contributions paid over, and assets bought or sold for
 * cash. Each is found by the journal its record points to, for the amount that journal posted to the
 * account's ledger account in the account's currency. None of these journals can be reversed.
 *
 * A SELECT for $1 the cash account and $2 the company. `signed` is money in positive. Where several cash
 * accounts share one ledger account nothing says which one paid, so an entry shows under each of them
 * until a statement line is matched to it, then only under that line's account.
 */
export const CASH_JOURNALS = `
  SELECT CASE WHEN s.source = 'PAYROLL_PAYMENT' THEN 'payroll_out' WHEN s.source = 'PAYROLL_REMITTANCE' THEN 'remittance_out'
              WHEN x.signed > 0 THEN 'asset_in' ELSE 'asset_out' END AS kind,
         j.id, COALESCE(s.number, j.journal_number) AS number, j.accounting_date AS date, x.signed, s.party, s.reference,
         b.id AS line_id, j.created_at
  FROM (
    SELECT 'PAYROLL_PAYMENT' AS source, r.payment_journal_id AS journal_id, r.run_number AS number, r.run_number AS party, NULL AS reference
    FROM payroll_run r WHERE r.legal_entity_id = $2 AND r.payment_journal_id IS NOT NULL
    UNION ALL
    SELECT 'PAYROLL_REMITTANCE', m.journal_id, NULL, m.kind, m.reference FROM payroll_remittance m WHERE m.legal_entity_id = $2
    UNION ALL
    SELECT 'ASSET_ACQUISITION', f.journal_id, f.asset_number, f.name, NULL FROM fixed_asset f WHERE f.legal_entity_id = $2 AND f.journal_id IS NOT NULL
    UNION ALL
    SELECT 'ASSET_DISPOSAL', f.disposal_journal_id, f.asset_number, f.name, NULL FROM fixed_asset f WHERE f.legal_entity_id = $2 AND f.disposal_journal_id IS NOT NULL
  ) s
  JOIN journal_header j ON j.id = s.journal_id AND j.source = s.source AND j.posted_at IS NOT NULL
  JOIN cash_account c ON c.id = $1 AND c.legal_entity_id = $2
  CROSS JOIN LATERAL (
    SELECT ROUND(SUM(COALESCE(l.debit_txn, l.debit_func) - COALESCE(l.credit_txn, l.credit_func)), 4) AS signed
    FROM journal_line l WHERE l.journal_id = j.id AND l.account_id = c.gl_account_id AND l.currency = c.currency
  ) x
  LEFT JOIN bank_statement_line b ON b.matched_journal_id = j.id
  WHERE x.signed <> 0 AND (b.id IS NULL OR b.cash_account_id = c.id)`;

/** The kinds above: a statement line matched to one holds its journal. */
export const CASH_JOURNAL_KINDS = ['payroll_out', 'remittance_out', 'asset_out', 'asset_in'] as const;
export type CashJournalKind = (typeof CASH_JOURNAL_KINDS)[number];
