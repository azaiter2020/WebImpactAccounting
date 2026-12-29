import { Money } from '@impact-erp/domain';
import { appliedBySql } from './applications.js';

/**
 * Receivables and payables reconciled to the general ledger, as of a date, in
 * the company's currency.
 *
 * Subledger: what the posted documents dated on or before the date leave on
 * the customers' (suppliers') control accounts: each invoice's total at its
 * rate (total_func), less each receipt (payment) as it relieved the account,
 * unapplied cash included. A receipt relieves its cash line less its realized
 * FX (a payment, plus it): its allocations at the invoices' rates and its
 * unapplied rest at its own rate (document-fx.ts settle), all on its date.
 *
 * Ledger: the posted journal lines on those control accounts up to the date
 * (posted_at set, as the reports read it; a reversed journal stays and its
 * reversal offsets it).
 *
 * The difference is explained by the entries on those accounts that did not
 * come from an invoice, receipt or payment (manual journals, FX revaluation,
 * reversals), listed. What they do not explain is `unexplained`, which should
 * be zero: otherwise a document and its journal disagree.
 */

type Queryable = { query: (text: string, params?: unknown[]) => Promise<{ rows: unknown[] }> };

export type ReconciliationSide = {
  /** Invoices still open on the date (allocations dated on or before it counted). */
  invoiceCount: number;
  /** The subledger balance: receivables a debit, payables a credit, both shown positive. */
  openBalance: string;
  ledgerBalance: string;
  /** Ledger less subledger. */
  difference: string;
  accounts: Array<{ accountId: string; code: string; name: string; subledger: string; ledger: string; difference: string }>;
  /** Ledger entries on the control accounts that no invoice, receipt or payment made. */
  otherEntries: Array<{
    journalId: string; journalNumber: string; accountingDate: string; source: string; description: string | null;
    accountCode: string; amount: string;
  }>;
  otherEntriesTotal: string;
  /** Difference less the other entries: zero when every document agrees with its journal. */
  unexplained: string;
};

export type Reconciliation = { asOfDate: string; currency: string; ar: ReconciliationSide; ap: ReconciliationSide };

const SIDES = {
  ar: {
    party: 'customer', partyColumn: 'customer_id', invoice: 'ar_invoice', document: 'ar_receipt', documentDate: 'receipt_date',
    allocation: 'ar_receipt_allocation', documentColumn: 'receipt_id', credit: 'ar_credit_note', creditAllocation: 'ar_credit_note_allocation', sources: ['AR_INVOICE', 'AR_RECEIPT', 'AR_CREDIT_NOTE', 'AR_WRITE_OFF', 'AR_APPLICATION', 'AR_REFUND', 'AR_CHEQUE_BOUNCE', 'OPENING_BALANCE'],
    // A receipt relieves the account by its cash less its realized gain; balances are debits.
    relief: '-', sign: 1,
  },
  ap: {
    party: 'supplier', partyColumn: 'supplier_id', invoice: 'ap_invoice', document: 'ap_payment', documentDate: 'payment_date',
    allocation: 'ap_payment_allocation', documentColumn: 'payment_id', credit: 'ap_credit_note', creditAllocation: 'ap_credit_note_allocation', sources: ['AP_INVOICE', 'AP_PAYMENT', 'AP_CREDIT_NOTE', 'AP_APPLICATION', 'AP_REFUND', 'AP_CHEQUE_VOID', 'OPENING_BALANCE'],
    relief: '+', sign: -1,
  },
} as const;

/**
 * What each posted document dated on or before $2 leaves on a party's control account ($1 the
 * company), in the company's currency: rows (party_id, amount), receivables as debits and payables as credits.
 * Summed per party it is what the party owes (is owed); see the note at the top.
 */
