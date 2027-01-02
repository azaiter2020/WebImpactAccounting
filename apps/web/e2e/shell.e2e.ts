import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test } from '@playwright/test';
import { accessibilityProblems } from './a11y';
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
  await expect(page).toHaveTitle(/^Journals? .*Impact Accounting System$/);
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

test('only one menu group is open at a time', async ({ page }) => {
  // A low window, so the menu has to scroll.
  await page.setViewportSize({ width: 1440, height: 600 });
  await openApp(page, '/journals');
  const open = page.locator('aside.sidebar button.nav-group-toggle[aria-expanded="true"]');
  const group = (title: string) => page.locator(`aside.sidebar button.nav-group-toggle[data-group="${title}"]`);
  // Let the page finish loading first: a click any earlier does nothing.
  await expect(page.getByText('JE-000013')).toBeVisible();
  await expect(open).toHaveText(['Accounting']);
  for (const title of ['Operations', 'Sales', 'Reports']) {
    await group(title).click();
    await expect(open).toHaveText([title]);
    // Still in view once the group before it has folded.
    await page.waitForTimeout(400);
    await expect(group(title)).toBeInViewport({ ratio: 1 });
  }
  await expect(page.locator('aside.sidebar a[href="/accounts"]')).not.toBeInViewport();
  await group('Reports').click();
  await expect(open).toHaveCount(0);
  // Another screen opens its own group.
  await group('Sales').click();
  await page.locator('aside.sidebar a[href="/ar/invoices"]').click();
  await expect(page).toHaveURL(/\/ar\/invoices$/);
  await expect(open).toHaveText(['Sales']);
  await page.goBack();
  await expect(page).toHaveURL(/\/journals$/);
  await expect(open).toHaveText(['Accounting']);
});

test('settings are icons on one screen, reached from one menu entry', async ({ page }) => {
  await openApp(page, '/journals');
  const entry = page.locator('aside.sidebar a[href="/settings"]');
  await entry.click();
  await expect(page).toHaveURL(/\/settings$/);
  await expect(entry).toHaveAttribute('aria-current', 'page');
  await page.locator('main').getByRole('link', { name: /^Currencies/ }).click();
  await expect(page).toHaveURL(/\/currencies$/);
  await expect(entry).toHaveClass(/active/);
  await page.getByRole('navigation', { name: 'Breadcrumb' }).getByRole('link', { name: 'Settings' }).click();
  await expect(page).toHaveURL(/\/settings$/);
  await expect(page.getByRole('heading', { level: 1, name: 'Settings' })).toBeVisible();
});

for (const locale of ['en', 'ar'] as const) {
  test(`the settings show in the chosen view, and keep it (${locale})`, async ({ page }) => {
    await openApp(page, '/settings', { locale });
    const main = page.locator('main');
    const view = main.getByRole('combobox');
    await expect(view).toHaveValue('category');
    await expect(main.locator('.settings-tile').first()).toBeVisible();
    const links = await main.locator('.panel a').count();
    const widths: number[] = [];
    for (const size of ['small', 'large', 'extra-large']) {
      await view.selectOption(size);
      await expect(main.locator(`.settings-tiles.${size} a`)).toHaveCount(links);
      widths.push((await main.locator('.settings-icon').first().boundingBox())!.width);
      expect(await accessibilityProblems(page)).toEqual([]);
    }
    expect(widths).toEqual([...widths].sort((a, b) => a - b));
    expect(new Set(widths).size).toBe(3);
    await view.selectOption('details');
    await expect(main.locator('tbody tr')).toHaveCount(links);
    expect(await accessibilityProblems(page)).toEqual([]);
    await page.reload();
    await expect(view).toHaveValue('details');
    await expect(main.locator('tbody tr')).toHaveCount(links);
  });
}

test('a menu link opens its screen without loading the app again', async ({ page }) => {
  await openApp(page, '/journals');
  await page.evaluate(() => { (globalThis as unknown as { kept: boolean }).kept = true; });
  await page.locator('aside.sidebar a[href="/accounts"]').click();
  await expect(page).toHaveURL(/\/accounts$/);
  await expect(page).toHaveTitle('Chart of accounts · Impact Accounting System');
  await expect(page.locator('main table')).toBeVisible();
  expect(await page.evaluate(() => (globalThis as unknown as { kept?: boolean }).kept)).toBe(true);
  // Back to where they came from, and by the search.
  await page.goBack();
  await expect(page).toHaveTitle(/^Journals? .*Impact Accounting System$/);
  await page.keyboard.press('Control+k');
  await page.getByRole('dialog').getByRole('combobox').fill('Chart of accounts');
  await page.keyboard.press('Enter');
  await expect(page).toHaveURL(/\/accounts$/);
  await expect(page.getByRole('dialog')).toBeHidden();
  expect(await page.evaluate(() => (globalThis as unknown as { kept?: boolean }).kept)).toBe(true);
});
