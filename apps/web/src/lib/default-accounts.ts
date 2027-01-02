/**
 * The accounts and tax codes an invoice line takes when nobody chooses others (Settings › Default accounts,
 * GET/PUT /entities/:entityId/default-accounts), and how a form fills them in: an item's own first, else the
 * company's. Only what is empty, or still what was filled in before, is filled; anything chosen by hand stays.
 */
import { readApiError } from './api-error';
import { parseAmount } from './amounts';
import { emptyInvoiceLine, movesStock, type InvoiceForm, type InvoiceLineForm, type Kind, type LineItem } from './ar-ap';
import { canTakePostings, type Account } from './fx-revaluation';
import { lineTaxCodes, type LineTaxCode } from './invoice-tax';

export const DEFAULT_ACCOUNT_FIELDS = [
  'salesAccountId', 'salesTaxAccountId', 'salesTaxCodeId', 'purchaseAccountId', 'purchaseTaxAccountId', 'purchaseTaxCodeId', 'inventoryAccountId', 'cogsAccountId',
] as const;
export type DefaultAccountField = (typeof DEFAULT_ACCOUNT_FIELDS)[number];
export type DefaultAccounts = Record<DefaultAccountField, string | null>;
/** With how many stock items have no inventory or cost of sales account yet. */
export type SavedDefaultAccounts = DefaultAccounts & { itemsWithoutAccounts: number };

export const NO_DEFAULT_ACCOUNTS = Object.fromEntries(DEFAULT_ACCOUNT_FIELDS.map((f) => [f, null])) as DefaultAccounts;

/** The account types each takes; a field left out is a tax code (the API checks the same). */
export const DEFAULT_ACCOUNT_TYPES: Partial<Record<DefaultAccountField, readonly string[]>> = {
  salesAccountId: ['REVENUE'], salesTaxAccountId: ['LIABILITY', 'ASSET'], purchaseAccountId: ['EXPENSE', 'ASSET'], purchaseTaxAccountId: ['LIABILITY', 'ASSET'],
  inventoryAccountId: ['ASSET'], cogsAccountId: ['EXPENSE'],
};

type Fetch = typeof fetch;
const url = (entityId: string) => `/api/v1/entities/${encodeURIComponent(entityId)}/default-accounts`;
const authorized = (token: string | null): Record<string, string> => (token ? { Authorization: `Bearer ${token}` } : {});
const readSaved = (body: Partial<SavedDefaultAccounts>): SavedDefaultAccounts => ({
  ...(Object.fromEntries(DEFAULT_ACCOUNT_FIELDS.map((f) => [f, body[f] ?? null])) as DefaultAccounts), itemsWithoutAccounts: body.itemsWithoutAccounts ?? 0,
});

export async function getDefaultAccounts(token: string | null, entityId: string, fetcher: Fetch = fetch): Promise<SavedDefaultAccounts> {
  const response = await fetcher(url(entityId), { headers: authorized(token), cache: 'no-store' });
  if (!response.ok) throw await readApiError(response, 'Unable to load the default accounts');
  return readSaved(await response.json());
}

/** Saves them all. `fillItems`: also give the inventory and cost of sales accounts to the stock items that have none. */
export async function saveDefaultAccounts(
  token: string | null, entityId: string, input: DefaultAccounts & { fillItems: boolean }, fetcher: Fetch = fetch,
): Promise<{ saved: SavedDefaultAccounts; itemsFilled: number }> {
  const response = await fetcher(url(entityId), {
    method: 'PUT', headers: { ...authorized(token), 'Content-Type': 'application/json' }, body: JSON.stringify(input), cache: 'no-store',
  });
  if (!response.ok) throw await readApiError(response, 'Unable to save the default accounts');
  const body = await response.json() as Partial<SavedDefaultAccounts> & { itemsFilled?: number };
  return { saved: readSaved(body), itemsFilled: body.itemsFilled ?? 0 };
}

/** A tax code as it stands on a date: itself, else the version of the same code in effect then ('' for none). */
export function taxCodeOn(codes: LineTaxCode[], id: string | null | undefined, date: string): string {
  const named = id ? codes.find((c) => c.id === id) : undefined;
  if (!named) return '';
  const offered = lineTaxCodes(codes, date, undefined);
  return (offered.find((c) => c.id === named.id) ?? offered.find((c) => c.code === named.code))?.id ?? '';
}

/** What a line not naming an item is filled with: the company's defaults, as an item without a name. */
type Usual = { account: string; taxAccount: string; taxCode: string };

/**
 * Fills the lines of an invoice form of one kind. `accounts`, `codes`: the company's (a default account that can no
 * longer be posted to, or a tax code with no version in effect, fills nothing).
 */
