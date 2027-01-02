import { expect, test, type Page } from '@playwright/test';
import { ENTITY_ID, openApp } from './support';

/** On a phone: everything within reach of a finger, a keyboard and a screen reader. */
const phone = { width: 390, height: 800 };
const sideways = (page: Page) => page.evaluate(() => globalThis.document.documentElement.scrollWidth - globalThis.document.documentElement.clientWidth);

test.describe('on a phone', () => {
  test.use({ viewport: phone });

  test('the menu is out of reach until opened, holds the focus, and closes on Escape', async ({ page }) => {
    await openApp(page, '/journals');
    const menu = page.locator('aside.sidebar');
    await expect(menu).toHaveJSProperty('inert', true);
    const button = page.getByRole('button', { name: 'Open menu' });
    await button.click();
    await expect(menu).toHaveJSProperty('inert', false);
    await expect(page.getByRole('button', { name: 'Close menu' })).toBeFocused();
    for (const key of ['Shift+Tab', 'Shift+Tab', 'Tab', 'Tab', 'Tab']) {
      await page.keyboard.press(key);
      expect(await menu.evaluate((el) => el.contains(globalThis.document.activeElement))).toBe(true);
    }
    await page.keyboard.press('Escape');
    await expect(menu).toHaveJSProperty('inert', true);
    await expect(button).toBeFocused();
  });

  test('the account and search buttons say what they are', async ({ page }) => {
    await openApp(page, '/journals');
    await expect(page.locator('.user-button')).toHaveAccessibleName(/\S+ \S+/);
    await expect(page.locator('.header-search')).toHaveAccessibleName(/Search/);
  });

  for (const path of ['/assets', '/payroll', '/projects', '/budgets', '/tax', '/inventory', '/periods', '/reports']) {
    test(`${path} is not wider than the screen`, async ({ page }) => {
      await openApp(page, path, { permissions: ['assets.asset.read', 'inventory.item.read', 'accounting.period.read'] });
      await expect(page.locator('main h1').first()).toBeVisible();
      await page.waitForLoadState('networkidle');
      expect(await sideways(page)).toBeLessThanOrEqual(0);
    });
  }
});

test('a record opened far down a list is brought into view, its heading focused', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 500 });
  const api = `/api/v1/entities/${ENTITY_ID}/price-lists`;
  const priceLists = Array.from({ length: 40 }, (_, i) => ({
    id: `00000000-0000-4000-8000-0000000d${String(i).padStart(4, '0')}`, code: `PL-${100 + i}`, name: `List ${i}`, currency: 'LBP', is_active: true, item_count: 0, customer_count: 0,
  }));
  await openApp(page, '/ar/price-lists', {
    permissions: ['sales.price.read'],
    answers: ({ path }) => {
      if (path === api) return { body: { priceLists } };
      const one = priceLists.find((l) => path === `${api}/${l.id}`);
      return one ? { body: { ...one, date: '2026-12-11', prices: [], customers: [] } } : null;
    },
  });
  await page.getByRole('row', { name: /PL-139/ }).getByRole('button').first().click();
  expect(await page.evaluate(() => globalThis.scrollY)).toBeGreaterThan(0);
  const heading = page.getByRole('heading', { name: /PL-139/ });
  await expect(heading).toBeFocused();
  await expect(heading).toBeInViewport();
});

test('the Arabic text is fetched only by those who read it', async ({ page }) => {
  const ARABIC_ONLY = 'تعذّر تسجيل المقبوض';
  const scripts: Promise<string>[] = [];
  page.on('response', (r) => { if (/\.js(\?|$)/.test(r.url())) scripts.push(r.text().catch(() => '')); });
  const fetched = async () => (await Promise.all(scripts)).some((text) => text.includes(ARABIC_ONLY) || text.includes(JSON.stringify(ARABIC_ONLY).replace(/[^ -~]/g, (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, '0')}`).slice(1, -1)));
  await openApp(page, '/journals');
  await page.waitForLoadState('networkidle');
  expect(await fetched()).toBe(false);
  await page.locator('.user-button').click();
  await page.getByRole('button', { name: 'العربية' }).or(page.getByRole('menuitemradio', { name: 'العربية' })).or(page.getByRole('menuitem', { name: 'العربية' })).first().click();
  await expect(page.locator('html')).toHaveAttribute('dir', 'rtl');
  await expect(page.getByRole('button', { name: /بحث/ }).first()).toBeVisible();
  expect(await fetched()).toBe(true);
});
