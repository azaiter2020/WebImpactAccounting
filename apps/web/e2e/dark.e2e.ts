import { expect, test, type Page } from '@playwright/test';
import { SECTIONS } from '../src/lib/navigation';
import { accessibilityProblems } from './a11y';
import { PAYROLL, openApp } from './support';

/**
 * The dark theme: every screen in the menu keeps readable text (a11y.ts checks the contrast) and really
 * is dark, the choice is kept, and what goes on paper stays light. Calls without a fixture get a 404,
 * so most screens show their error or empty state; the screens with data are listed after them.
 */
const LIGHT_PAPER = 'rgb(255, 255, 255)';
const background = (page: Page, selector: string) => page.locator(selector).first().evaluate((el) => globalThis.getComputedStyle(el).backgroundColor);

/** Panels, tables and fields left light: a colour written in a rule instead of taken from a token. */
const lightPatches = (page: Page) => page.evaluate(() => {
  const found = new Set<string>();
  for (const el of globalThis.document.querySelectorAll('body, body *')) {
    if (el.closest('.invoice-sheet')) continue;
    const box = el.getBoundingClientRect();
    if (box.width < 24 || box.height < 12) continue;
    const m = globalThis.getComputedStyle(el).backgroundColor.match(/rgba?\((\d+), (\d+), (\d+)(?:, ([\d.]+))?\)/);
    if (!m || Number(m[4] ?? 1) < 0.5) continue;
    if (Number(m[1]) + Number(m[2]) + Number(m[3]) > 600) found.add(`${el.tagName.toLowerCase()}.${el.className} ${m[0]}`);
  }
  return [...found];
});

const screens = SECTIONS.flatMap((section) => section.links).filter((link) => !link.platform);
test.describe('every screen in dark', () => {
  for (const link of screens) {
    test(link.href, async ({ page }) => {
      await openApp(page, link.href, { theme: 'dark' });
      await expect(page.locator('main.main h1').first()).toBeVisible();
      await page.waitForLoadState('networkidle');
      expect(await accessibilityProblems(page)).toEqual([]);
      expect(await lightPatches(page)).toEqual([]);
    });
  }
});

for (const [path, ready] of [
  ['/accounts', 'table tbody tr .account-code'], ['/journals', 'text=JE-000013'], ['/reports/balance-sheet', 'main.main table tbody tr'],
  ['/reports/profit-and-loss', 'main.main table tbody tr'], ['/reports/cash-flow', 'main.main table tbody tr'],
] as const) {
  test(`${path} with data, in Arabic`, async ({ page }) => {
    await openApp(page, path, { theme: 'dark', locale: 'ar' });
    await expect(page.locator(ready).first()).toBeVisible();
    expect(await accessibilityProblems(page)).toEqual([]);
    expect(await lightPatches(page)).toEqual([]);
    // On a phone, wide tables scroll inside their box; the page itself never does.
    await page.setViewportSize({ width: 390, height: 844 });
    expect(await page.evaluate(() => globalThis.document.documentElement.scrollWidth - globalThis.document.documentElement.clientWidth)).toBeLessThanOrEqual(1);
  });
}

test('is chosen in the account menu and kept', async ({ page }) => {
  await openApp(page, '/accounts');
  const html = page.locator('html');
  await expect(html).toHaveAttribute('data-theme', 'light');
  await page.locator('.user-button').click();
  await page.getByRole('menuitem', { name: 'Dark theme' }).click();
  await expect(html).toHaveAttribute('data-theme', 'dark');
  await page.reload();
  await expect(html).toHaveAttribute('data-theme', 'dark');
  await page.locator('.user-button').click();
  await page.getByRole('menuitem', { name: 'Light theme' }).click();
  await expect(html).toHaveAttribute('data-theme', 'light');
});

test('the sign-in page has it too', async ({ page }) => {
  await page.goto('/sign-in');
  await page.getByRole('button', { name: 'Dark theme' }).click();
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
  await expect(page.getByRole('button', { name: 'Light theme' })).toBeVisible();
  expect(await accessibilityProblems(page)).toEqual([]);
  expect(await lightPatches(page)).toEqual([]);
});

test('paper stays light: a document on screen, and any screen when printed', async ({ page }) => {
  await openApp(page, `/phase4/payslips?run=${PAYROLL.runId}`, { theme: 'dark' });
  await expect(page.locator('.invoice-sheet').first()).toBeVisible();
  expect(await background(page, '.invoice-sheet')).toBe(LIGHT_PAPER);
  expect(await accessibilityProblems(page)).toEqual([]);

  await openApp(page, '/reports/balance-sheet', { theme: 'dark' });
  await expect(page.locator('main.main table tbody tr').first()).toBeVisible();
  await page.emulateMedia({ media: 'print' });
  expect(await background(page, 'html')).toBe(LIGHT_PAPER);
  expect(await accessibilityProblems(page)).toEqual([]);
});
