/**
 * For the period close: what a tax reviewer starts from. The tax carried by
 * customer and supplier invoices posted in the period (in the functional
 * currency) less the tax given back by credit notes posted in it, the tax accounts those invoices post to with their movement in
 * the period and balance at its end, and the tax transactions recorded for the
 * period by direction. Nothing here works out a rate or a liability: that is
 * the tax reviewer's (PD-007). Nothing is refused.
 */

type Queryable = { query: (text: string, params?: unknown[]) => Promise<{ rows: unknown[] }> };

export type TaxFacts = {
  /** Tax on customer invoices (output) and supplier invoices (input) posted in the period, less their credit notes' tax. */
  outputTax: string;
  inputTax: string;
  /** Output less input. */
  net: string;
  invoices: number;
  /** The tax accounts the company's invoices post to: movement in the period (credit less debit) and balance at its end. */
  accounts: Array<{ code: string; nameEn: string; nameAr: string; movement: string; balance: string }>;
  /** Tax transactions dated in the period, by direction. */
  transactions: Array<{ direction: 'OUTPUT' | 'INPUT' | 'WHT'; count: number; tax: string }>;
};

export async function taxFacts(db: Queryable, entityId: string, startDate: string, endDate: string): Promise<TaxFacts> {
  const [invoices, accounts, transactions] = await Promise.all([
    db.query(
      `SELECT COALESCE(SUM(tax) FILTER (WHERE kind = 'ar'), 0)::numeric(19,4)::text AS output_tax,
         COALESCE(SUM(tax) FILTER (WHERE kind = 'ap'), 0)::numeric(19,4)::text AS input_tax,
         (COALESCE(SUM(tax) FILTER (WHERE kind = 'ar'), 0) - COALESCE(SUM(tax) FILTER (WHERE kind = 'ap'), 0))::numeric(19,4)::text AS net,
         count(*) FILTER (WHERE tax <> 0 AND invoice)::int AS invoices
       FROM (
         SELECT 'ar' AS kind, ROUND(tax_amount * COALESCE(exchange_rate, 1), 4) AS tax, true AS invoice FROM ar_invoice
         WHERE legal_entity_id = $1 AND status IN ('POSTED', 'PAID') AND invoice_date BETWEEN $2::date AND $3::date
         UNION ALL
         SELECT 'ap', ROUND(tax_amount * COALESCE(exchange_rate, 1), 4), true FROM ap_invoice
         WHERE legal_entity_id = $1 AND status IN ('POSTED', 'PAID') AND invoice_date BETWEEN $2::date AND $3::date
         UNION ALL
         SELECT 'ar', -ROUND(tax_amount * COALESCE(exchange_rate, 1), 4), false FROM ar_credit_note
         WHERE legal_entity_id = $1 AND status = 'POSTED' AND credit_date BETWEEN $2::date AND $3::date
         UNION ALL
         SELECT 'ap', -ROUND(tax_amount * COALESCE(exchange_rate, 1), 4), false FROM ap_credit_note
         WHERE legal_entity_id = $1 AND status = 'POSTED' AND credit_date BETWEEN $2::date AND $3::date
       ) t`,
      [entityId, startDate, endDate]
    ),
    db.query(
      `SELECT a.code, a.name_en, a.name_ar,
         COALESCE(SUM(l.credit_func - l.debit_func) FILTER (WHERE h.accounting_date >= $2::date), 0)::text AS movement,
         COALESCE(SUM(l.credit_func - l.debit_func), 0)::text AS balance
       FROM account a
       LEFT JOIN journal_line l ON l.account_id = a.id
         AND l.journal_id IN (SELECT id FROM journal_header WHERE legal_entity_id = $1 AND posted_at IS NOT NULL AND accounting_date <= $3::date)
       LEFT JOIN journal_header h ON h.id = l.journal_id
       WHERE a.id IN (SELECT tax_account_id FROM ar_invoice WHERE legal_entity_id = $1 AND tax_account_id IS NOT NULL
                      UNION SELECT tax_account_id FROM ap_invoice WHERE legal_entity_id = $1 AND tax_account_id IS NOT NULL)
       GROUP BY a.id, a.code, a.name_en, a.name_ar
       ORDER BY a.code`,
      [entityId, startDate, endDate]
    ),
    db.query(
      `SELECT direction, count(*)::int AS count, SUM(tax_amount)::text AS tax
       FROM tax_transaction WHERE legal_entity_id = $1 AND transaction_date BETWEEN $2::date AND $3::date
       GROUP BY direction ORDER BY direction`,
      [entityId, startDate, endDate]
    ),
  ]);
  const totals = invoices.rows[0] as { output_tax: string; input_tax: string; net: string; invoices: number };
  return {
    outputTax: totals.output_tax,
    inputTax: totals.input_tax,
    net: totals.net,
    invoices: totals.invoices,
    accounts: (accounts.rows as Array<{ code: string; name_en: string; name_ar: string | null; movement: string; balance: string }>)
      .map((a) => ({ code: a.code, nameEn: a.name_en, nameAr: a.name_ar ?? a.name_en, movement: a.movement, balance: a.balance })),
    transactions: (transactions.rows as Array<{ direction: 'OUTPUT' | 'INPUT' | 'WHT'; count: number; tax: string }>)
      .map((t) => ({ direction: t.direction, count: t.count, tax: t.tax })),
  };
}
