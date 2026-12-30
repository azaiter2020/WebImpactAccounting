/**
 * An opening balance file checked against the company: its customers, suppliers, items, warehouses and
 * asset categories, the accounts they post to, and numbers already used. Run when a file is loaded and
 * again when it is posted, so what changed in between is caught. `Refusal` is thrown for what stops the
 * whole file (its date, its clearing account); problems of single rows are returned.
 */
import { Money } from '@impact-erp/domain';
import { refusal } from '../../utils/refusal.js';
import { currenciesNotInUse } from '../masterdata/currencies-in-use.js';
import { Refusal } from '../ar-ap-cash/document-posting.js';
import { storedRate } from '../ar-ap-cash/document-fx.js';
import { monthsInService } from '../assets-tax-payroll-projects/depreciation.js';
import { functionalAmount } from './journal-currency.js';
import { openingFromCsv, type OpeningAsset, type OpeningInvoice, type OpeningKind, type OpeningProblem, type OpeningStock } from './opening-balance-csv.js';

export type Db = { query: (text: string, params?: unknown[]) => Promise<{ rows: unknown[] }> };
export type OpeningInput = { tenantId: string; entityId: string; kind: OpeningKind; openingDate: string; clearingAccountId: string; csv: string };

/** An unpaid invoice, or a credit balance (no due date). */
export type ReadyInvoice = OpeningInvoice & { partyId: string; accountId: string; currency: string; rate: string; func: string };
export type ReadyStock = OpeningStock & { itemId: string; warehouseId: string; accountId: string };
export type ReadyAsset = OpeningAsset & {
  categoryId: string; assetAccountId: string; accumulatedAccountId: string | null; method: string; usefulLifeMonths: number;
};
/** A row as the screen lists it. */
export type OpeningPreview = {
  line: number; reference: string; name: string; date: string | null; dueDate: string | null; currency: string; amount: string;
  quantity: string | null; depreciation: string | null;
  /** In the company's currency: owed (negative, as `amount`, for a credit balance), the stock's value, or the book value. */
  total: string;
};
export type OpeningChecked = {
  currency: string; preview: OpeningPreview[]; problems: OpeningProblem[]; total: string;
  invoices: ReadyInvoice[]; stock: ReadyStock[]; assets: ReadyAsset[];
};

/** The opening date is in a period that takes postings. */
async function checkDate(db: Db, entityId: string, day: string) {
  const period = (await db.query(
    `SELECT p.state FROM period p JOIN fiscal_calendar f ON f.id = p.fiscal_calendar_id
     WHERE f.legal_entity_id = $1 AND p.start_date <= $2::date AND p.end_date >= $2::date ORDER BY p.start_date DESC LIMIT 1`, [entityId, day]
  )).rows[0] as { state: string } | undefined;
  if (!period) throw new Refusal(422, refusal('period_missing_on', `No fiscal period covers ${day}`, { day }));
  if (!['OPEN', 'SOFT_CLOSE'].includes(period.state)) {
    throw new Refusal(409, refusal('period_not_open_on', `The period covering ${day} is ${period.state}: nothing can be posted to it`, { day, state: period.state }));
  }
}

/** The clearing account: a balance sheet account of the company, open for posting, that no customer, supplier, stock or asset posts to. */
async function checkClearing(db: Db, entityId: string, accountId: string, day: string) {
  const account = (await db.query(
    `SELECT a.code, a.account_type, a.is_active AND a.active_from <= $3::date AND (a.active_to IS NULL OR a.active_to >= $3::date) AS is_active, a.blocked_for_posting,
            a.is_control_account
              OR EXISTS (SELECT 1 FROM customer c WHERE c.legal_entity_id = $1 AND c.account_id = a.id)
              OR EXISTS (SELECT 1 FROM supplier s WHERE s.legal_entity_id = $1 AND s.account_id = a.id)
              OR EXISTS (SELECT 1 FROM item i WHERE i.legal_entity_id = $1 AND i.inventory_account_id = a.id)
              OR EXISTS (SELECT 1 FROM asset_category k WHERE k.legal_entity_id = $1 AND a.id IN (k.asset_account_id, k.accumulated_depreciation_account_id)) AS in_use
     FROM account a JOIN chart_of_accounts coa ON coa.id = a.chart_of_accounts_id WHERE coa.legal_entity_id = $1 AND a.id = $2`, [entityId, accountId, day]
  )).rows[0] as { code: string; account_type: string; is_active: boolean; blocked_for_posting: boolean; in_use: boolean } | undefined;
  if (!account) throw new Refusal(400, refusal('opening_clearing_other', 'The clearing account is not an account of this company'));
  if (!account.is_active || account.blocked_for_posting) {
    throw new Refusal(400, refusal('opening_clearing_closed', `Account ${account.code} is inactive on ${day} or blocked for posting`, { account: account.code, day }));
  }
  if (!['ASSET', 'LIABILITY', 'EQUITY'].includes(account.account_type) || account.in_use) {
    throw new Refusal(400, refusal('opening_clearing_kind',
      `Account ${account.code} cannot clear opening balances: choose a balance sheet account that customers, suppliers, stock and assets do not post to`, { account: account.code }));
  }
}

