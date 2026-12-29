/**
 * For the period close: where FX revaluation stands for a period. Which foreign
 * currencies the revalued accounts hold at the period's end, and the period's
 * latest revaluation run with its journal. Nothing here picks a rate or runs
 * anything; it reads what the FX revaluation screen did.
 */

type Queryable = { query: (text: string, params?: unknown[]) => Promise<{ rows: unknown[] }> };

export type FxRevaluationFacts = {
  hasPolicy: boolean;
  /**
   * Foreign currencies with a balance at the period's end on the accounts marked for revaluation. The policy
   * marks them, so without one: on the customers', suppliers', bank and cash accounts, which need revaluing.
   */
  currencies: string[];
  run: { journalNumber: string | null; journalStatus: string | null; totalGain: string; totalLoss: string; revaluationDate: string } | null;
  /** The run's journal is still on its way to the ledger (draft, submitted, approved or rejected). */
  pending: boolean;
  /** Nothing pending, and revalued and posted or nothing to revalue. */
  settled: boolean;
};

export async function fxRevaluationFacts(db: Queryable, entityId: string, periodId: string, endDate: string): Promise<FxRevaluationFacts> {
  const [policy, balances, run] = await Promise.all([
    db.query('SELECT 1 FROM fx_revaluation_policy WHERE legal_entity_id = $1', [entityId]),
    db.query(
      `SELECT jl.currency
       FROM journal_line jl JOIN journal_header jh ON jh.id = jl.journal_id JOIN account a ON a.id = jl.account_id
       JOIN legal_entity e ON e.id = jh.legal_entity_id
       WHERE jh.legal_entity_id = $1 AND jh.posted_at IS NOT NULL AND jh.accounting_date <= $2::date
         AND jl.currency <> e.base_currency
         AND (a.fx_revaluation OR (NOT EXISTS (SELECT 1 FROM fx_revaluation_policy WHERE legal_entity_id = $1) AND a.id IN (
           SELECT account_id FROM customer WHERE legal_entity_id = $1 UNION SELECT account_id FROM supplier WHERE legal_entity_id = $1
           UNION SELECT gl_account_id FROM cash_account WHERE legal_entity_id = $1)))
       GROUP BY jl.account_id, jl.currency
       HAVING SUM(COALESCE(jl.debit_txn, 0) - COALESCE(jl.credit_txn, 0)) <> 0`,
      [entityId, endDate]
    ),
    db.query(
      `SELECT r.revaluation_date, r.total_gain::text AS total_gain, r.total_loss::text AS total_loss, j.journal_number, j.status
       FROM fx_revaluation_run r LEFT JOIN journal_header j ON j.id = r.journal_id
       WHERE r.legal_entity_id = $1 AND r.period_id = $2
       ORDER BY r.created_at DESC LIMIT 1`,
      [entityId, periodId]
    ),
  ]);
  const currencies = [...new Set((balances.rows as Array<{ currency: string }>).map((b) => String(b.currency).trim()))].sort();
  const last = run.rows[0] as { revaluation_date: string; total_gain: string; total_loss: string; journal_number: string | null; status: string | null } | undefined;
  const latest = last
    ? { journalNumber: last.journal_number, journalStatus: last.status, totalGain: last.total_gain, totalLoss: last.total_loss, revaluationDate: String(last.revaluation_date).slice(0, 10) }
    : null;
  // A run with no journal found nothing to book. A cancelled journal booked nothing: as if no run.
  const pending = latest !== null && latest.journalNumber !== null && ['DRAFT', 'SUBMITTED', 'APPROVED', 'REJECTED'].includes(latest.journalStatus ?? '');
  const booked = latest !== null && (latest.journalNumber === null || latest.journalStatus === 'POSTED' || latest.journalStatus === 'REVERSED');
  return { hasPolicy: policy.rows.length > 0, currencies, run: latest, pending, settled: !pending && (currencies.length === 0 || booked) };
}
