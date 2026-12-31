import type { FastifyInstance, FastifyRequest } from 'fastify';
import { Money } from '@impact-erp/domain';
import { settledFuncSql } from './credit-notes.js';
import { takeSeriesNumber } from './document-series.js';
import { settle, type OpenInvoice } from './document-fx.js';
import { Refusal, createPostedJournal, documentRate, realizedFxAccounts, type GivenRate, type PostingLine } from './document-posting.js';
import { lockIdempotencyKey } from '../../services/idempotency.js';
import { refusal } from '../../utils/refusal.js';

/**
 * A customer receipt or supplier payment, recorded and posted. Used by the
 * receipt/payment routes and by supplier payment runs, so both check and post
 * the same way.
 */
export type SettlementKind = 'receipt' | 'payment';

export interface SettlementParty { id: string; name: string; accountId: string }
export interface SettlementCashAccount { id: string; code: string; glAccountId: string; currency: string }

/** The customer or supplier being settled; refused when missing, inactive or without a control account. */
export async function settlementParty(fastify: FastifyInstance, kind: SettlementKind, entityId: string, partyId: string): Promise<SettlementParty> {
  const ar = kind === 'receipt';
  const party = await fastify.pg.query(
    `SELECT id, name, account_id, is_active${ar ? '' : ', payment_hold, payment_hold_reason'} FROM ${ar ? 'customer' : 'supplier'} WHERE id = $1 AND legal_entity_id = $2`,
    [partyId, entityId]
  );
  const row = party.rows[0];
  if (!row) throw new Refusal(404, refusal(ar ? 'customer_not_found' : 'supplier_not_found', ar ? 'Customer not found' : 'Supplier not found'));
  if (!row.is_active) throw new Refusal(400, refusal('party_inactive', `${row.name} is inactive`, { name: row.name }));
  if (!row.account_id) {
    throw new Refusal(400, refusal(ar ? 'customer_no_account' : 'supplier_no_account', ar ? 'Customer has no receivable account' : 'Supplier has no payable account'));
  }
  if (!ar && row.payment_hold) {
    throw new Refusal(409, refusal('supplier_payment_hold', `${row.name} is on payment hold: ${row.payment_hold_reason}`, { name: row.name, reason: row.payment_hold_reason }));
  }
  return { id: row.id, name: row.name, accountId: row.account_id };
}

/** The cash or bank account the money moves through; refused when missing, retired or in another currency. */
export async function settlementCashAccount(fastify: FastifyInstance, entityId: string, cashAccountId: string, currency: string): Promise<SettlementCashAccount> {
  const found = await fastify.pg.query(
    'SELECT id, code, gl_account_id, currency, is_active FROM cash_account WHERE id = $1 AND legal_entity_id = $2',
    [cashAccountId, entityId]
  );
  const row = found.rows[0];
  if (!row) throw new Refusal(404, refusal('cash_account_not_found', 'Cash account not found'));
  if (!row.is_active) throw new Refusal(400, refusal('cash_account_inactive', `Cash account ${row.code} is retired`, { account: row.code }));
  const cashCurrency = String(row.currency).trim();
  if (cashCurrency !== currency) {
    throw new Refusal(400, refusal('cash_account_currency', `Cash account ${row.code} is in ${cashCurrency}, not ${currency}`,
      { account: row.code, accountCurrency: cashCurrency, currency }));
  }
  return { id: row.id, code: row.code, glAccountId: row.gl_account_id, currency: cashCurrency };
}

export interface SettlementInput {
  kind: SettlementKind;
  entityId: string;
  party: SettlementParty;
  cashAccount: SettlementCashAccount;
  number: string;
  date: string;
  currency: string;
  amount: string;
  paymentMethod: string;
  reference: string | null;
  /** Paid by cheque: its number, bank and the date it is drawn for (null: not a cheque, or not recorded). */
  cheque?: { number: string; bank: string | null; dueDate: string | null } | null;
  allocations: Array<{ invoiceId: string; amount: string }>;
  idempotencyKey: string;
  rate: GivenRate;
}

export interface SettlementResult { id: string; number: string; status: string; journalId: string; exchangeRate: string; realizedFx: string }

/**
 * Records and posts the receipt or payment. Run it inside a transaction: it locks
 * the idempotency key and the invoices, so the same document arriving twice
 * returns the first one, and two settlements of one invoice wait for each other.
 */