export function partyMovementsSql(kind: 'ar' | 'ap'): string {
  const s = SIDES[kind];
  return `
       SELECT i.${s.partyColumn} AS party_id,
              COALESCE(i.total_func, ROUND(i.total_amount * COALESCE(i.exchange_rate, 1), 4)) AS amount
       FROM ${s.invoice} i
       WHERE i.legal_entity_id = $1 AND i.journal_id IS NOT NULL AND i.invoice_date <= $2::date
       UNION ALL
       SELECT d.${s.partyColumn},
              -(ROUND(d.amount * COALESCE(d.exchange_rate, 1), 4)
                ${s.relief} COALESCE((SELECT SUM(a.realized_fx) FROM ${s.allocation} a WHERE a.${s.documentColumn} = d.id
                  AND COALESCE(a.applied_on, d.${s.documentDate}) <= $2::date), 0))
       FROM ${s.document} d
       WHERE d.legal_entity_id = $1 AND d.journal_id IS NOT NULL AND d.${s.documentDate} <= $2::date
       UNION ALL
       -- A posted credit note takes its functional amount off the account; used later on another
       -- invoice at another rate, the exchange difference is booked on the account too.
       SELECT c.${s.partyColumn}, -(c.total_func
                ${s.relief} COALESCE((SELECT SUM(a.realized_fx) FROM ${s.creditAllocation} a WHERE a.credit_note_id = c.id AND a.applied_on <= $2::date), 0))
       FROM ${s.credit} c
       WHERE c.legal_entity_id = $1 AND c.status = 'POSTED' AND c.credit_date <= $2::date
       UNION ALL
       -- A refund puts the credit it pays back (at the rate it was left on the account at) back on the account.
       SELECT r.${s.partyColumn}, r.credit_func
       FROM party_refund r JOIN cash_transaction t ON t.id = r.cash_transaction_id
       WHERE r.legal_entity_id = $1 AND r.side = '${kind.toUpperCase()}' AND t.transaction_date <= $2::date
       UNION ALL
       -- A receipt (payment) whose cheque bounced (was cancelled) puts back all it took off: it cannot
       -- have been applied later or refunded.
       SELECT d.${s.partyColumn}, ROUND(d.amount * COALESCE(d.exchange_rate, 1), 4)
                ${s.relief} COALESCE((SELECT SUM(a.realized_fx) FROM ${s.allocation} a WHERE a.${s.documentColumn} = d.id), 0)
       FROM ${s.document} d
       WHERE d.legal_entity_id = $1 AND d.bounced_on <= $2::date`;
}

/** What a customer owes (ar) or a supplier is owed (ap) on posted documents, in the company's currency. */
export async function partyBalance(db: Queryable, entityId: string, kind: 'ar' | 'ap', partyId: string, asOf = '9999-12-31'): Promise<string> {
  const row = (await db.query(
    `SELECT COALESCE(SUM(x.amount), 0)::text AS amount FROM (${partyMovementsSql(kind)}) x WHERE x.party_id = $3`,
    [entityId, asOf, partyId]
  )).rows[0] as { amount: string } | undefined;
  return Money.toString(Money.fromString(row?.amount ?? '0'));
}

