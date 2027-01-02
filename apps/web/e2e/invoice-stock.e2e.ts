import { expect, test } from '@playwright/test';
import { ENTITY_ID, openApp, type Call } from './support';
import me from './fixtures/me.json';

/** An invoice line can sell or buy a stock item: the line says which warehouse, and a service has none to say. */
const base = `/api/v1/entities/${ENTITY_ID}`;
const id = (end: string) => `00000000-0000-4000-8000-00000000${end}`;
const CAKE = id('00c1');
const FLOUR = id('00c2');
const DESIGN = id('00c3');
const MAIN = id('00c4');
const SHOP = id('00c5');
const PARTY = id('00c6');
const RAW = id('0070');
const FINISHED = id('0073');
const SUPPLIERS = id('0077');
const CUSTOMERS = id('0082');
const SALES = id('0151');
const SERVICES = id('0152');

const item = (over: Record<string, unknown>) => ({
  name_ar: null, barcode: null, item_type: 'STOCK', valuation_method: 'WEIGHTED_AVERAGE', standard_cost: '0.0000', base_uom: 'EA', is_active: true, production_role: null,
  category_id: null, has_movements: true, inventory_account_id: null, cogs_account_id: null, sales_account_id: null, ...over,
});
const items = [
  item({ id: CAKE, code: 'CAKE', name: 'Cake', production_role: 'FINISHED_GOOD', inventory_account_id: FINISHED, cogs_account_id: FINISHED, sales_account_id: SALES }),
  item({ id: DESIGN, code: 'DESIGN', name: 'Design', item_type: 'SERVICE', sales_account_id: SERVICES, has_movements: false }),
  item({ id: FLOUR, code: 'FLOUR', name: 'Flour', production_role: 'RAW_MATERIAL', inventory_account_id: RAW, cogs_account_id: RAW, sales_account_id: SALES }),
];
const warehouse = (warehouseId: string, code: string) => ({ id: warehouseId, code, name: code, name_ar: null, branch_id: null, allow_negative_stock: false, is_active: true });
const stock = [{ warehouse_id: MAIN, warehouse_code: 'MAIN', warehouse_name: 'MAIN', item_id: CAKE, item_code: 'CAKE', item_name: 'Cake', quantity: '24.000000', value: '48.0000', average_cost: '2.0000' }];

function answers(sent: Call[], warehouses: unknown[]) {
  return (call: Call) => {
    if (call.path === `${base}/items`) return { body: { items } };
    if (call.path === `${base}/warehouses`) return { body: { warehouses } };
    if (call.path === `${base}/inventory-stock`) return { body: { stock } };
    if (call.path === `${base}/customers`) return { body: { customers: [{ id: PARTY, code: 'C-1', name: 'Cedar Shop', account_id: CUSTOMERS, is_active: true }] } };
    if (call.path === `${base}/suppliers`) return { body: { suppliers: [{ id: PARTY, code: 'S-1', name: 'Mill', account_id: SUPPLIERS, is_active: true }] } };
    if (!/\/a[rp]-invoices$/.test(call.path)) return null;
    if (call.method === 'GET') return { body: { invoices: [], nextCursor: null } };
    sent.push(call);
    return { status: 409, body: { error: 'taken', code: 'invoice_number_taken' } };
  };
}

test('a customer invoice sells a finished good, a raw material and a service', async ({ page }) => {
  const sent: Call[] = [];
  await openApp(page, '/ar/invoices', { answers: answers(sent, [warehouse(MAIN, 'MAIN'), warehouse(SHOP, 'SHOP')]) });
  await page.getByRole('button', { name: 'New invoice' }).first().click();
  await page.locator('#inv-party').selectOption(PARTY);
  await page.locator('#inv-number').fill('INV-1');
  const choose = page.getByLabel('Line 1 Item', { exact: true });
  await expect(choose.locator('optgroup')).toHaveCount(3);
  expect(await choose.locator('optgroup').evaluateAll((all) => all.map((g) => g.getAttribute('label')))).toEqual(['Finished goods', 'Raw materials', 'Services']);

  // A service asks for no warehouse; goods do, and say how many are there.
  const where = page.locator('#inv-line-1-warehouse');
  await choose.selectOption(DESIGN);
  await expect(where).toHaveCount(0);
  await choose.selectOption(CAKE);
  await expect(where.locator('option')).toHaveText(['Choose where it leaves from', 'From MAIN (24 there)', 'From SHOP (0 there)', 'Delivered separately']);
  await page.locator('#inv-line-1-price').fill('5');
  const save = page.getByRole('dialog').locator('button[type="submit"]');
  await save.click();
  await expect(page.getByText('Line 1: choose the warehouse the goods leave from')).toBeVisible();
  expect(sent).toHaveLength(0);

  await where.selectOption(MAIN);
  await expect(page.locator('#inv-line-1-account')).toHaveValue(SALES);
  await save.click();
  await expect.poll(() => sent.length).toBe(1);
  expect((sent[0]!.body as { lines: unknown[] }).lines).toMatchObject([{ itemId: CAKE, warehouseId: MAIN, accountId: SALES }]);

  // Delivered some other way: the invoice says nothing about stock.
  await where.selectOption({ label: 'Delivered separately' });
  await save.click();
  await expect.poll(() => sent.length).toBe(2);
  expect((sent[1]!.body as { lines: unknown[] }).lines[0]).not.toHaveProperty('warehouseId');
});

test('a company without the stock module sells its items with no warehouse to choose', async ({ page }) => {
  const asked: string[] = [];
  const reply = answers([], [warehouse(MAIN, 'MAIN')]);
  await openApp(page, '/ar/invoices', {
    answers: (call) => {
      asked.push(call.path);
      return call.path === '/api/v1/me' ? { body: { ...me, modulesOff: ['inventory', 'manufacturing'] } } : reply(call);
    },
  });
  await page.getByRole('button', { name: 'New invoice' }).first().click();
  await page.getByLabel('Line 1 Item', { exact: true }).selectOption(CAKE);
  await expect(page.locator('#inv-line-1-account')).toHaveValue(SALES);
  await expect(page.locator('#inv-line-1-warehouse')).toHaveCount(0);
  expect(asked).not.toContain(`${base}/warehouses`);
});

test('a supplier invoice buys into the only warehouse, at the item\'s inventory account', async ({ page }) => {
  const sent: Call[] = [];
  await openApp(page, '/ap/invoices', { answers: answers(sent, [warehouse(MAIN, 'MAIN')]) });
  await page.getByRole('button', { name: 'New invoice' }).first().click();
  await page.locator('#inv-party').selectOption(PARTY);
  await page.locator('#inv-number').fill('BILL-1');
  await page.getByLabel('Line 1 Item', { exact: true }).selectOption(FLOUR);
  await expect(page.locator('#inv-line-1-warehouse')).toHaveValue(MAIN);
  const account = page.locator('#inv-line-1-account');
  await expect(account).toHaveValue(RAW);
  await expect(account).toBeDisabled();
  await page.locator('#inv-line-1-price').fill('3');
  await page.getByRole('dialog').locator('button[type="submit"]').click();
  await expect.poll(() => sent.length).toBe(1);
  expect((sent[0]!.body as { lines: unknown[] }).lines).toMatchObject([{ itemId: FLOUR, warehouseId: MAIN, accountId: RAW }]);
});
