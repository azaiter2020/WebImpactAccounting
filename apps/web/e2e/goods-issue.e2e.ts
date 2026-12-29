import { expect, test } from '@playwright/test';
import { ENTITY_ID, openApp, type Call } from './support';

/** An issue with no sales order says who the goods go to, and a customer on sales hold gets none. */
const base = `/api/v1/entities/${ENTITY_ID}`;
const ITEM = '00000000-0000-4000-8000-0000000000c1';
const STORE = '00000000-0000-4000-8000-0000000000c2';
const HELD = '00000000-0000-4000-8000-0000000000c3';
const OPEN = '00000000-0000-4000-8000-0000000000c4';
const item = {
  id: ITEM, code: 'BOLT', name: 'Bolt', name_ar: null, barcode: null, item_type: 'STOCK', valuation_method: 'WEIGHTED_AVERAGE', standard_cost: '0.0000', base_uom: 'EA',
  is_active: true, production_role: null, category_id: null, has_movements: true, inventory_account_id: STORE, cogs_account_id: STORE, sales_account_id: null,
};
const warehouse = { id: STORE, code: 'MAIN', name: 'Main store', name_ar: null, branch_id: null, allow_negative_stock: false, is_active: true };
const customers = [
  { id: OPEN, code: 'C-1', name: 'Cedar Shop', name_ar: 'متجر الأرز', sales_hold_reason: null },
  { id: HELD, code: 'C-2', name: 'Olive Store', name_ar: null, sales_hold_reason: 'Unpaid balance' },
];
const issued = (reference: string, customer: string | null, number: string) => ({
  id: `00000000-0000-4000-8000-00000000${number}`, movement_number: `M-${number}`, movement_date: '2026-12-20', movement_type: 'ISSUE', item_code: 'BOLT', item_name: 'Bolt',
  from_warehouse: 'MAIN', to_warehouse: null, quantity: '1.000000', unit_cost: '12.0000', quantity_change: '-1.000000', value_change: '-12.0000',
  journal_id: null, journal_number: null, created_at: '2026-12-20T09:00:00Z', order_number: null, reference_type: reference, customer_name: customer,
});

function answers(sent: Call[]) {
  return (call: Call) => {
    if (call.path === `${base}/items`) return { body: { items: [item] } };
    if (call.path === `${base}/warehouses`) return { body: { warehouses: [warehouse] } };
    if (call.path === `${base}/goods-issues/customers`) return { body: { customers } };
    if (call.path !== `${base}/inventory-movements`) return null;
    if (call.method === 'GET') return { body: { movements: [issued('customer', 'Cedar Shop', '1001'), issued('internal_use', null, '1002')] } };
    sent.push(call);
    if ((call.body as { referenceId?: string }).referenceId === HELD) {
      return { status: 409, body: { error: 'held', code: 'customer_sales_hold', details: { name: 'Olive Store', reason: 'Unpaid balance' } } };
    }
    return { status: 201, body: { id: ITEM, movement_number: 'M-9' } };
  };
}
const permissions = ['inventory.item.read', 'inventory.warehouse.read', 'inventory.movement.create'];

test('an issue with no order says who the goods go to', async ({ page }) => {
  const sent: Call[] = [];
  await openApp(page, '/inventory', { permissions, answers: answers(sent) });
  await expect(page.getByText('to Cedar Shop')).toBeVisible();
  await expect(page.getByRole('cell', { name: /M-1002 · internal use/ })).toBeVisible();

  await page.getByRole('button', { name: 'Record movement' }).click();
  const goesTo = page.getByLabel('Goods go to');
  await expect(goesTo).toHaveCount(0);
  await page.locator('#mv-type').selectOption('ISSUE');
  await page.locator('#mv-item').selectOption(ITEM);
  await page.locator('#mv-warehouse').selectOption(STORE);
  await page.locator('#mv-number').fill('M-9');
  await page.locator('#mv-quantity').fill('1');
  const record = page.getByRole('button', { name: 'Record', exact: true });
  await record.click();
  await expect(page.getByText('Say who the goods go to: a customer, or internal use.')).toBeVisible();
  expect(sent).toHaveLength(0);

  // On hold: said as soon as they are chosen, and refused.
  await expect(goesTo.locator('option')).toHaveText(['Choose who the goods go to', 'Internal use (no customer)', 'C-1 · Cedar Shop', 'C-2 · Olive Store (Sales hold)']);
  await goesTo.selectOption(HELD);
  await expect(page.getByText(/^On sales hold: Unpaid balance/)).toBeVisible();
  await record.click();
  await expect(page.getByText(/^Olive Store is on sales hold: Unpaid balance/)).toBeVisible();

  await goesTo.selectOption(OPEN);
  await record.click();
  await expect(page.getByText('Movement M-9 recorded.')).toBeVisible();
  expect(sent.at(-1)!.body).toMatchObject({ movementType: 'ISSUE', referenceType: 'customer', referenceId: OPEN });

  // The next issue is asked again, and may be for the company itself.
  await page.getByRole('button', { name: 'Record movement' }).click();
  await expect(goesTo).toHaveValue('');
  await goesTo.selectOption('internal_use');
  await page.locator('#mv-item').selectOption(ITEM);
  await page.locator('#mv-number').fill('M-10');
  await page.locator('#mv-quantity').fill('2');
  await record.click();
  await expect.poll(() => sent.length).toBe(3);
  expect(sent.at(-1)!.body).toMatchObject({ referenceType: 'internal_use' });
  expect(sent.at(-1)!.body).not.toHaveProperty('referenceId');
});

test('the same in Arabic', async ({ page }) => {
  await openApp(page, '/inventory', { permissions, locale: 'ar', answers: answers([]) });
  await page.locator('.panel', { has: page.locator('h2', { hasText: 'حركات المخزون' }) }).locator('.panel-head button').click();
  await page.locator('#mv-type').selectOption('ISSUE');
  await expect(page.getByLabel('تذهب البضاعة إلى').locator('option')).toHaveText(
    ['اختر إلى من تذهب البضاعة', 'استخدام داخلي (بلا عميل)', 'C-1 · متجر الأرز', 'C-2 · Olive Store (موقوف البيع)']);
});

test('the warehouse opens the sales orders without the customers it may not see', async ({ page }) => {
  const asked: string[] = [];
  await openApp(page, '/ar/orders', {
    permissions: ['sales.order.read'], without: ['ar.customer.read', 'sales.order.create'],
    answers: (call) => {
      asked.push(call.path);
      if (call.path === `${base}/customers` || call.path === '/api/v1/currencies') return { status: 403, body: { error: 'Insufficient permissions', code: 'permission_denied' } };
      if (call.path === `${base}/sales-orders`) return { body: { orders: [] } };
      if (call.path === `${base}/items`) return { body: { items: [item] } };
      return call.path === `${base}/warehouses` ? { body: { warehouses: [warehouse] } } : null;
    },
  });
  await expect.poll(() => asked).toContain(`${base}/warehouses`);
  await expect(page.getByRole('heading', { name: 'Sales orders', exact: true })).toBeVisible();
  await expect(page.getByText('Part of this screen could not be loaded')).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'New order' })).toHaveCount(0);
});
