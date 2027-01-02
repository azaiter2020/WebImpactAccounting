import { expect, test, type Page } from '@playwright/test';
import { accessibilityProblems } from './a11y';
import { ENTITY_ID, openApp, type Call } from './support';

/** Customer relations: leads, opportunities and follow-ups, each added and changed in a window. */
const root = `/api/v1/entities/${ENTITY_ID}`;
const id = (n: number) => `00000000-0000-4000-8000-0000000c000${n}`;
const LEAD = id(1); const WON_LEAD = id(2); const OPPORTUNITY = id(3); const CUSTOMER = id(4); const CALL = id(5); const PERSON = id(6); const QUOTATION = id(7);
const lead = (over = {}) => ({
  id: LEAD, number: 'L-000001', name: 'Byblos Inn', contactName: 'Rana Haddad', email: 'rana@byblos.example', phone: '+961 9 123 456', source: 'REFERRAL', note: 'Opening in spring', status: 'CONTACTED', lostReason: null,
  ownerId: PERSON, ownerName: 'Sami Khoury', customerId: null, customerCode: null, createdAt: '2026-12-01T08:00:00.000Z', nextFollowUp: '2026-12-10', ...over,
});
const opportunity = {
  id: OPPORTUNITY, number: 'OP-000001', title: 'Kitchen equipment', leadId: null, customerId: CUSTOMER, partyCode: 'C-1', partyName: 'Cedar Foods', currency: 'USD', expectedValue: '15000.0000', expectedClose: '2026-12-01',
  note: null, stage: 'PROPOSAL', lostReason: null, ownerId: PERSON, ownerName: 'Sami Khoury', createdAt: '2026-12-01T08:00:00.000Z', closedAt: null, nextFollowUp: null,
};
const call = {
  id: CALL, kind: 'CALL', summary: 'Ring back about the date', details: null, day: '2026-12-10', done: false, doneAt: null, assignedTo: PERSON, assignedName: 'Sami Khoury', createdBy: PERSON, createdByName: 'Sami Khoury',
  createdAt: '2026-12-01T08:00:00.000Z', subject: { type: 'lead', id: LEAD, number: 'L-000001', name: 'Byblos Inn' },
};
const customer = {
  id: CUSTOMER, code: 'C-1', name: 'Cedar Foods', name_ar: null, currency: 'USD', account_id: null, is_active: true, account_locked: false, credit_limit: '0.0000', email: null, phone: null, tax_id: null,
  payment_term_days: 30, price_list_id: null, sales_hold: false, sales_hold_at: null, sales_hold_by_name: null, sales_hold_reason: null,
};
const quotation = { id: QUOTATION, number: 'Q-000001', date: '2026-12-05', currency: 'USD', total: '14500.0000', status: 'SENT' };

const answers = (saved: Call[] = []) => (c: Call) => {
  if (c.path === `${root}/customers`) return { body: { customers: [customer] } };
  if (c.path === `${root}/document-series`) {
    const one = (type: string, next: string) => ({ type, document: false, alwaysOn: false, saved: false, active: true, prefix: 'X-', startNumber: 1, digits: 6, reset: 'NEVER', period: '', nextNumber: 2, next });
    return { body: { series: [one('LEAD', 'L-000002'), one('OPPORTUNITY', 'OP-000002'), one('CUSTOMER', 'C000002'), one('SALES_QUOTATION', 'Q-000002')], date: '2026-12-11', fiscalYearStart: 1 } };
  }
  if (c.path === `${root}/sales-quotations` && c.method === 'GET') return { body: { quotations: [] } };
  if (['items', 'warehouses'].includes(c.path.replace(`${root}/`, ''))) return { body: { items: [], warehouses: [] } };
  if (c.path === `${root}/price-lookup`) return { body: { priceList: null, applies: 'none', prices: [] } };
  if (!c.path.startsWith(`${root}/crm/`)) return null;
  const path = c.path.slice(`${root}/crm/`.length);
  if (c.method !== 'GET') {
    saved.push({ ...c, path });
    if (path.endsWith('/convert')) return { body: { id: LEAD, customerId: CUSTOMER, customerCode: 'C000002', customerName: 'Byblos Inn' } };
    if (path.startsWith('activities')) return { status: c.method === 'POST' ? 201 : 200, body: call };
    if (path.startsWith('leads')) return { status: c.method === 'POST' ? 201 : 200, body: lead() };
    return { status: c.method === 'POST' ? 201 : 200, body: opportunity };
  }
  if (path === 'people') return { body: { people: [{ id: PERSON, name: 'Sami Khoury' }] } };
  if (path === 'leads') return { body: { leads: [lead(), lead({ id: WON_LEAD, number: 'L-000000', name: 'Cedar Foods', status: 'CONVERTED', customerId: CUSTOMER, customerCode: 'C-1', nextFollowUp: null })] } };
  if (path === 'opportunities') return { body: { opportunities: [opportunity] } };
  if (path === `opportunities/${OPPORTUNITY}`) return { body: { ...opportunity, quotations: [quotation] } };
  return { body: { activities: [call] } };
};
const crm = { permissions: ['crm.pipeline.read', 'crm.pipeline.manage', 'ar.customer.read', 'ar.customer.create', 'sales.quotation.read', 'sales.quotation.create'] };
const open = (page: Page, path: string, saved?: Call[], more = {}) => openApp(page, path, { ...crm, answers: answers(saved), ...more });

