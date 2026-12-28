import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test } from '@playwright/test';
import { PAYROLL, openApp } from './support';

/** What every screen has around it: a way past the menu, a name for the tab, a page for a wrong address. */
test('the first Tab stop skips the menu and moves to the screen', async ({ page }) => {
  await openApp(page, '/journals');
  await expect(page.locator('main h1')).toBeVisible();
  await page.keyboard.press('Tab');
  const skip = page.getByRole('link', { name: 'Skip to the content' });
  await expect(skip).toBeFocused();
  expect((await skip.boundingBox())!.width).toBeGreaterThan(50);
  await page.keyboard.press('Enter');
  await expect(page.locator('main')).toBeFocused();
  expect(new URL(page.url()).hash).toBe('');
});

test('the tab is named after the screen, in the language shown', async ({ page }) => {
  await openApp(page, '/journals');
  await expect(page).toHaveTitle(/^Journals? .*Impact ERP$/);
});

test('a keyboard user sees which button has the focus', async ({ page }) => {
  await openApp(page, '/journals');
  const button = page.locator('main .button').first();
  await expect(button).toBeVisible();
  await page.keyboard.press('Tab');
  await button.focus();
  expect(await button.evaluate((el) => globalThis.getComputedStyle(el).outlineStyle)).toBe('solid');
});

test('figures sit under their heading in Arabic', async ({ page }) => {
  await openApp(page, '/journals', { locale: 'ar' });
  const cell = page.locator('td.number').first();
  await expect(cell).toBeVisible();
  for (const el of [cell, page.locator('th.number').first()]) {
    expect(await el.evaluate((node) => globalThis.getComputedStyle(node).textAlign)).toBe('right');
  }
});

for (const [locale, title] of [['en', 'Page not found'], ['ar', 'الصفحة غير موجودة']] as const) {
  test(`a wrong address says so in ${locale}`, async ({ page }) => {
    await openApp(page, '/no-such-page', { locale });
    await expect(page.getByRole('heading', { name: title })).toBeVisible();
    await expect(page.locator('a.back-link')).toHaveAttribute('href', '/');
  });
}

test('a removal asks first, and the safe answer has the focus', async ({ page }) => {
  const run = JSON.parse(readFileSync(join(__dirname, 'fixtures', 'payroll-run.json'), 'utf8'));
  const removed: string[] = [];
  await openApp(page, `/phase4?section=payroll&run=${PAYROLL.runId}`, {
    permissions: ['payroll.run.read', 'payroll.run.create'],
    answers: ({ method, path }) => {
      if (method === 'DELETE') { removed.push(path); return { body: { ...run, status: 'DRAFT' } }; }
      return path.endsWith(`/payroll-runs/${PAYROLL.runId}`) ? { body: { ...run, status: 'DRAFT', journal_id: null, journal_number: null } } : null;
    },
  });
  const takeOff = page.getByRole('button', { name: /^Take .+ off the run$/ }).first();
  await takeOff.click();
  const keep = page.getByRole('button', { name: 'Keep it' });
  await expect(keep).toBeFocused();
  await keep.click();
  await expect(takeOff).toBeFocused();
  expect(removed).toEqual([]);
  await takeOff.click();
  await page.keyboard.press('Escape');
  await expect(takeOff).toBeFocused();
  await takeOff.click();
  await page.getByRole('button', { name: 'Take off', exact: true }).click();
  await expect.poll(() => removed.length).toBe(1);
});
