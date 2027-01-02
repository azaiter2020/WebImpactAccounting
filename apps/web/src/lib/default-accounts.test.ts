import { describe, expect, it, vi } from 'vitest';
import { NO_DEFAULT_ACCOUNTS, getDefaultAccounts, invoiceFiller, saveDefaultAccounts, taxCodeOn, type DefaultAccounts } from './default-accounts';
import { STOCK_SEPARATE, lineWithItem, lineWithWarehouse, newInvoiceForm, type InvoiceForm, type Kind } from './ar-ap';
import { withLineTax, type LineTaxCode } from './invoice-tax';
import type { Account } from './fx-revaluation';

const DAY = '2027-01-10';
const account = (id: string, accountType: string, over: Partial<Account> = {}) => ({
  id, code: id, nameEn: id, nameAr: '', accountType, isActive: true, isControlAccount: false, blockedForPosting: false, activeFrom: '2020-01-01', activeTo: null, ...over,
}) as unknown as Account;
const accounts = [
  account('sales', 'REVENUE'), account('exports', 'REVENUE'), account('vatOut', 'LIABILITY'), account('vatOther', 'LIABILITY'), account('costs', 'EXPENSE'), account('rent', 'EXPENSE'),
  account('vatIn', 'ASSET'), account('stock', 'ASSET'), account('closed', 'REVENUE', { isActive: false }),
];
const code = (id: string, name: string, rate: number, from: string, to: string | null, type = 'VAT'): LineTaxCode => ({
  id, code: name, nameEn: name, nameAr: '', rate, type, effectiveFrom: from, effectiveTo: to, isActive: true,
}) as LineTaxCode;
const codes = [code('v11', 'VAT', 11, '2020-01-01', '2027-06-30'), code('v12', 'VAT', 12, '2027-07-01', null), code('zero', 'ZERO', 0, '2020-01-01', null), code('wht', 'WHT', 7.5, '2020-01-01', null, 'WHT')];
const items = [
  { id: 'cake', name: 'Cake', item_type: 'STOCK', inventory_account_id: 'stock' },
  { id: 'export', name: 'Export', item_type: 'SERVICE', sales_account_id: 'exports', sales_tax_code_id: 'zero', purchase_account_id: 'rent' },
  { id: 'special', name: 'Special', item_type: 'SERVICE', sales_tax_account_id: 'vatOther' },
];
const company: DefaultAccounts = {
  ...NO_DEFAULT_ACCOUNTS, salesAccountId: 'sales', salesTaxAccountId: 'vatOut', salesTaxCodeId: 'v11', purchaseAccountId: 'costs', purchaseTaxAccountId: 'vatIn', purchaseTaxCodeId: 'v11',
};
const filler = (kind: Kind, given = company) => invoiceFiller(kind, given, accounts, codes, items);
/** As the form does it: the item, then its account and tax code, then the tax. */
function choose(kind: Kind, form: InvoiceForm, itemId: string, warehouseId?: string, given = company): InvoiceForm {
  const f = filler(kind, given);
  const next = {
    ...form,
    lines: form.lines.map((l, i) => (i === 0 ? f.afterItem(l, lineWithWarehouse(lineWithItem(l, itemId, items, kind), warehouseId, items.find((x) => x.id === itemId), kind), form.invoiceDate) : l)),
  };
  return f.withTaxAccount(form, withLineTax(form, next, codes, 2));
}
const edit = (kind: Kind, form: InvoiceForm, change: object): InvoiceForm => {
  const next = { ...form, lines: form.lines.map((l, i) => (i === 0 ? { ...l, ...change } : l)) };
  return filler(kind).withTaxAccount(form, withLineTax(form, next, codes, 2));
};
const opened = (kind: Kind, given = company) => filler(kind, given).start(newInvoiceForm(DAY, 'USD'));

