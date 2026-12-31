import { expect, test } from '@playwright/test';
import { accessibilityProblems } from './a11y';
import { ENTITY_ID, openApp, type Call } from './support';

/** Numbers and codes left empty are taken from a series; Settings › Document numbering sets every series. */
const path = `/api/v1/entities/${ENTITY_ID}/document-series`;
const series = (type: string, over: Record<string, unknown> = {}) => ({
  type, document: true, alwaysOn: false, saved: false, active: true, prefix: 'INV-{YYYY}-', startNumber: 1, digits: 6, reset: 'YEARLY',
  period: '2026', nextNumber: 7, next: 'INV-2026-000007', ...over,
});
const list = [
  series('AR_INVOICE'),
  series('SALES_ORDER', { prefix: 'SO-', reset: 'NEVER', period: '', next: 'SO-000007' }),
  series('JOURNAL', { alwaysOn: true, prefix: 'JE-', reset: 'NEVER', period: '', next: 'JE-000007' }),
  series('REFUND', { active: false }),
  series('ITEM', { document: false, prefix: 'IT-', reset: 'NEVER', period: '', next: 'IT-000007' }),
];
const answers = (saved: Call[] = []) => (call: Call) => {
  if (!call.path.startsWith(path)) return null;
  if (call.method === 'GET') return { body: { series: list, date: '2026-12-11', fiscalYearStart: 1 } };
  saved.push(call);
  return { body: series(call.path.split('/').pop()!) };
};
const manage = { permissions: ['ar.series.manage'] };

test('one series is changed in a window, with the number it will give next', async ({ page }) => {
  const saved: Call[] = [];
  const app = await openApp(page, '/settings/numbering', { ...manage, answers: answers(saved) });
  await expect(page.getByRole('row', { name: /Customer invoices/ })).toContainText('INV-2026-000007');
  await page.getByRole('button', { name: 'Edit numbering: Customer invoices' }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByLabel('Restart the numbers').selectOption('MONTHLY');
  await dialog.getByLabel('Start with number').fill('100');
  await expect(dialog.getByRole('status')).toContainText('INV-2026-12-000100');
  await dialog.getByLabel('Prefix').fill('INV-');
  await expect(dialog.getByRole('status')).toContainText('must show when the numbers restart');
  await dialog.getByLabel('Prefix').fill('INV-{YYYY}{MM}-');
  await dialog.getByRole('button', { name: 'Save the series' }).click();
  await expect(dialog).toHaveCount(0);
  expect(saved.map((c) => [c.method, c.path, c.body])).toEqual([
    ['PUT', `${path}/AR_INVOICE`, { prefix: 'INV-{YYYY}{MM}-', startNumber: 100, digits: 6, reset: 'MONTHLY', nextNumber: 100 }],
  ]);
  app.expectAllAnswered();
});

test('journals are always numbered, and an ordinary series can be stopped', async ({ page }) => {
  const saved: Call[] = [];
  await openApp(page, '/settings/numbering', { ...manage, answers: answers(saved) });
  await page.getByRole('button', { name: /^Edit numbering: Journal entries/ }).click();
  await expect(page.getByRole('dialog').getByRole('button', { name: 'Stop numbering automatically' })).toHaveCount(0);
  await page.getByRole('dialog').getByRole('button', { name: 'Cancel' }).click();
  await page.getByRole('button', { name: 'Edit numbering: Customer invoices' }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Stop numbering automatically' }).click();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  expect(saved.map((c) => [c.method, c.path])).toEqual([['DELETE', `${path}/AR_INVOICE`]]);
});

test('all documents restart at once; records and stopped series are left alone', async ({ page }) => {
  const saved: Call[] = [];
  await openApp(page, '/settings/numbering', { ...manage, answers: answers(saved) });
  await page.getByRole('button', { name: 'Restart all documents' }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Apply to 2 series' }).click();
  await expect(page.getByText('2 series changed.')).toBeVisible();
  expect(saved.map((c) => [c.path.split('/').pop(), c.body])).toEqual([
    ['SALES_ORDER', { prefix: 'SO-{YYYY}-', startNumber: 1, digits: 6, reset: 'YEARLY' }],
    ['JOURNAL', { prefix: 'JE-{YYYY}-', startNumber: 1, digits: 6, reset: 'YEARLY' }],
  ]);
});

test('someone who may not manage the numbering only reads it', async ({ page }) => {
  await openApp(page, '/settings/numbering', { without: ['ar.series.manage'], answers: answers() });
  await expect(page.getByRole('row', { name: /Customer invoices/ })).toBeVisible();
  await expect(page.getByRole('button', { name: /^Edit numbering|^Restart all/ })).toHaveCount(0);
});

test('an item is saved with its code left empty', async ({ page }) => {
  const sent: Call[] = [];
  await openApp(page, '/inventory', {
    permissions: ['inventory.item.read', 'inventory.item.create'],
    answers: (call) => {
      if (call.path === `/api/v1/entities/${ENTITY_ID}/items` && call.method === 'POST') { sent.push(call); return { status: 409, body: { error: 'Stopped here' } }; }
      return answers()(call);
    },
  });
  await page.getByRole('button', { name: 'New item' }).first().click();
  const dialog = page.getByRole('dialog', { name: 'New item' });
  await expect(dialog.getByText('IT-000007')).toBeVisible();
  await page.locator('#name').fill('Paper A4');
  await page.locator('#standardCost').fill('12');
  await dialog.locator('form button[type="submit"]').click();
  await expect(dialog.getByRole('alert')).toBeVisible();
  expect(sent).toHaveLength(1);
  expect((sent[0]!.body as { code?: string }).code ?? '').toBe('');
});

for (const locale of ['en', 'ar'] as const) {
  test(`the numbering screen and its window are accessible, ${locale}`, async ({ page }) => {
    await openApp(page, '/settings/numbering', { ...manage, locale, answers: answers() });
    await expect(page.getByRole('row').nth(1)).toBeVisible();
    expect(await accessibilityProblems(page)).toEqual([]);
    await page.locator('.series-table button').first().click();
    await expect(page.getByRole('dialog')).toBeVisible();
    expect(await accessibilityProblems(page)).toEqual([]);
  });
}