export function invoiceFiller<T extends LineItem>(
  kind: Kind, given: DefaultAccounts, accounts: Account[], codes: LineTaxCode[], items: T[],
) {
  const open = (id: string | null, date: string) => (id && accounts.some((a) => a.id === id && canTakePostings(a, date)) ? id : '');
  const find = (id: string | undefined) => (id ? items.find((i) => i.id === id) : undefined);

  /** What a line of this item (none: undefined) is filled with on the date. `inStock`: its goods enter stock with a supplier invoice. */
  function usual(item: T | undefined, date: string, inStock = false): Usual {
    if (kind === 'ar') {
      return {
        account: item?.sales_account_id || open(given.salesAccountId, date),
        taxAccount: item?.sales_tax_account_id || open(given.salesTaxAccountId, date),
        taxCode: taxCodeOn(codes, item?.sales_tax_code_id ?? given.salesTaxCodeId, date),
      };
    }
    return {
      // Goods for stock are bought onto the item's inventory account, so the company's expense account is not theirs.
      account: inStock ? item?.inventory_account_id ?? '' : item?.purchase_account_id || (item?.item_type === 'STOCK' ? '' : open(given.purchaseAccountId, date)),
      taxAccount: item?.purchase_tax_account_id || open(given.purchaseTaxAccountId, date),
      taxCode: taxCodeOn(codes, item?.purchase_tax_code_id ?? given.purchaseTaxCodeId, date),
    };
  }
  const linked = (line: InvoiceLineForm) => Boolean(line.goodsReceiptId || line.salesOrderLineId);
  const withCode = (line: InvoiceLineForm, taxCodeId: string): InvoiceLineForm => {
    const { taxCodeId: _before, ...rest } = line;
    return { ...rest, ...(taxCodeId ? { taxCodeId } : {}) };
  };

  /** A new empty line. */
  const newLine = (date: string): InvoiceLineForm => {
    const u = usual(undefined, date);
    return withCode({ ...emptyInvoiceLine(), accountId: u.account }, u.taxCode);
  };

  /** A line whose item or warehouse was just changed from `before`'s: its account and tax code follow, unless chosen by hand. */
  function afterItem(before: InvoiceLineForm, line: InvoiceLineForm, date: string): InvoiceLineForm {
    if (linked(line)) return line;
    const was = usual(find(before.itemId), date, movesStock(before));
    const now = usual(find(line.itemId), date, movesStock(line));
    const own = !before.accountId || before.accountId === was.account;
    // A customer line keeps the account it has when the new item calls for none.
    const next = { ...line, accountId: own && (now.account || kind === 'ap') ? now.account : line.accountId || now.account };
    if ((before.itemId ?? '') === (line.itemId ?? '')) return next;
    const follows = before.taxCodeId ? before.taxCodeId === was.taxCode : !before.taxAmount.trim();
    return follows ? withCode(next, now.taxCode) : next;
  }

  /** The form with its empty accounts and tax codes filled, for one just opened (the lists may arrive after it). */
  function start(form: InvoiceForm): InvoiceForm {
    let changed = false;
    const lines = form.lines.map((line) => {
      if (line.goodsReceiptId) return line;
      const u = usual(find(line.itemId), form.invoiceDate, movesStock(line));
      let next = line;
      if (!line.accountId && u.account) next = { ...next, accountId: u.account };
      // Tax typed by hand, or that of a sales order, is left as it is; so is a line already being written without a code.
      const untouched = !line.taxAmount.trim() && !line.taxCodeId && !line.salesOrderLineId && (line.itemId || (!line.description.trim() && !line.unitPrice.trim()));
      if (untouched && u.taxCode) next = { ...next, taxCodeId: u.taxCode };
      if (next !== line) changed = true;
      return next;
    });
    return changed ? { ...form, lines } : form;
  }

  /** The tax accounts the taxed lines' items call for, each once, in the order of the lines. */
  function taxAccounts(form: InvoiceForm): string[] {
    const taxed = form.lines.filter((l) => (parseAmount(l.taxAmount) ?? BigInt(0)) > BigInt(0));
    return [...new Set(taxed.map((l) => usual(find(l.itemId), form.invoiceDate).taxAccount).filter(Boolean))];
  }
  /** `after` with its tax account filled, unless another was chosen. An invoice has one: the first taxed line's. */
  function withTaxAccount(before: InvoiceForm, after: InvoiceForm): InvoiceForm {
    const now = taxAccounts(after)[0];
    if (!now || after.taxAccountId === now) return after;
    const filled = !after.taxAccountId || (after.taxAccountId === before.taxAccountId && before.taxAccountId === taxAccounts(before)[0]);
    return filled ? { ...after, taxAccountId: now } : after;
  }

  return { newLine, afterItem, start, taxAccounts, withTaxAccount };
}