describe('default accounts on an invoice', () => {
  it('fills a new line with the company\'s, and the tax account once there is tax', () => {
    expect(opened('ar').lines[0]).toMatchObject({ accountId: 'sales', taxCodeId: 'v11' });
    expect(opened('ap').lines[0]).toMatchObject({ accountId: 'costs', taxCodeId: 'v11' });
    expect(opened('ar').taxAccountId).toBe('');
    const priced = edit('ar', opened('ar'), { unitPrice: '100' });
    expect(priced.lines[0]!.taxAmount).toBe('11');
    expect(priced.taxAccountId).toBe('vatOut');
    expect(filler('ar').newLine(DAY)).toMatchObject({ accountId: 'sales', taxCodeId: 'v11', quantity: '1' });
  });

  it('changes nothing for a company that set none', () => {
    const form = newInvoiceForm(DAY, 'USD');
    expect(filler('ar', NO_DEFAULT_ACCOUNTS).start(form)).toBe(form);
    const typed = { ...form, lines: [{ ...form.lines[0]!, unitPrice: '10', taxAmount: '1' }] };
    expect(filler('ar', NO_DEFAULT_ACCOUNTS).withTaxAccount(form, typed)).toBe(typed);
    expect(choose('ar', form, 'cake', undefined, NO_DEFAULT_ACCOUNTS).lines[0]).toMatchObject({ accountId: '', description: 'Cake' });
    expect(choose('ar', form, 'cake', undefined, NO_DEFAULT_ACCOUNTS).lines[0]).not.toHaveProperty('taxCodeId');
  });

  it('puts an item\'s own before the company\'s, and goes back to the company\'s with another item', () => {
    const own = choose('ar', opened('ar'), 'export');
    expect(own.lines[0]).toMatchObject({ accountId: 'exports', taxCodeId: 'zero' });
    const back = choose('ar', own, 'cake');
    expect(back.lines[0]).toMatchObject({ accountId: 'sales', taxCodeId: 'v11' });
    expect(choose('ar', own, '').lines[0]).toMatchObject({ accountId: 'sales', taxCodeId: 'v11', description: '' });
  });

  it('never changes what was chosen or typed by hand', () => {
    const chosen = edit('ar', opened('ar'), { accountId: 'exports', taxCodeId: 'zero' });
    expect(choose('ar', chosen, 'cake').lines[0]).toMatchObject({ accountId: 'exports', taxCodeId: 'zero' });
    const typed = edit('ar', edit('ar', opened('ar'), { taxCodeId: '' }), { unitPrice: '100', taxAmount: '5' });
    expect(choose('ar', typed, 'cake').lines[0]).toMatchObject({ taxAmount: '5' });
    expect(choose('ar', typed, 'cake').lines[0]!.taxCodeId || '').toBe('');
    const other = { ...edit('ar', opened('ar'), { unitPrice: '100' }), taxAccountId: 'vatOther' };
    expect(edit('ar', other, { unitPrice: '200' }).taxAccountId).toBe('vatOther');
  });

  it('codes goods bought into a warehouse to their inventory account, and a service to the purchase account', () => {
    const stocked = choose('ap', opened('ap'), 'cake', 'w1');
    expect(stocked.lines[0]).toMatchObject({ accountId: 'stock', taxCodeId: 'v11' });
    // Received apart from the invoice: the company's expense account is not theirs, so it is asked for.
    expect(choose('ap', stocked, 'cake', STOCK_SEPARATE).lines[0]!.accountId).toBe('');
    expect(choose('ap', stocked, 'export').lines[0]!.accountId).toBe('rent');
    expect(choose('ap', stocked, 'special').lines[0]!.accountId).toBe('costs');
  });

  it('says when the items call for different tax accounts, and posts to the first', () => {
    const line = (itemId: string) => ({ ...filler('ar').newLine(DAY), itemId, unitPrice: '10', taxAmount: '1.1000' });
    const form = { ...newInvoiceForm(DAY, 'USD'), lines: [line('special'), line('cake')] };
    expect(filler('ar').taxAccounts(form)).toEqual(['vatOther', 'vatOut']);
    expect(filler('ar').withTaxAccount(form, { ...form }).taxAccountId).toBe('vatOther');
  });

  it('leaves a sales order\'s tax alone and fills only its missing account', () => {
    const form = { ...newInvoiceForm(DAY, 'USD'), lines: [{ description: 'X', quantity: '1', unitPrice: '5', taxAmount: '', accountId: '', goodsReceiptId: '', salesOrderLineId: 'so1' }] };
    expect(filler('ar').start(form).lines[0]).toMatchObject({ accountId: 'sales' });
    expect(filler('ar').start(form).lines[0]).not.toHaveProperty('taxCodeId');
  });

  it('passes over an account that is closed and takes the version of a tax code in effect', () => {
    expect(opened('ar', { ...company, salesAccountId: 'closed' }).lines[0]!.accountId).toBe('');
    expect(taxCodeOn(codes, 'v11', '2027-06-30')).toBe('v11');
    expect(taxCodeOn(codes, 'v11', '2027-08-01')).toBe('v12');
    expect(taxCodeOn(codes, 'wht', DAY)).toBe('');
    expect(taxCodeOn(codes, 'gone', DAY)).toBe('');
  });
});

describe('reading and saving the default accounts', () => {
  const reply = (body: unknown, status = 200) => vi.fn(async () => new Response(JSON.stringify(body), { status })) as unknown as typeof fetch;

  it('gives every one, null where not set', async () => {
    expect(await getDefaultAccounts('t', 'e1', reply({ salesAccountId: 'sales' }))).toEqual({ ...NO_DEFAULT_ACCOUNTS, salesAccountId: 'sales', itemsWithoutAccounts: 0 });
  });

  it('sends them all and says how many items were given theirs', async () => {
    const fetcher = reply({ ...company, itemsWithoutAccounts: 0, itemsFilled: 3 });
    expect(await saveDefaultAccounts('t', 'e1', { ...company, fillItems: true }, fetcher)).toMatchObject({ itemsFilled: 3, saved: { salesAccountId: 'sales' } });
    const [address, init] = (fetcher as unknown as { mock: { calls: [string, { method: string; body: string }][] } }).mock.calls[0]!;
    expect(address).toBe('/api/v1/entities/e1/default-accounts');
    expect([init.method, JSON.parse(init.body)]).toEqual(['PUT', { ...company, fillItems: true }]);
  });

  it('throws what the server said', async () => {
    await expect(getDefaultAccounts('t', 'e1', reply({ error: 'No' }, 403))).rejects.toThrow('No');
  });
});