export async function recordSettlement(fastify: FastifyInstance, request: FastifyRequest, input: SettlementInput): Promise<SettlementResult> {
  const ar = input.kind === 'receipt';
  const db = fastify.pg;
  const { entityId, allocations } = input;
  const amount = Money.round(input.amount);
  const allocationTotal = Money.sum(allocations.map((allocation) => Money.round(allocation.amount)));
  if (Money.gt(allocationTotal, amount)) {
    throw new Refusal(400, refusal(`allocation_exceeds_${input.kind}`, `Allocation total exceeds ${input.kind} amount`));
  }
  if (new Set(allocations.map((a) => a.invoiceId)).size !== allocations.length) {
    throw new Refusal(400, refusal('invoice_allocated_twice', 'An invoice is allocated more than once'));
  }

  const table = ar ? 'ar_receipt' : 'ap_payment';
  const invoiceTable = ar ? 'ar_invoice' : 'ap_invoice';
  const allocationTable = ar ? 'ar_receipt_allocation' : 'ap_payment_allocation';
  const documentColumn = ar ? 'receipt_id' : 'payment_id';
  const partyColumn = ar ? 'customer_id' : 'supplier_id';
  const partyId = input.party.id;
  const partyRef = ar ? { customerId: partyId } : { supplierId: partyId };

  await lockIdempotencyKey(db, table, entityId, input.idempotencyKey);
  const existing = await db.query(
    `SELECT id, ${ar ? 'receipt_number' : 'payment_number'} AS number, status, journal_id, exchange_rate::text AS exchange_rate,
            (SELECT COALESCE(SUM(realized_fx), 0)::text FROM ${allocationTable} WHERE ${documentColumn} = d.id) AS realized_fx
     FROM ${table} d WHERE legal_entity_id = $1 AND idempotency_key = $2`,
    [entityId, input.idempotencyKey]
  );
  if (existing.rows.length > 0) {
    const row = existing.rows[0];
    return { id: row.id, number: row.number, status: row.status, journalId: row.journal_id, exchangeRate: row.exchange_rate, realizedFx: Money.toString(row.realized_fx) };
  }

  const rate = await documentRate(fastify, entityId, input.currency, input.date, input.rate, true);
  const docRate = rate.rate!;

  // The invoices, locked: their open amounts and rates decide the settlement.
  // Locked in one order (by id) first, whatever order the allocations come in,
  // so two settlements of the same invoices wait for each other, not deadlock.
  await db.query(
    `SELECT id FROM ${invoiceTable} WHERE id = ANY($1::uuid[]) AND legal_entity_id = $2 ORDER BY id FOR UPDATE`,
    [allocations.map((a) => a.invoiceId), entityId]
  );
  const open: OpenInvoice[] = [];
  for (const allocation of allocations) {
    const found = await db.query(
      `SELECT i.id, i.invoice_number, i.currency, i.status, i.total_amount::text AS total, i.paid_amount::text AS paid,
              i.exchange_rate::text AS rate, i.total_func::text AS total_func,
              ${settledFuncSql(ar ? 'ar' : 'ap')}::text AS settled_func
       FROM ${invoiceTable} i WHERE i.id = $1 AND i.${partyColumn} = $2 AND i.legal_entity_id = $3 FOR UPDATE`,
      [allocation.invoiceId, partyId, entityId]
    );
    const invoice = found.rows[0];
    if (!invoice) throw new Refusal(404, refusal('invoice_not_found', `${ar ? 'Receivable' : 'Payable'} invoice not found`));
    if (invoice.status !== 'POSTED') {
      throw new Refusal(400, refusal('invoice_not_open', `Invoice ${invoice.invoice_number} is ${String(invoice.status).toLowerCase()}: only a posted, unpaid invoice is settled`,
        { invoice: invoice.invoice_number, documentStatus: String(invoice.status) }));
    }
    if (String(invoice.currency).trim() !== input.currency) {
      throw new Refusal(400, refusal('invoice_currency', `Invoice ${invoice.invoice_number} is in ${String(invoice.currency).trim()}, not ${input.currency}`,
        { invoice: invoice.invoice_number, invoiceCurrency: String(invoice.currency).trim(), currency: input.currency }));
    }
    const allocated = Money.round(allocation.amount);
    if (Money.gt(allocated, Money.sub(invoice.total, invoice.paid))) {
      throw new Refusal(400, refusal('allocation_exceeds_open', `${ar ? 'Receipt' : 'Payment'} allocation exceeds open invoice amount`, { invoice: invoice.invoice_number }));
    }
    open.push({
      invoiceId: invoice.id, amount: Money.toString(allocated), rate: invoice.rate, total: invoice.total,
      totalFunc: invoice.total_func, paid: invoice.paid, settledFunc: invoice.settled_func,
    });
  }
  const settlement = settle(ar ? 'receivable' : 'payable', Money.toString(amount), docRate, open);
  const fxAccounts = Money.isZero(settlement.realizedFx) ? null : await realizedFxAccounts(fastify, entityId);

  // Left empty: the next number of the company's series, taken in this transaction.
  const number = input.number || await takeSeriesNumber(db as never, entityId, ar ? 'AR_RECEIPT' : 'AP_PAYMENT', input.date);
  if (!number) {
    throw new Refusal(400, ar ? refusal('receipt_number_needed', 'Give the receipt a number: the company has no numbering series for receipts')
      : refusal('payment_number_needed', 'Give the payment a number: the company has no numbering series for payments'));
  }
  const header = await db.query(
    `INSERT INTO ${table} (
      tenant_id, legal_entity_id, ${partyColumn}, ${ar ? 'receipt_number, receipt_date' : 'payment_number, payment_date'}, currency,
      amount, unapplied_amount, payment_method, reference, status, idempotency_key, created_by, exchange_rate, exchange_rate_id, cash_account_id,
      cheque_number, cheque_bank, cheque_due_date
    ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,'POSTED',$11,$12,$13,$14,$15,$16,$17,$18)
    RETURNING id, status`,
    [
      request.tenantContext!.tenantId, entityId, partyId, number, input.date, input.currency,
      Money.toString(amount), Money.toString(Money.sub(amount, allocationTotal)), input.paymentMethod, input.reference,
      input.idempotencyKey, request.tenantContext!.userId, docRate, rate.rateId, input.cashAccount.id,
      input.cheque?.number ?? null, input.cheque?.bank ?? null, input.cheque?.dueDate ?? null,
    ]
  );
  const documentId = header.rows[0].id;
  for (const allocation of settlement.allocations) {
    await db.query(
      `INSERT INTO ${allocationTable} (${documentColumn}, invoice_id, amount, created_by, settled_func, realized_fx) VALUES ($1,$2,$3,$4,$5,$6)`,
      [documentId, allocation.invoiceId, allocation.amount, request.tenantContext!.userId, allocation.settledFunc, allocation.realizedFx]
    );
    await db.query(
      `UPDATE ${invoiceTable} SET paid_amount = paid_amount + $1,
         status = CASE WHEN paid_amount + $1 >= total_amount THEN 'PAID' ELSE 'POSTED' END, updated_at = NOW() WHERE id = $2`,
      [allocation.amount, allocation.invoiceId]
    );
  }

  // Cash at the document's rate; the customer's/supplier's account relieved at each invoice's rate.
  const partySide = ar ? 'credit' : 'debit';
  const partyAccount = input.party.accountId;
  const lines: PostingLine[] = [
    { accountId: input.cashAccount.glAccountId, side: ar ? 'debit' : 'credit', txn: Money.toString(amount), func: settlement.cashFunc },
    ...settlement.allocations.map((a, index): PostingLine => ({
      accountId: partyAccount, side: partySide, txn: a.amount, func: a.settledFunc, rate: open[index]!.rate, ...partyRef,
    })),
    ...(settlement.unapplied ? [{ accountId: partyAccount, side: partySide, txn: settlement.unapplied.txn, func: settlement.unapplied.func, ...partyRef } as PostingLine] : []),
  ];
  if (fxAccounts) {
    const gain = Money.isPositive(settlement.realizedFx);
    lines.push({
      accountId: gain ? fxAccounts.gain : fxAccounts.loss, side: gain ? 'credit' : 'debit',
      func: Money.toString(Money.abs(settlement.realizedFx)),
    });
  }
  const journal = await createPostedJournal(fastify, request, {
    entityId,
    accountingDate: input.date,
    transactionCurrency: input.currency,
    exchangeRate: docRate,
    description: `${ar ? 'Customer receipt' : 'Supplier payment'} ${number}`,
    idempotencyKey: `${ar ? 'ar-receipt' : 'ap-payment'}-post:${documentId}`,
    source: ar ? 'AR_RECEIPT' : 'AP_PAYMENT',
    documentReference: ar ? { receiptId: documentId, receiptNumber: number } : { paymentId: documentId, paymentNumber: number },
    lines,
  });
  await db.query(`UPDATE ${table} SET journal_id = $1 WHERE id = $2`, [journal.id, documentId]);
  return { id: documentId, number, status: header.rows[0].status, journalId: journal.id, exchangeRate: docRate, realizedFx: settlement.realizedFx };
}