test('a lead is added in a window, numbered by itself, and the list hides those already customers', async ({ page }) => {
  const saved: Call[] = [];
  const app = await open(page, '/crm/leads', saved);
  await expect(page.getByRole('row', { name: /Byblos Inn/ })).toBeVisible();
  await expect(page.getByRole('row', { name: /Cedar Foods/ })).toHaveCount(0);
  await page.getByLabel('Status').selectOption('CONVERTED');
  await expect(page.getByRole('row', { name: /Cedar Foods/ })).toBeVisible();
  await page.getByRole('button', { name: 'New lead' }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByRole('button', { name: 'Save' }).click();
  await expect(dialog.getByRole('alert')).toHaveText('Give the company or person a name.');
  await dialog.getByLabel('Company or person').fill('Tyre Hotel');
  await dialog.getByLabel('How they found us').selectOption('EVENT');
  await dialog.getByRole('button', { name: 'Save' }).click();
  // The form gives way to the lead it added.
  await expect(page.getByRole('dialog', { name: 'New lead' })).toHaveCount(0);
  expect(saved[0]).toMatchObject({ method: 'POST', path: 'leads', body: { name: 'Tyre Hotel', number: '', source: 'EVENT', status: 'NEW' } });
  app.expectAllPublished();
});

test('a lead is made a customer, and a call on it is marked done', async ({ page }) => {
  const saved: Call[] = [];
  const app = await open(page, `/crm/leads?id=${LEAD}`, saved);
  await page.getByRole('button', { name: 'Mark as done: Ring back about the date' }).click();
  await expect(page.getByText('Ring back about the date: done.')).toBeVisible();
  expect(saved[0]).toMatchObject({ method: 'PUT', path: `activities/${CALL}`, body: { done: true, day: '2026-12-10' } });
  await page.getByRole('button', { name: 'Make a customer' }).click();
  const dialog = page.getByRole('dialog').last();
  await expect(dialog.getByLabel('Customer code')).toHaveAttribute('placeholder', 'C000002');
  await dialog.getByRole('button', { name: 'Make a customer' }).click();
  await expect(page.getByText('Lead L-000001 is now customer C000002 Byblos Inn.')).toBeVisible();
  expect(saved[1]).toMatchObject({ path: `leads/${LEAD}/convert`, body: { code: '', paymentTermDays: 30 } });
  app.expectAllPublished();
});

test('a follow-up is planned on an opportunity', async ({ page }) => {
  const saved: Call[] = [];
  const app = await open(page, `/crm/opportunities?id=${OPPORTUNITY}`, saved);
  await expect(page.getByRole('heading', { name: 'OP-000001 Kitchen equipment' })).toBeVisible();
  await expect(page.getByRole('link', { name: 'Q-000001' })).toBeVisible();
  await page.getByRole('button', { name: 'Plan a follow-up' }).click();
  const dialog = page.getByRole('dialog', { name: 'Plan a follow-up' });
  await dialog.getByLabel('In a few words').fill('Send the new price');
  await dialog.getByRole('button', { name: 'Save' }).click();
  await expect(dialog).toHaveCount(0);
  expect(saved[0]).toMatchObject({ method: 'POST', path: 'activities', body: { opportunityId: OPPORTUNITY, kind: 'TASK', summary: 'Send the new price', day: '2026-12-12', done: false } });
  app.expectAllPublished();
});

test('a quotation is started for the opportunity and its customer', async ({ page }) => {
  await open(page, `/crm/opportunities?id=${OPPORTUNITY}`);
  await page.getByRole('link', { name: 'New quotation' }).click();
  const dialog = page.getByRole('dialog');
  await expect(dialog.getByText('For opportunity OP-000001: Kitchen equipment')).toBeVisible();
  await expect(dialog.getByLabel('Customer', { exact: true })).toHaveValue(CUSTOMER);
});

test('a customer shows its calls, and a reader sees them without the buttons', async ({ page }) => {
  await open(page, `/ar?activities=${CUSTOMER}`);
  await expect(page.getByRole('heading', { name: 'Calls and follow-ups: C-1 Cedar Foods' })).toBeVisible();
  await expect(page.getByRole('link', { name: 'L-000001 Byblos Inn' })).toBeVisible();
  const reader = await page.context().newPage();
  await openApp(reader, `/crm/leads?id=${LEAD}`, { permissions: ['crm.pipeline.read'], answers: answers() });
  await expect(reader.getByText('Ring back about the date')).toBeVisible();
  for (const name of ['New lead', 'Make a customer', 'Plan a follow-up']) await expect(reader.getByRole('button', { name })).toHaveCount(0);
});

test('follow-ups start at my own, and the others can be shown', async ({ page }) => {
  const app = await open(page, '/crm/follow-ups');
  await expect(page.getByText('None to show. Untick the boxes above to see the others.')).toBeVisible();
  await page.getByLabel('Only mine').uncheck();
  await expect(page.getByRole('row', { name: /Ring back/ })).toContainText('Overdue');
  app.expectAllAnswered();
});

for (const look of [{ locale: 'ar' }, { theme: 'dark' }, {}] as const) {
  test(`open records are accessible and fit a phone ${JSON.stringify(look)}`, async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 800 });
    for (const path of [`/crm/leads?id=${LEAD}`, `/crm/opportunities?id=${OPPORTUNITY}`, '/crm/follow-ups']) {
      await open(page, path, [], look);
      await page.waitForLoadState('networkidle');
      expect(await accessibilityProblems(page)).toEqual([]);
      expect(await page.evaluate(() => globalThis.document.documentElement.scrollWidth - globalThis.document.documentElement.clientWidth)).toBeLessThanOrEqual(0);
    }
    await page.goto('/crm/opportunities');
    await page.locator('.topbar .button, .page-header .button').first().click();
    await expect(page.getByRole('dialog')).toBeVisible();
    expect(await accessibilityProblems(page)).toEqual([]);
  });
}
