import { expect, test } from '@playwright/test';
import { ENTITY_ID, openApp, type Call } from './support';

/** Tax codes on invoice lines, and the tax summary they add up to. */
const api = `/api/v1/entities/${ENTITY_ID}`;
const CUSTOMER = '00000000-0000-4000-8000-0000000000c1';
const VAT = '00000000-0000-4000-8000-0000000000f1';
const vat = {
  id: VAT, code: 'VAT11', nameEn: 'Standard VAT', nameAr: 'الضريبة على القيمة المضافة', rate: 11, type: 'VAT', recoverability: 'FULL', calculationBasis: null,
  effectiveFrom: '2026-01-01', effectiveTo: null, reportingBox: 'B1', isActive: true, inUse: false, source: null,
};

test('a tax code on an invoice line works out the tax, and is sent with the line', async ({ page }) => {
  const sent: Call[] = [];
  await openApp(page, '/ar/invoices', {
    permissions: ['ar.invoice.read', 'ar.invoice.create'],
    answers: (call) => {
      if (call.path === `${api}/tax-codes`) return { body: { taxCodes: [vat, { ...vat, id: VAT.replace('f1', 'f2'), code: 'OLD10', rate: 10, effectiveTo: '2026-06-30' }], nextCursor: null } };
      if (call.path === `${api}/customers`) return { body: { customers: [{ id: CUSTOMER, code: 'C1', name: 'Cedar Books', is_active: true, account_id: '00000000-0000-4000-8000-000000000030' }] } };
      if (call.path !== `${api}/ar-invoices`) return null;
      if (call.method === 'GET') return { body: { invoices: [], nextCursor: null } };
      sent.push(call);
      return { status: 409, body: { error: 'Held for the test' } };
    },
  });
  await page.getByRole('button', { name: 'New invoice' }).first().click();
  await page.locator('#inv-currency').selectOption('USD');
  const line = (field: string) => page.getByLabel(`Line 1 ${field}`, { exact: true });
  await line('Quantity').fill('3');
  await line('Price').fill('33.35');
  // A code that ended before the invoice's date is not offered.
  await expect(line('Tax code').locator('option')).toHaveText(['—', 'VAT11 (11%)']);
  await line('Tax code').selectOption(VAT);
  await expect(line('Tax')).toHaveValue('11.01');
  // The tax follows the amount, and can be typed over.
  await line('Quantity').fill('10');
  await expect(line('Tax')).toHaveValue('36.69');
  await line('Tax').fill('36.68');
  await line('Description').fill('Paper');
  await expect(line('Tax')).toHaveValue('36.68');

  await page.locator('#inv-party').selectOption(CUSTOMER);
  await page.locator('#inv-number').fill('S-1');
  await page.locator('#inv-date').fill('2026-12-10');
  await page.locator('#inv-due').fill('2026-12-31');
  for (const select of [page.locator('#inv-tax'), line('Account')]) {
    await select.selectOption({ index: 1 });
  }
  await page.locator('#inv-rate').fill('89500');
  await page.getByRole('button', { name: 'Save draft' }).click();
  await expect.poll(() => sent.length).toBe(1);
  expect((sent[0]!.body as { lines: unknown[] }).lines).toMatchObject([{ taxCodeId: VAT, taxAmount: '36.68' }]);
});

