import { expect, test } from '@playwright/test';
import { ENTITY_ID, openApp, type Call } from './support';

/** The accounts invoices take by themselves: set once for the company, or on an item, and filled in on the form. */
const base = `/api/v1/entities/${ENTITY_ID}`;
const id = (end: string) => `00000000-0000-4000-8000-00000000${end}`;
const SALES = id('0151');
const SERVICES = id('0152');
/** 4427 VAT collected. */
const TAX = id('0097');
const STOCK = id('0073');
const VAT = id('00d1');
const ZERO = id('00d2');
const MAIN = id('00c4');
const PARTY = id('00c6');
const CAKE = id('00c1');
const EXPORT = id('00c2');
const none = {
  salesAccountId: null, salesTaxAccountId: null, salesTaxCodeId: null, purchaseAccountId: null, purchaseTaxAccountId: null, purchaseTaxCodeId: null, inventoryAccountId: null, cogsAccountId: null,
};
const company = { ...none, salesAccountId: SALES, salesTaxAccountId: TAX, salesTaxCodeId: VAT, itemsWithoutAccounts: 0 };
const taxCode = (codeId: string, code: string, rate: number) => ({
  id: codeId, legalEntityId: ENTITY_ID, code, nameEn: code, nameAr: null, rate, type: 'VAT', recoverability: null, calculationBasis: null, effectiveFrom: '2020-01-01', effectiveTo: null,
  reportingBox: null, isActive: true, source: null, createdAt: '2026-01-01T00:00:00Z', updatedAt: '2026-01-01T00:00:00Z',
});
const item = (over: Record<string, unknown>) => ({
  name_ar: null, barcode: null, item_type: 'STOCK', valuation_method: 'WEIGHTED_AVERAGE', standard_cost: '0.0000', base_uom: 'EA', is_active: true, production_role: null, category_id: null,
  has_movements: false, inventory_account_id: STOCK, cogs_account_id: STOCK, sales_account_id: null, sales_tax_account_id: null, sales_tax_code_id: null, purchase_account_id: null,
  purchase_tax_account_id: null, purchase_tax_code_id: null, ...over,
});
const items = [item({ id: CAKE, code: 'CAKE', name: 'Cake' }), item({ id: EXPORT, code: 'EXPORT', name: 'Export cake', sales_account_id: SERVICES, sales_tax_code_id: ZERO })];

function answers(sent: Call[], saved: Record<string, unknown>) {
  return (call: Call) => {
    if (call.path === `${base}/default-accounts`) {
      if (call.method === 'GET') return { body: saved };
      sent.push(call);
      const { fillItems, ...chosen } = call.body as Record<string, unknown>;
      return { body: { ...chosen, itemsWithoutAccounts: 0, itemsFilled: fillItems ? 2 : 0 } };
    }
    if (call.path === `${base}/tax-codes`) return { body: { taxCodes: [taxCode(VAT, 'VAT11', 11), taxCode(ZERO, 'ZERO', 0)], nextCursor: null } };
    if (call.path === `${base}/items`) return { body: { items } };
    if (call.path === `${base}/warehouses`) return { body: { warehouses: [{ id: MAIN, code: 'MAIN', name: 'Main', name_ar: null, branch_id: null, allow_negative_stock: false, is_active: true }] } };
    if (call.path === `${base}/inventory-stock`) return { body: { stock: [] } };
    if (call.path === `${base}/customers`) return { body: { customers: [{ id: PARTY, code: 'C-1', name: 'Cedar Shop', account_id: id('0082'), is_active: true }] } };
    if (!/\/a[rp]-invoices$/.test(call.path)) return null;
    if (call.method === 'GET') return { body: { invoices: [], nextCursor: null } };
    sent.push(call);
    return { status: 409, body: { error: 'taken', code: 'invoice_number_taken' } };
  };
}