type PartyRow = { id: string; code: string; name: string; is_active: boolean; payment_term_days: number | null; account_id: string | null };
type ItemRow = { id: string; code: string; name: string; is_active: boolean; item_type: string; valuation_method: string; inventory_account_id: string | null };
type WarehouseRow = { id: string; code: string; is_active: boolean };
type CategoryRow = {
  id: string; code: string; depreciation_method: string; useful_life_months: number; asset_account_id: string | null; accumulated_depreciation_account_id: string | null;
};
/** What the company has, by code in any case. */
const byCode = <T extends { code: string }>(rows: unknown[]) => new Map((rows as T[]).map((r) => [r.code.toLowerCase(), r]));
const keys = (rows: unknown[]) => new Set((rows as Array<{ key: string }>).map((r) => r.key));

export async function checkOpening(db: Db, input: OpeningInput): Promise<OpeningChecked> {
  const { entityId, tenantId, kind, openingDate } = input;
  const base = ((await db.query('SELECT base_currency FROM legal_entity WHERE id = $1', [entityId])).rows[0] as { base_currency: string } | undefined)?.base_currency.trim();
  if (!base) throw new Refusal(404, refusal('entity_not_found', 'Legal entity not found'));
  await checkDate(db, entityId, openingDate);
  await checkClearing(db, entityId, input.clearingAccountId, openingDate);

  const { rows, problems } = openingFromCsv(kind, input.csv);
  const out: OpeningChecked = { currency: base, preview: [], problems, total: '0.0000', invoices: [], stock: [], assets: [] };
  const fail = (line: number, subject: string, code: string, message: string, details: Record<string, string | number> = {}) => { problems.push({ line, subject, code, message, details }); };
  const later = (line: number, subject: string, column: string, day: string) =>
    fail(line, subject, 'opening_after_date', `${column} ${day} is after the opening date ${openingDate}`, { column, value: day, day: openingDate });

  if (kind === 'CUSTOMER_INVOICES' || kind === 'SUPPLIER_INVOICES') {
    const ar = kind === 'CUSTOMER_INVOICES';
    const parties = byCode<PartyRow>((await db.query(
      `SELECT p.id, p.code, p.name, p.is_active, p.payment_term_days, p.account_id FROM ${ar ? 'customer' : 'supplier'} p WHERE p.legal_entity_id = $1`, [entityId]
    )).rows);
    const used = keys((await db.query(
      ar ? 'SELECT lower(invoice_number) AS key FROM ar_invoice WHERE legal_entity_id = $1'
        : `SELECT supplier_id || ' ' || lower(invoice_number) AS key FROM ap_invoice WHERE legal_entity_id = $1
           UNION SELECT supplier_id || ' ' || lower(btrim(supplier_reference)) FROM ap_invoice WHERE legal_entity_id = $1 AND supplier_reference IS NOT NULL`, [entityId]
    )).rows);
    // A credit is kept as a receipt (payment), whose numbers are the company's own on both sides.
    const usedCredits = keys((await db.query(
      `SELECT lower(${ar ? 'receipt_number' : 'payment_number'}) AS key FROM ${ar ? 'ar_receipt' : 'ap_payment'} WHERE legal_entity_id = $1`, [entityId]
    )).rows);
    const foreign = [...new Set(rows.invoices.map((r) => r.currency).filter((c): c is string => c !== null && c !== base))];
    const unused = foreign.length ? await currenciesNotInUse(db as never, tenantId, foreign) : [];
    for (const row of rows.invoices) {
      const party = parties.get(row.party.toLowerCase());
      if (!party) { fail(row.line, row.number, ar ? 'opening_no_customer' : 'opening_no_supplier', `No ${ar ? 'customer' : 'supplier'} ${row.party} in this company`, { value: row.party }); continue; }
      if (!party.is_active) { fail(row.line, row.number, 'party_inactive', `${party.name} is inactive`, { name: party.name }); continue; }
      if (!party.account_id) { fail(row.line, row.number, 'opening_party_account', `${party.name} has no ${ar ? 'receivable' : 'payable'} account`, { name: party.name }); continue; }
      if (row.credit) {
        if (usedCredits.has(row.number.toLowerCase())) {
          fail(row.line, row.number, 'opening_credit_used', `${row.number} is already the number of a ${ar ? 'receipt' : 'payment'}: give this credit another`, { value: row.number }); continue;
        }
        usedCredits.add(row.number.toLowerCase());
      } else if (used.has(ar ? row.number.toLowerCase() : `${party.id} ${row.number.toLowerCase()}`)) { fail(row.line, row.number, 'opening_invoice_used', `Invoice ${row.number} is already entered`, { value: row.number }); continue; }
      if (row.date > openingDate) { later(row.line, row.number, 'invoice_date', row.date); continue; }
      const currency = row.currency ?? base;
      if (unused.includes(currency)) { fail(row.line, row.number, 'currency_not_used', `Not a currency this company uses: ${currency}`, { currencies: currency }); continue; }
      if (currency !== base && !row.rate) { fail(row.line, row.number, 'opening_rate_needed', `A ${currency} invoice needs its rate to ${base}`, { currency, base }); continue; }
      if (currency === base && row.rate && !Money.eq(row.rate, 1)) { fail(row.line, row.number, 'opening_rate_base', `A ${currency} invoice has rate 1`, { currency }); continue; }
      const rate = (storedRate(currency === base ? '1' : row.rate!) as { rate: string }).rate;
      const due = row.credit ? null : row.dueDate ?? ((await db.query("SELECT to_char($1::date + $2::int, 'YYYY-MM-DD') AS day", [row.date, party.payment_term_days ?? 0])).rows[0] as { day: string }).day;
      const func = functionalAmount(row.amount, rate);
      out.invoices.push({ ...row, partyId: party.id, accountId: party.account_id, currency, rate, dueDate: due, func });
      const signed = (amount: string) => Money.toString(row.credit ? Money.sub(0, amount) : amount);
      out.preview.push({ line: row.line, reference: row.number, name: party.name, date: row.date, dueDate: due, currency, amount: signed(row.amount), quantity: null, depreciation: null, total: signed(func) });
    }
  } else if (kind === 'STOCK') {
    const items = byCode<ItemRow>((await db.query('SELECT id, code, name, is_active, item_type, valuation_method, inventory_account_id FROM item WHERE legal_entity_id = $1', [entityId])).rows);
    const warehouses = byCode<WarehouseRow>((await db.query('SELECT id, code, is_active FROM warehouse WHERE legal_entity_id = $1', [entityId])).rows);
    // Stock is loaded into an empty place: the running average depends on the order of movements, and a file loaded twice would double it.
    const moved = keys((await db.query(
      `SELECT DISTINCT m.item_id || ' ' || w.id AS key FROM inventory_movement m JOIN warehouse w ON w.id IN (m.from_warehouse_id, m.to_warehouse_id)
       WHERE m.legal_entity_id = $1 AND m.status = 'POSTED'`, [entityId]
    )).rows);
    for (const row of rows.stock) {
      const item = items.get(row.item.toLowerCase());
      if (!item) { fail(row.line, row.item, 'opening_no_item', `No item ${row.item} in this company`, { value: row.item }); continue; }
      if (!item.is_active) { fail(row.line, row.item, 'item_inactive', `Item ${item.code} is not active`, { item: item.code }); continue; }
      if (item.item_type !== 'STOCK') { fail(row.line, row.item, 'item_not_stock', `Item ${item.code} is not a stock item: it has no stock to move`, { item: item.code }); continue; }
      if (item.valuation_method !== 'WEIGHTED_AVERAGE') {
        fail(row.line, row.item, 'item_valuation_unsupported', `Item ${item.code} is costed by ${item.valuation_method}: only weighted average costing is available so far`, { item: item.code, method: item.valuation_method }); continue;
      }
      if (!item.inventory_account_id) { fail(row.line, row.item, 'item_no_inventory_account', `Item ${item.code} has no inventory account`, { item: item.code }); continue; }
      const warehouse = warehouses.get(row.warehouse.toLowerCase());
      if (!warehouse) { fail(row.line, row.item, 'opening_no_warehouse', `No warehouse ${row.warehouse} in this company`, { value: row.warehouse }); continue; }
      if (!warehouse.is_active) { fail(row.line, row.item, 'warehouse_inactive', `Warehouse ${warehouse.code} is not active`, { warehouse: warehouse.code }); continue; }
      if (moved.has(`${item.id} ${warehouse.id}`)) {
        fail(row.line, row.item, 'opening_stock_moved', `Item ${item.code} already has movements in warehouse ${warehouse.code}`, { item: item.code, warehouse: warehouse.code }); continue;
      }
      out.stock.push({ ...row, itemId: item.id, warehouseId: warehouse.id, accountId: item.inventory_account_id });
      out.preview.push({
        line: row.line, reference: item.code, name: `${item.name} · ${warehouse.code}`, date: null, dueDate: null, currency: base,
        amount: Money.toString(row.value), quantity: Money.toString(row.quantity, 6), depreciation: null, total: Money.toString(row.value),
      });
    }
  } else {
    const categories = byCode<CategoryRow>((await db.query(
      `SELECT id, code, depreciation_method, useful_life_months, asset_account_id, accumulated_depreciation_account_id FROM asset_category WHERE legal_entity_id = $1`, [entityId]
    )).rows);
    const used = keys((await db.query('SELECT lower(asset_number) AS key FROM fixed_asset WHERE legal_entity_id = $1', [entityId])).rows);
    for (const row of rows.assets) {
      const category = categories.get(row.category.toLowerCase());
      if (!category) { fail(row.line, row.number, 'opening_no_category', `No asset category ${row.category} in this company`, { value: row.category }); continue; }
      if (used.has(row.number.toLowerCase())) { fail(row.line, row.number, 'asset_number_taken', `Asset ${row.number} already exists`, { number: row.number }); continue; }
      if (row.acquired > openingDate) { later(row.line, row.number, 'acquisition_date', row.acquired); continue; }
      if (!category.asset_account_id || (Money.isPositive(row.accumulated) && !category.accumulated_depreciation_account_id)) {
        fail(row.line, row.number, 'opening_category_accounts', `Category ${category.code} has no asset or accumulated depreciation account`, { category: category.code }); continue;
      }
      const left = Money.sub(Money.sub(row.cost, row.accumulated), row.residual);
      const byUnits = category.depreciation_method === 'UNITS_OF_PRODUCTION';
      if (byUnits && (row.remainingUnits === null || Money.isZero(row.remainingUnits))) {
        fail(row.line, row.number, 'opening_units_needed', 'An asset depreciated by units needs its remaining units'); continue;
      }
      if (!byUnits && row.remainingUnits !== null) { fail(row.line, row.number, 'opening_units_not_applicable', 'Remaining units apply only to assets depreciated by units'); continue; }
      const months = monthsInService(row.inService, openingDate);
      if (!byUnits && Money.isPositive(left) && months >= category.useful_life_months) {
        fail(row.line, row.number, 'opening_life_over', `Its ${category.useful_life_months}-month life is over by the opening date, but ${Money.toString(left)} is not depreciated: correct the figures, or use a category with a longer life`,
          { months: category.useful_life_months, amount: Money.toString(left) }); continue;
      }
      out.assets.push({
        ...row, categoryId: category.id, assetAccountId: category.asset_account_id, accumulatedAccountId: category.accumulated_depreciation_account_id ?? null,
        method: category.depreciation_method, usefulLifeMonths: category.useful_life_months,
      });
      out.preview.push({
        line: row.line, reference: row.number, name: row.name, date: row.acquired, dueDate: null, currency: base, amount: Money.toString(row.cost), quantity: null,
        depreciation: Money.toString(row.accumulated), total: Money.toString(Money.sub(row.cost, row.accumulated)),
      });
    }
  }
  problems.sort((a, b) => a.line - b.line);
  out.total = Money.toString(Money.sum(out.preview.map((p) => p.total)));
  return out;
}