async function side(db: Queryable, entityId: string, asOf: string, kind: 'ar' | 'ap'): Promise<ReconciliationSide> {
  const s = SIDES[kind];
  const accounts = (await db.query(
    `SELECT a.id, a.code, a.name_en FROM account a
     WHERE a.id IN (SELECT account_id FROM ${s.party} WHERE legal_entity_id = $1 AND account_id IS NOT NULL)
     ORDER BY a.code`,
    [entityId]
  )).rows as Array<{ id: string; code: string; name_en: string }>;
  const ids = accounts.map((a) => a.id);

  const subledger = (await db.query(
    `SELECT p.account_id, SUM(x.amount)::text AS amount FROM (
${partyMovementsSql(kind)}
     ) x JOIN ${s.party} p ON p.id = x.party_id
     WHERE p.account_id IS NOT NULL
     GROUP BY p.account_id`,
    [entityId, asOf]
  )).rows as Array<{ account_id: string; amount: string }>;

  const ledger = (await db.query(
    `SELECT l.account_id, SUM(l.debit_func - l.credit_func)::text AS amount
     FROM journal_line l JOIN journal_header h ON h.id = l.journal_id
     WHERE h.legal_entity_id = $1 AND h.posted_at IS NOT NULL AND h.accounting_date <= $2::date AND l.account_id = ANY($3::uuid[])
     GROUP BY l.account_id`,
    [entityId, asOf, ids]
  )).rows as Array<{ account_id: string; amount: string }>;

  const others = (await db.query(
    `SELECT h.id, h.journal_number, h.accounting_date::text AS accounting_date, h.source, h.description, a.code,
            SUM(l.debit_func - l.credit_func)::text AS amount
     FROM journal_line l JOIN journal_header h ON h.id = l.journal_id JOIN account a ON a.id = l.account_id
     WHERE h.legal_entity_id = $1 AND h.posted_at IS NOT NULL AND h.accounting_date <= $2::date AND l.account_id = ANY($3::uuid[])
       AND h.source <> ALL($4::text[])
     GROUP BY h.id, a.code
     ORDER BY h.accounting_date, h.journal_number, a.code`,
    [entityId, asOf, ids, s.sources]
  )).rows as Array<{ id: string; journal_number: string; accounting_date: string; source: string; description: string | null; code: string; amount: string }>;

  const openInvoices = (await db.query(
    `SELECT count(*)::int AS n FROM ${s.invoice} i
     WHERE i.legal_entity_id = $1 AND i.journal_id IS NOT NULL AND i.invoice_date <= $2::date
       AND i.total_amount > ${appliedBySql(kind, 'i', '$2::date')}`,
    [entityId, asOf]
  )).rows as Array<{ n: number }>;

  // Shown in the side's natural direction: receivables as debits, payables as credits.
  const natural = (amount: string | undefined) => Money.mul(amount ?? '0', s.sign);
  const byAccount = (rows: Array<{ account_id: string; amount: string }>) => new Map(rows.map((r) => [r.account_id, r.amount]));
  const sub = byAccount(subledger);
  const led = byAccount(ledger);
  const accountRows = accounts.map((a) => {
    // The subledger is summed in the side's direction already: invoices add, receipts (payments) relieve.
    const subAmount = Money.fromString(sub.get(a.id) ?? '0');
    const ledAmount = natural(led.get(a.id));
    return {
      accountId: a.id, code: a.code, name: a.name_en,
      subledger: Money.toString(subAmount), ledger: Money.toString(ledAmount), difference: Money.toString(Money.sub(ledAmount, subAmount)),
    };
  });
  const openBalance = Money.sum(accountRows.map((a) => a.subledger));
  const ledgerBalance = Money.sum(accountRows.map((a) => a.ledger));
  const difference = Money.sub(ledgerBalance, openBalance);
  const otherEntries = others.map((o) => ({
    journalId: o.id, journalNumber: o.journal_number, accountingDate: o.accounting_date, source: o.source,
    description: o.description, accountCode: o.code, amount: Money.toString(natural(o.amount)),
  }));
  const otherEntriesTotal = Money.sum(otherEntries.map((o) => o.amount));
  return {
    invoiceCount: openInvoices[0]?.n ?? 0,
    openBalance: Money.toString(openBalance),
    ledgerBalance: Money.toString(ledgerBalance),
    difference: Money.toString(difference),
    accounts: accountRows,
    otherEntries,
    otherEntriesTotal: Money.toString(otherEntriesTotal),
    unexplained: Money.toString(Money.sub(difference, otherEntriesTotal)),
  };
}

export async function reconcileReceivablesAndPayables(db: Queryable, entityId: string, asOf: string): Promise<Reconciliation> {
  const entity = (await db.query('SELECT base_currency FROM legal_entity WHERE id = $1', [entityId])).rows[0] as { base_currency: string } | undefined;
  return {
    asOfDate: asOf,
    currency: String(entity?.base_currency ?? '').trim(),
    ar: await side(db, entityId, asOf, 'ar'),
    ap: await side(db, entityId, asOf, 'ap'),
  };
}
