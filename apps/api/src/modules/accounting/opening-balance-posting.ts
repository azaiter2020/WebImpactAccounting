/**
 * Posting a checked opening balance file, inside the caller's transaction. Everything is dated the
 * opening date and goes against the clearing account, in one journal (one per currency for invoices):
 *
 *   customer invoices  Dr receivable              Cr clearing
 *   supplier invoices  Dr clearing                Cr payable
 *   credit balances    the same accounts, the other way round
 *   stock              Dr inventory               Cr clearing
 *   assets             Dr cost                    Cr accumulated depreciation, Cr clearing (book value)
 *
 * The invoices, stock movements and assets are written as posted, each naming that journal. A credit
 * balance becomes a receipt (payment) with nothing applied yet, so it can be used on an invoice or
 * refunded as any other; it names no cash account, as no cash moved here.
 */
import { randomUUID } from 'node:crypto';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { Money, type MoneyInput } from '@impact-erp/domain';
import { lockIdempotencyKey } from '../../services/idempotency.js';
import { refusal } from '../../utils/refusal.js';
import { OPENING_METHOD, Refusal, createPostedJournal, type PostingLine } from '../ar-ap-cash/document-posting.js';
import { openingRestart } from '../assets-tax-payroll-projects/depreciation.js';
import { changeStockOf, lockStock } from '../sales-procurement-inventory/inventory-routes.js';
import type { OpeningChecked, ReadyAsset, ReadyInvoice, ReadyStock } from './opening-balance-check.js';
import type { OpeningKind } from './opening-balance-csv.js';

/** The source of every journal made here (the reconciliations know it). */
export const OPENING_SOURCE = 'OPENING_BALANCE';

export type OpeningBatch = { id: string; kind: OpeningKind; openingDate: string; clearingAccountId: string; createdBy: string; fileName: string };

/** Sums amounts by a key, in the order the keys first appear. */
function sumBy<T>(rows: T[], key: (r: T) => string, amount: (r: T) => MoneyInput): Array<[string, string]> {
  const sums = new Map<string, Money>();
  for (const row of rows) sums.set(key(row), Money.add(sums.get(key(row)) ?? Money.ZERO, amount(row)));
  return [...sums].map(([k, v]) => [k, Money.toString(v)]);
}

