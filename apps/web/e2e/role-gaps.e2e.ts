import { expect, test } from '@playwright/test';
import { ENTITY_ID, openApp, type Call } from './support';

/** Rights that reached no screen: a hold by someone who may not edit the customer, the inbox by someone who approves no journals. */
const base = `/api/v1/entities/${ENTITY_ID}`;
const CUSTOMER = '00000000-0000-4000-8000-0000000000c3';
const customer = (reason: string | null) => ({
  id: CUSTOMER, code: 'C-2', name: 'Olive Store', name_ar: null, tax_registration: null, email: null, phone: null, currency: 'USD', account_id: null, payment_term_days: 30,
  credit_limit: '0.0000', is_active: true, sales_hold: reason !== null, sales_hold_reason: reason, sales_hold_at: reason ? '2026-12-11T07:00:00Z' : null, sales_hold_by_name: reason ? 'Omar Test' : null,
});

test('someone who may only hold a customer puts them on hold and lifts it', async ({ page }) => {
  const sent: Call[] = [];
  const answers = (call: Call) => {
    if (call.path === `${base}/customers`) return { body: { customers: [customer(null)] } };
    if (call.path !== `${base}/customers/${CUSTOMER}/sales-hold`) return null;
    sent.push(call);
    const { hold, reason } = call.body as { hold: boolean; reason?: string };
    return { body: customer(hold ? reason! : null) };
  };
  await openApp(page, '/ar', { permissions: ['ar.customer.hold'], without: ['ar.customer.create', 'ar.customer.update'], answers });
  await expect(page.getByRole('button', { name: 'Edit C-2' })).toHaveCount(0);
  await page.getByRole('button', { name: 'Sales hold: Olive Store' }).click();
  await page.getByLabel('Why').fill('Unpaid balance');
  await page.getByRole('button', { name: 'Put on sales hold' }).click();
  await expect(page.getByText('Olive Store is on sales hold.')).toBeVisible();
  await page.getByRole('button', { name: 'Lift the hold' }).click();
  await expect(page.getByText('The sales hold on Olive Store is lifted.')).toBeVisible();
  expect(sent.map((c) => c.body)).toEqual([{ hold: true, reason: 'Unpaid balance' }, { hold: false }]);
});

test('someone who approves requisitions but no journals finds them in the inbox', async ({ page }) => {
  const waiting = { kind: 'purchase_requisition', id: CUSTOMER, reference: 'REQ-7', detail: null, date: '2026-12-10', amount: '660.0000', currency: 'USD', preparedBy: { id: CUSTOMER, name: 'Petra Test' }, since: '2026-12-10T09:00:00Z' };
  const answers = (call: Call) => {
    if (call.path === `${base}/journals`) return { status: 403, body: { error: 'Insufficient permissions', code: 'permission_denied' } };
    return call.path === `${base}/approvals/waiting` ? { body: { kinds: ['purchase_requisition'], items: [waiting] } } : null;
  };
  await openApp(page, '/approvals', { permissions: ['purchase.requisition.approve'], without: ['accounting.journal.read', 'accounting.journal.approve', 'accounting.journal.post'], answers });
  await expect(page.getByRole('link', { name: 'Approvals' })).toBeVisible();
  await expect(page.getByText('REQ-7')).toBeVisible();
  await expect(page.getByRole('tab')).toHaveCount(0);
  await expect(page.locator('main .error')).toHaveCount(0);
});