for (const locale of ['en', 'ar'] as const) {
  test(`the tax summary is of the chosen period, and shows tax without a code (${locale})`, async ({ page }) => {
    const app = await openApp(page, '/phase4?section=tax', {
      locale,
      answers: ({ path }) => (path !== `${api}/tax-summary` ? null : { body: {
        summary: [{ direction: 'OUTPUT', taxable_amount: '1500.0000', tax_amount: '165.0000' }],
        byCode: [{ direction: 'OUTPUT', tax_code_id: VAT, tax_code: 'VAT11', name_en: vat.nameEn, name_ar: vat.nameAr, rate: '11.0000', reporting_box: 'B1', recoverability: 'FULL', transactions: 2, taxable_amount: '1000.0000', tax_amount: '110.0000' }],
        withoutCode: [{ direction: 'OUTPUT', transactions: 1, taxable_amount: '500.0000', tax_amount: '55.0000' }],
        untaxed: [{ direction: 'OUTPUT', net_amount: '70.0000', transactions: 1 }],
      } }),
    });
    const L = (en: string, ar: string) => (locale === 'ar' ? ar : en);
    // The fixed clock is in December: the quarter is the last of 2026.
    await expect(page.locator('#tax-from')).toHaveValue('2026-10-01');
    await expect(page.locator('#tax-to')).toHaveValue('2026-12-31');
    const byCode = page.locator('main table').nth(1);
    await expect(byCode.locator('tbody tr').first()).toContainText(L('Standard VAT', vat.nameAr));
    await expect(byCode.locator('tbody tr').nth(1)).toContainText('55.00');
    await expect(page.locator('main')).toContainText('70.00');

    const asked = page.waitForRequest((r) => r.url().includes('/tax-summary') && r.url().includes('dateFrom=2026-07-01'));
    await page.locator('#tax-from').fill('2026-07-01');
    await asked;
    await expect(byCode).toContainText('110.00');
    // A period that ends before it starts is not asked for, and shows no figures.
    await page.locator('#tax-to').fill('2026-06-30');
    await expect(page.locator('main .error[role="alert"]')).toBeVisible();
    await expect(page.locator('main table')).toHaveCount(0);
    app.expectAllPublished();
  });
}

test('an invoice made from a sales order takes the tax code that gives the order its tax', async ({ page }) => {
  const ORDER = '00000000-0000-4000-8000-0000000000d1';
  const line = (n: number, tax: string) => ({
    id: ORDER.replace('d1', `d${n + 1}`), line_number: n, item_id: ORDER, item_code: 'BOX', item_name: 'Box', warehouse_id: null, quantity: '10.000000', unit_price: '15.0000',
    discount_amount: '0.0000', tax_amount: tax, line_total: '150.0000', invoiced_quantity: '0.000000', delivered_quantity: '0.000000', sales_account_id: null,
  });
  await openApp(page, `/ar/invoices?fromOrder=${ORDER}`, {
    permissions: ['ar.invoice.read', 'ar.invoice.create', 'sales.order.read'],
    answers: (call) => {
      if (call.path === `${api}/tax-codes`) return { body: { taxCodes: [vat], nextCursor: null } };
      if (call.path === `${api}/customers`) return { body: { customers: [{ id: CUSTOMER, code: 'C1', name: 'Cedar Books', is_active: true, account_id: null }] } };
      if (call.path === `${api}/ar-invoices`) return { body: { invoices: [], nextCursor: null } };
      if (call.path === `${api}/sales-orders/${ORDER}`) {
        return { body: { id: ORDER, order_number: 'SO-1', order_date: '2026-12-01', currency: 'USD', subtotal: '300.0000', tax_amount: '23.5000', total_amount: '323.5000', status: 'DRAFT',
          party_id: CUSTOMER, party_name: 'Cedar Books', lines: [line(1, '16.5000'), line(2, '7.0000')] } };
      }
      return null;
    },
  });
  const field = (n: number, name: string) => page.getByLabel(`Line ${n} ${name}`, { exact: true });
  await expect(field(1, 'Tax code')).toHaveValue(VAT);
  await expect(field(1, 'Tax')).toHaveValue('16.5');
  // 7 is not 11% of 150: the user is asked, and the tax stays as ordered.
  await expect(field(2, 'Tax code')).toHaveValue('');
  await expect(field(2, 'Tax')).toHaveValue('7');
  const ask = page.getByText('Choose a tax code for each line with tax');
  await expect(ask).toBeVisible();
  await field(2, 'Tax code').selectOption(VAT);
  await expect(ask).toHaveCount(0);
});