export async function postOpening(fastify: FastifyInstance, request: FastifyRequest, entityId: string, batch: OpeningBatch, checked: OpeningChecked): Promise<string[]> {
  const { tenantId } = request.tenantContext!;
  const db = fastify.pg;
  const journals: string[] = [];
  const journal = async (currency: string, rate: string, description: string, lines: PostingLine[]): Promise<string> => {
    const n = journals.length + 1;
    const made = await createPostedJournal(fastify, request, {
      entityId, accountingDate: batch.openingDate, transactionCurrency: currency, exchangeRate: rate, description,
      idempotencyKey: `opening-balance:${batch.id}:${n}`, source: OPENING_SOURCE, journalNumber: `OB-${batch.id.slice(0, 8)}-${n}`,
      documentReference: { openingBatchId: batch.id, kind: batch.kind, fileName: batch.fileName }, lines,
    });
    journals.push(made.id);
    return made.id;
  };

  const creditBalance = async (ar: boolean, r: ReadyInvoice, journalId: string) => {
    const [table, party, number, date] = ar ? ['ar_receipt', 'customer_id', 'receipt_number', 'receipt_date'] : ['ap_payment', 'supplier_id', 'payment_number', 'payment_date'];
    // Posted in a second step: written as posted at once, webhooks would hear of cash received (paid) today.
    const { id } = (await db.query(
      `INSERT INTO ${table} (tenant_id, legal_entity_id, ${party}, ${number}, ${date}, currency, amount, unapplied_amount, payment_method, reference, status, journal_id,
         idempotency_key, created_by, exchange_rate)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$7,$8,$9,'DRAFT',$10,$11,$12,$13) RETURNING id`,
      [tenantId, entityId, r.partyId, r.number, batch.openingDate, r.currency, r.amount, OPENING_METHOD, `Opening balance: credit of ${r.date}`, journalId,
        `opening-balance:${batch.id}:${r.line}`, batch.createdBy, r.rate]
    )).rows[0] as { id: string };
    await db.query(`UPDATE ${table} SET status = 'POSTED' WHERE id = $1`, [id]);
  };

  const invoices = async (ar: boolean, rows: ReadyInvoice[]) => {
    const table = ar ? 'ar_invoice' : 'ap_invoice';
    for (const currency of [...new Set(rows.map((r) => r.currency))]) {
      const mine = rows.filter((r) => r.currency === currency);
      const owed = ar ? 'debit' : 'credit';
      const other = ar ? 'credit' : 'debit';
      const journalId = await journal(currency, mine[0]!.rate, `Opening balances: unpaid ${ar ? 'customer' : 'supplier'} invoices${mine.some((r) => r.credit) ? ' and credits' : ''} (${currency})`, [
        ...mine.map((r): PostingLine => ({ accountId: r.accountId, side: r.credit ? other : owed, txn: r.amount, func: r.func, rate: r.rate, ...(ar ? { customerId: r.partyId } : { supplierId: r.partyId }) })),
        // The other side by rate, so each line's two amounts agree at its rate; credits apart, not netted.
        ...[false, true].flatMap((credit) => {
          const part = mine.filter((r) => r.credit === credit);
          return sumBy(part, (r) => r.rate, (r) => r.func).map(([rate, func]): PostingLine => ({
            accountId: batch.clearingAccountId, side: credit ? owed : other, rate, func, txn: Money.sum(part.filter((r) => r.rate === rate).map((r) => r.amount)),
          }));
        }),
      ]);
      for (const r of mine.filter((m) => m.credit)) await creditBalance(ar, r, journalId);
      for (const r of mine.filter((m) => !m.credit)) {
        const id = randomUUID();
        await db.query(
          `INSERT INTO ${table} (id, tenant_id, legal_entity_id, ${ar ? 'customer_id' : 'supplier_id'}, invoice_number, invoice_date, original_date, due_date, currency,
             subtotal, tax_amount, total_amount, status, journal_id, idempotency_key, created_by, exchange_rate, total_func${ar ? '' : ', supplier_reference'})
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,0,$10,'POSTED',$11,$12,$13,$14,$15${ar ? '' : ',$5'})`,
          [id, tenantId, entityId, r.partyId, r.number, batch.openingDate, r.date, r.dueDate, currency, r.amount, journalId, `opening-balance:${batch.id}:${r.line}`, batch.createdBy, r.rate, r.func]
        );
        await db.query(
          `INSERT INTO ${table}_line (invoice_id, line_number, description, quantity, unit_price, tax_amount, line_total, ${ar ? 'revenue_account_id' : 'expense_account_id'})
           VALUES ($1, 1, $2, 1, $3, 0, $3, $4)`,
          [id, `Opening balance: unpaid part of the invoice of ${r.date}`, r.amount, batch.clearingAccountId]
        );
      }
    }
  };

  const stock = async (rows: ReadyStock[]) => {
    const values = sumBy(rows, (r) => r.accountId, (r) => r.value).filter(([, v]) => Money.isPositive(v));
    const journalId = values.length === 0 ? null : await journal(checked.currency, '1', 'Opening balances: stock', [
      ...values.map(([accountId, v]): PostingLine => ({ accountId, side: 'debit', txn: v, func: v })),
      { accountId: batch.clearingAccountId, side: 'credit', txn: checked.total, func: checked.total },
    ]);
    // In one order, so two postings never wait for each other.
    for (const itemId of [...new Set(rows.map((r) => r.itemId))].sort()) await lockIdempotencyKey(db, 'inventory-item', entityId, itemId);
    for (const r of rows) {
      const quantity = Money.toString(r.quantity, 6);
      const value = Money.toString(r.value);
      const position = await lockStock(db, r.warehouseId, r.itemId);
      // Received since the check.
      if (!Money.isZero(position.quantity)) {
        throw new Refusal(409, refusal('opening_stock_moved', `Item ${r.item} already has movements in warehouse ${r.warehouse}`, { item: r.item, warehouse: r.warehouse }));
      }
      await changeStockOf(db, { tenantId, entityId }, position, r.warehouseId, r.itemId, quantity, value);
      await db.query(
        `INSERT INTO inventory_movement (tenant_id, legal_entity_id, movement_number, movement_date, movement_type, to_warehouse_id, item_id, quantity, unit_cost,
           reference_type, reference_id, status, journal_id, idempotency_key, created_by, quantity_change, value_change)
         VALUES ($1,$2,$3,$4,'OPENING',$5,$6,$7,$8,'opening_balance',$9,'POSTED',$10,$11,$12,$7,$13)`,
        [tenantId, entityId, `OB-${batch.id.slice(0, 8)}-${r.line}`, batch.openingDate, r.warehouseId, r.itemId, quantity, Money.toString(Money.div(value, quantity)),
          batch.id, journalId, `opening-balance:${batch.id}:${r.line}`, batch.createdBy, value]
      );
    }
  };

  const assets = async (rows: ReadyAsset[]) => {
    const line = (side: 'debit' | 'credit') => ([accountId, v]: [string, string]): PostingLine => ({ accountId, side, txn: v, func: v });
    const journalId = await journal(checked.currency, '1', 'Opening balances: fixed assets', [
      ...sumBy(rows, (r) => r.assetAccountId, (r) => r.cost).map(line('debit')),
      ...sumBy(rows.filter((r) => Money.isPositive(r.accumulated)), (r) => r.accumulatedAccountId!, (r) => r.accumulated).map(line('credit')),
      ...(Money.isPositive(checked.total) ? [line('credit')([batch.clearingAccountId, checked.total])] : []),
    ]);
    for (const r of rows) {
      const restart = openingRestart({ method: r.method, inServiceDate: r.inService, usefulLifeMonths: r.usefulLifeMonths }, batch.openingDate, r.accumulated);
      await db.query(
        `INSERT INTO fixed_asset (tenant_id, legal_entity_id, category_id, asset_number, name, acquisition_date, in_service_date, acquisition_cost, accumulated_depreciation,
           residual_value, current_book_value, status, journal_id, idempotency_key, created_by, total_units, rebase_accumulated, rebase_months, opening_date, opening_accumulated_depreciation)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,'ACTIVE',$12,$13,$14,$15,$16,$17,$18,$9)`,
        [tenantId, entityId, r.categoryId, r.number, r.name, r.acquired, r.inService, r.cost, r.accumulated, r.residual, Money.toString(Money.sub(r.cost, r.accumulated)),
          journalId, `opening-balance:${batch.id}:${r.line}`, batch.createdBy, r.remainingUnits, restart.rebaseAccumulated, restart.rebaseMonths, batch.openingDate]
      );
    }
  };

  if (batch.kind === 'CUSTOMER_INVOICES') await invoices(true, checked.invoices);
  else if (batch.kind === 'SUPPLIER_INVOICES') await invoices(false, checked.invoices);
  else if (batch.kind === 'STOCK') await stock(checked.stock);
  else await assets(checked.assets);
  return journals;
}
