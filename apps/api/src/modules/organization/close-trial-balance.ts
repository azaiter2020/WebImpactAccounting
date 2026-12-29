/**
 * For the period close: what a trial balance reviewer should look at. The
 * posted ledger's totals at the period's end (they must agree), the journals of
 * the period still on their way to the ledger, and the accounts whose balance
 * sits on the side opposite to their normal balance (a cash account in credit,
 * a receivable owed to the customer), and the manual journals posted in the
 * period with no file attached to back them. Those are prompts for review, not errors:
 * the reviewer decides. Only an out-of-balance ledger stops the step.
 */

type Queryable = { query: (text: string, params?: unknown[]) => Promise<{ rows: unknown[] }> };

/** At most this many unusual balances are listed; `unusualCount` says how many there are. */
export const UNUSUAL_LISTED = 10;

export type TrialBalanceFacts = {
  /** Total debit and credit balances in the functional currency, at the period's end. */
  debits: string;
  credits: string;
  balanced: boolean;
  /** Journals of the period not posted yet. Drafts include rejected ones. */
  pendingJournals: { draft: number; submitted: number; approved: number };
  /** Accounts with a balance on the side opposite to their normal balance. */
  unusual: Array<{ code: string; nameEn: string; nameAr: string; side: 'DEBIT' | 'CREDIT'; amount: string }>;
  unusualCount: number;
  /** Manual journals posted in the period with no attached file (evidence to look for), and the period's dates to list them. */
  manualWithoutFiles: { count: number; from: string; to: string };
  /** Supplier invoices dated in the period and booked (posted or paid) with no attached file: the supplier's own document is missing. */
  supplierInvoicesWithoutFiles: { count: number };
  /** Expense claims dated in the period and booked (approved or paid) with no receipt attached. */
  claimsWithoutFiles: { count: number };
};

export async function trialBalanceFacts(
  db: Queryable, entityId: string, periodId: string, endDate: string, startDate: string,
): Promise<TrialBalanceFacts> {
  const [balances, pending, unbacked, supplierUnbacked, claimsUnbacked] = await Promise.all([
    db.query(
      `WITH b AS (
         SELECT a.code, a.name_en, a.name_ar, a.normal_balance, SUM(COALESCE(jl.debit_func, 0) - COALESCE(jl.credit_func, 0)) AS balance
         FROM journal_line jl JOIN journal_header jh ON jh.id = jl.journal_id JOIN account a ON a.id = jl.account_id
         WHERE jh.legal_entity_id = $1 AND jh.posted_at IS NOT NULL AND jh.accounting_date <= $2::date
         GROUP BY a.id, a.code, a.name_en, a.name_ar, a.normal_balance
       )
       SELECT code, name_en, name_ar, normal_balance, balance::text AS balance,
         (SELECT COALESCE(SUM(balance) FILTER (WHERE balance > 0), 0)::text FROM b) AS debits,
         (SELECT COALESCE(-SUM(balance) FILTER (WHERE balance < 0), 0)::text FROM b) AS credits,
         (SELECT COALESCE(SUM(balance), 0) = 0 FROM b) AS balanced
       FROM b
       WHERE (normal_balance = 'DEBIT' AND balance < 0) OR (normal_balance = 'CREDIT' AND balance > 0)
       UNION ALL
       SELECT NULL, NULL, NULL, NULL, NULL,
         (SELECT COALESCE(SUM(balance) FILTER (WHERE balance > 0), 0)::text FROM b),
         (SELECT COALESCE(-SUM(balance) FILTER (WHERE balance < 0), 0)::text FROM b),
         (SELECT COALESCE(SUM(balance), 0) = 0 FROM b)
       ORDER BY code NULLS LAST`,
      [entityId, endDate]
    ),
    db.query(
      `SELECT count(*) FILTER (WHERE status IN ('DRAFT', 'REJECTED'))::int AS draft,
         count(*) FILTER (WHERE status = 'SUBMITTED')::int AS submitted,
         count(*) FILTER (WHERE status = 'APPROVED')::int AS approved
       FROM journal_header WHERE period_id = $1`,
      [periodId]
    ),
    db.query(
      `SELECT count(*)::int AS count FROM journal_header jh
       WHERE jh.period_id = $1 AND jh.status = 'POSTED' AND jh.source = 'MANUAL'
         AND NOT EXISTS (SELECT 1 FROM attachment a WHERE a.owner_type = 'journal' AND a.owner_id = jh.id)`,
      [periodId]
    ),
    db.query(
      `SELECT count(*)::int AS count FROM ap_invoice i
       WHERE i.legal_entity_id = $1 AND i.status <> 'DRAFT' AND i.original_date IS NULL AND i.invoice_date BETWEEN $2::date AND $3::date
         AND NOT EXISTS (SELECT 1 FROM attachment a WHERE a.owner_type = 'ap_invoice' AND a.owner_id = i.id)`,
      [entityId, startDate, endDate]
    ),
    db.query(
      `SELECT count(*)::int AS count FROM expense_claim c
       WHERE c.legal_entity_id = $1 AND c.status IN ('APPROVED', 'PAID') AND c.claim_date BETWEEN $2::date AND $3::date
         AND NOT EXISTS (SELECT 1 FROM attachment a WHERE a.owner_type = 'expense_claim' AND a.owner_id = c.id)`,
      [entityId, startDate, endDate]
    ),
  ]);
  type Row = { code: string | null; name_en: string; name_ar: string; normal_balance: string; balance: string; debits: string; credits: string; balanced: boolean };
  const rows = balances.rows as Row[];
  const totals = rows[rows.length - 1]!; // the UNION ALL totals row is always there, last
  const unusualRows = rows.filter((r) => r.code !== null);
  const counts = pending.rows[0] as { draft: number; submitted: number; approved: number };
  return {
    debits: totals.debits,
    credits: totals.credits,
    balanced: totals.balanced,
    pendingJournals: { draft: counts.draft, submitted: counts.submitted, approved: counts.approved },
    unusual: unusualRows.slice(0, UNUSUAL_LISTED).map((r) => ({
      code: r.code!, nameEn: r.name_en, nameAr: r.name_ar,
      side: r.balance.startsWith('-') ? 'CREDIT' as const : 'DEBIT' as const,
      amount: r.balance.replace(/^-/, ''),
    })),
    unusualCount: unusualRows.length,
    manualWithoutFiles: { count: (unbacked.rows[0] as { count: number }).count, from: startDate, to: endDate },
    supplierInvoicesWithoutFiles: { count: (supplierUnbacked.rows[0] as { count: number }).count },
    claimsWithoutFiles: { count: (claimsUnbacked.rows[0] as { count: number }).count },
  };
}
