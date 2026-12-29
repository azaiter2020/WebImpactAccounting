/**
 * The tax a company charged and was charged over a period, for its tax return: posted customer and
 * supplier invoices less their posted credit notes, by tax code, plus tax transactions recorded by hand.
 * It is worked out from the documents themselves (a posted invoice cannot change), so nothing has to be
 * recorded a second time and the totals agree with the period close (organization/close-tax.ts).
 *
 * - Amounts are in the company's currency, at each document's own rate.
 * - A document counts on its own date. Credit notes count on theirs, as a reduction. A bad debt written
 *   off carries no tax and is left out.
 * - A credit note line has no tax code of its own: it takes the one its invoice's lines agree on (taxed
 *   lines for a taxed line, untaxed for an untaxed one). When they do not agree, it is "without a code".
 * - Nothing here decides a rate, what is recoverable or what is owed: that is the tax reviewer's (PD-007).
 */

type Queryable = { query: (text: string, params?: unknown[]) => Promise<{ rows: unknown[] }> };

type Total = { direction: string; taxable_amount: string; tax_amount: string };
type Counted = Total & { transactions: number };

export type TaxSummary = {
  summary: Total[];
  byCode: Array<Counted & {
    tax_code_id: string; tax_code: string; name_en: string; name_ar: string | null; rate: string; reporting_box: string | null; recoverability: string | null;
  }>;
  /** Tax that names no tax code. It is in `summary`, but which box it belongs to is not known. */
  withoutCode: Counted[];
  /** Lines with neither tax nor a tax code: sales and purchases the return may still ask for. Not in `summary`. */
  untaxed: Array<{ direction: string; net_amount: string; transactions: number }>;
};

const creditNoteCode = (kind: 'ar' | 'ap') => `(
  SELECT CASE WHEN count(*) = count(il.tax_code_id) AND count(DISTINCT il.tax_code_id) = 1 THEN min(il.tax_code_id::text)::uuid END
  FROM ${kind}_invoice_line il WHERE il.invoice_id = d.invoice_id AND (il.tax_amount > 0) = (l.tax_amount > 0))`;