test('the default accounts are set once, in a window, also for the items that have none', async ({ page }) => {
  const sent: Call[] = [];
  await openApp(page, '/settings', { answers: answers(sent, { ...none, itemsWithoutAccounts: 2 }) });
  await page.getByRole('main').getByRole('link', { name: /Default accounts/ }).click();
  await expect(page.getByText('Stock items still without an inventory or cost of sales account: 2.')).toBeVisible();
  await page.getByRole('button', { name: 'Change' }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByLabel('Sales account', { exact: true }).selectOption(SALES);
  await dialog.getByLabel('Sales tax code').selectOption(VAT);
  await dialog.getByLabel('Sales tax account').selectOption(TAX);
  await expect(dialog.getByRole('checkbox')).toHaveCount(0);
  await dialog.getByLabel('Inventory account').selectOption(STOCK);
  await expect(dialog.getByRole('checkbox')).toBeChecked();
  await dialog.getByRole('button', { name: 'Save' }).click();
  await expect(page.getByText('Stock items given their accounts: 2.')).toBeVisible();
  expect(sent[0]).toMatchObject({ method: 'PUT', body: { ...none, salesAccountId: SALES, salesTaxCodeId: VAT, salesTaxAccountId: TAX, inventoryAccountId: STOCK, fillItems: true } });
  await expect(page.getByText('VAT11 · VAT11')).toBeVisible();
});

test('who may not change the chart sees them without the button', async ({ page }) => {
  await openApp(page, '/settings/default-accounts', { answers: answers([], company), without: ['accounting.coa.manage'] });
  await expect(page.getByText('VAT11 · VAT11')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Change' })).toHaveCount(0);
});

test('an invoice selling a stock item needs only the customer, the item and its price', async ({ page }) => {
  const sent: Call[] = [];
  await openApp(page, '/ar/invoices', { answers: answers(sent, company) });
  await page.getByRole('button', { name: 'New invoice' }).first().click();
  const account = page.locator('#inv-line-1-account');
  const code = page.getByLabel('Line 1 Tax code', { exact: true });
  await expect(account).toHaveValue(SALES);
  await expect(code).toHaveValue(VAT);
  await page.locator('#inv-party').selectOption(PARTY);
  await page.locator('#inv-number').fill('INV-1');
  const choose = page.getByLabel('Line 1 Item', { exact: true });

  // An item with its own account and tax code, then one without.
  await choose.selectOption(EXPORT);
  await expect(account).toHaveValue(SERVICES);
  await expect(code).toHaveValue(ZERO);
  await choose.selectOption(CAKE);
  await page.locator('#inv-line-1-price').fill('100');
  await expect(page.locator('#inv-tax')).toHaveValue(TAX);
  await page.getByRole('dialog').locator('button[type="submit"]').click();
  await expect.poll(() => sent.length).toBe(1);
  expect(sent[0]!.body).toMatchObject({ taxAccountId: TAX, lines: [{ itemId: CAKE, warehouseId: MAIN, accountId: SALES, taxCodeId: VAT, taxAmount: '11' }] });

  // A second line starts the same way.
  await page.getByRole('button', { name: 'Add a line' }).click();
  await expect(page.locator('#inv-line-2-account')).toHaveValue(SALES);
});

test('an item says which company default it takes where it names none', async ({ page }) => {
  await openApp(page, '/inventory', { answers: answers([], company) });
  await page.getByRole('button', { name: 'Accounts' }).first().click();
  const dialog = page.getByRole('dialog');
  await expect(dialog.getByLabel('Sales tax code').locator('option').first()).toHaveText('Company default: VAT11');
  await expect(dialog.getByLabel('Purchase account').locator('option').first()).toHaveText('None');
});

test('the trial balance says which invoices are still drafts, and leads to them', async ({ page }) => {
  const invoice = { id: id('00e1'), invoiceNumber: 'INV-9', partyId: PARTY, partyName: 'Cedar Shop', supplierReference: null, invoiceDate: '2026-12-10', dueDate: '2026-12-31', currency: 'USD', subtotal: '10.0000', taxAmount: '0.0000',
    total: '10.0000', paid: '0.0000', open: null, status: 'DRAFT', exchangeRate: null, exchangeRateId: null, totalFunc: null, journalId: null, taxAccountId: null, createdBy: id('00e2'), createdAt: '2026-12-10T00:00:00Z' };
  await openApp(page, '/reports/trial-balance', {
    answers: (call) => {
      if (call.path === `${base}/ar-invoices`) return { body: { invoices: [invoice], nextCursor: null } };
      if (call.path === `${base}/ap-invoices`) return { body: { invoices: [], nextCursor: null } };
      if (call.path === `${base}/reports/trial-balance`) {
        return { body: { reportDate: '2026-12-31', fromDate: '2026-12-01', toDate: '2026-12-31', currency: 'USD', accounts: [], totals: { totalOpeningDebit: '0', totalOpeningCredit: '0', totalPeriodDebit: '0', totalPeriodCredit: '0', totalClosingDebit: '0', totalClosingCredit: '0' } } };
      }
      return null;
    },
  });
  await expect(page.getByText('Not included: invoices dated up to 2026-12-31 that are still drafts.')).toBeVisible();
  await expect(page.getByText(/Supplier invoices: /)).toHaveCount(0);
  await page.getByRole('link', { name: 'Customer invoices: 1' }).click();
  await expect(page.locator('#inv-status')).toHaveValue('DRAFT');
});