const DOCUMENTS = `
  document_line AS (
    SELECT 'OUTPUT' AS direction, d.id AS document_id, 1 AS sign, COALESCE(d.exchange_rate, 1) AS rate, l.tax_code_id, l.line_total - l.tax_amount AS net, l.tax_amount AS tax
      FROM ar_invoice d JOIN ar_invoice_line l ON l.invoice_id = d.id
     WHERE d.legal_entity_id = $1 AND d.status IN ('POSTED', 'PAID') AND d.original_date IS NULL
       AND ($2::date IS NULL OR d.invoice_date >= $2::date) AND ($3::date IS NULL OR d.invoice_date <= $3::date)
    UNION ALL
    SELECT 'INPUT', d.id, 1, COALESCE(d.exchange_rate, 1), l.tax_code_id, l.line_total - l.tax_amount, l.tax_amount
      FROM ap_invoice d JOIN ap_invoice_line l ON l.invoice_id = d.id
     WHERE d.legal_entity_id = $1 AND d.status IN ('POSTED', 'PAID') AND d.original_date IS NULL
       AND ($2::date IS NULL OR d.invoice_date >= $2::date) AND ($3::date IS NULL OR d.invoice_date <= $3::date)
    UNION ALL
    SELECT 'OUTPUT', d.id, -1, COALESCE(d.exchange_rate, 1), ${creditNoteCode('ar')}, l.line_total - l.tax_amount, l.tax_amount
      FROM ar_credit_note d JOIN ar_credit_note_line l ON l.credit_note_id = d.id
     WHERE d.legal_entity_id = $1 AND d.status = 'POSTED' AND NOT d.write_off
       AND ($2::date IS NULL OR d.credit_date >= $2::date) AND ($3::date IS NULL OR d.credit_date <= $3::date)
    UNION ALL
    SELECT 'INPUT', d.id, -1, COALESCE(d.exchange_rate, 1), ${creditNoteCode('ap')}, l.line_total - l.tax_amount, l.tax_amount
      FROM ap_credit_note d JOIN ap_credit_note_line l ON l.credit_note_id = d.id
     WHERE d.legal_entity_id = $1 AND d.status = 'POSTED'
       AND ($2::date IS NULL OR d.credit_date >= $2::date) AND ($3::date IS NULL OR d.credit_date <= $3::date)
  ),
  -- Converted once per document and code, as the ledger converts a document's tax in one amount.
  entry AS (
    SELECT CASE WHEN c.type = 'WHT' THEN 'WHT' ELSE l.direction END AS direction, l.tax_code_id, l.tax_code_id IS NULL AND l.tax = 0 AS untaxed,
           ROUND(SUM(l.sign * l.net) * l.rate, 4) AS taxable, ROUND(SUM(l.sign * l.tax) * l.rate, 4) AS tax
      FROM document_line l LEFT JOIN tax_code c ON c.id = l.tax_code_id
     GROUP BY 1, l.document_id, l.rate, l.tax_code_id, l.tax_code_id IS NULL AND l.tax = 0
    UNION ALL
    -- Recorded by hand (POST /tax-transactions), unless it is for a document already counted.
    SELECT t.direction, t.tax_code_id, false, t.taxable_amount, t.tax_amount
      FROM tax_transaction t
     WHERE t.legal_entity_id = $1
       AND ($2::date IS NULL OR t.transaction_date >= $2::date) AND ($3::date IS NULL OR t.transaction_date <= $3::date)
       AND (t.document_id IS NULL OR NOT EXISTS (
         SELECT 1 FROM ar_invoice d WHERE d.id = t.document_id AND d.status IN ('POSTED', 'PAID')
         UNION ALL SELECT 1 FROM ap_invoice d WHERE d.id = t.document_id AND d.status IN ('POSTED', 'PAID')
         UNION ALL SELECT 1 FROM ar_credit_note d WHERE d.id = t.document_id AND d.status = 'POSTED'
         UNION ALL SELECT 1 FROM ap_credit_note d WHERE d.id = t.document_id AND d.status = 'POSTED'))
  )`;

export async function taxSummary(db: Queryable, entityId: string, dateFrom: string | null, dateTo: string | null): Promise<TaxSummary> {
  const rows = (await db.query(
    `WITH ${DOCUMENTS}
     SELECT e.direction, e.untaxed, c.id AS tax_code_id, c.code AS tax_code, c.name_en, c.name_ar, c.rate, c.reporting_box, c.recoverability,
            SUM(e.taxable) AS taxable_amount, SUM(e.tax) AS tax_amount, COUNT(*)::int AS transactions,
            SUM(SUM(e.taxable) FILTER (WHERE NOT e.untaxed)) OVER (PARTITION BY e.direction) AS direction_taxable,
            SUM(SUM(e.tax)) OVER (PARTITION BY e.direction) AS direction_tax
       FROM entry e LEFT JOIN tax_code c ON c.id = e.tax_code_id
      GROUP BY e.direction, e.untaxed, c.id
      ORDER BY e.direction, c.code, c.effective_from`,
    [entityId, dateFrom, dateTo]
  )).rows as Array<TaxSummary['byCode'][number] & { untaxed: boolean; direction_taxable: string; direction_tax: string }>;

  const summary = new Map<string, Total>();
  const result: TaxSummary = { summary: [], byCode: [], withoutCode: [], untaxed: [] };
  for (const { untaxed, direction_taxable, direction_tax, ...row } of rows) {
    const { direction, taxable_amount, tax_amount, transactions } = row;
    if (untaxed) { result.untaxed.push({ direction, net_amount: taxable_amount, transactions }); continue; }
    summary.set(direction, { direction, taxable_amount: direction_taxable, tax_amount: direction_tax });
    if (row.tax_code_id) result.byCode.push(row);
    else result.withoutCode.push({ direction, taxable_amount, tax_amount, transactions });
  }
  result.summary = [...summary.values()];
  return result;
}
