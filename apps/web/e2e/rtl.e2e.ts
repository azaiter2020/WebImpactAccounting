import { expect, test, type Page } from '@playwright/test';
import { openApp } from './support';

/**
 * Right-to-left visual regression (T-042). Each Arabic screen also checks the
 * layout itself (menu on the right, text flowing from the right), which holds
 * on every platform; the screenshots catch the rest.
 */

const box = async (page: Page, selector: string) => {
  const b = await page.locator(selector).first().boundingBox();
  if (!b) throw new Error(`${selector} is not visible`);
  return b;
};

test.describe('Arabic, right to left', () => {
  test('a page opened in Arabic starts without an error', async ({ page, baseURL }) => {
    const errors: string[] = [];
    page.on('pageerror', (e) => errors.push(e.message));
    // Not through openApp: answering the API's calls turns the browser's cache off, and it is
    // the Arabic text coming from the cache that arrives early enough to go wrong.
    await page.context().addCookies([{ name: 'impact.locale', value: 'ar', url: baseURL! }]);
    for (let i = 0; i < 6; i += 1) {
      await page.goto('/sign-in');
      await expect(page.locator('#si-email')).toBeVisible();
    }
    expect(errors).toEqual([]);
  });

  test('overview: the menu sits on the right of the screen', async ({ page }) => {
    const app = await openApp(page, '/', { locale: 'ar' });
    await expect(page.locator('main.main h1')).toBeVisible();
    // Wait for the session and the figures: under load the heading can show before they arrive.
    await expect(page.getByText('Rania Haddad')).toBeVisible();
    await expect(page.getByText('4.5B LBP')).toBeVisible();
    const menu = await box(page, 'aside.sidebar');
    const main = await box(page, 'main.main');
    expect(menu.x).toBeGreaterThan(main.x);
    await expect(page).toHaveScreenshot('overview-ar.png');
    app.expectAllAnswered();
  });

  test('chart of accounts: Arabic names first, codes in chart order', async ({ page }) => {
    const app = await openApp(page, '/accounts', { locale: 'ar' });
    const codes = page.locator('table tbody tr .account-code');
    await expect(codes.first()).toHaveText('10');
    await expect(page.getByText('رأس المال المكتتب به')).toBeVisible();
    // The code column is the rightmost one.
    const code = await box(page, 'table tbody tr:first-child td:first-child');
    const last = await box(page, 'table tbody tr:first-child td:last-child');
    expect(code.x).toBeGreaterThan(last.x);
    await expect(page).toHaveScreenshot('accounts-ar.png');
    app.expectAllAnswered();
  });

  test('journals: list with each status', async ({ page }) => {
    const app = await openApp(page, '/journals', { locale: 'ar' });
    await expect(page.getByText('JE-000013')).toBeVisible();
    await expect(page).toHaveScreenshot('journals-ar.png');
    app.expectAllAnswered();
  });

  test('icon menu: a group opens its flyout on the left of the menu', async ({ page }) => {
    const app = await openApp(page, '/accounts', { locale: 'ar', collapsed: true });
    await expect(page.locator('aside.sidebar.collapsed')).toBeVisible();
    await page.locator('button.nav-group-toggle[data-group="Reports"]').hover();
    const flyout = page.locator('#nav-flyout');
    await expect(flyout).toBeVisible();
    const menu = await box(page, 'aside.sidebar');
    const panel = await box(page, '#nav-flyout');
    expect(panel.x + panel.width).toBeLessThanOrEqual(menu.x + 1);
    await expect(page).toHaveScreenshot('icon-menu-flyout-ar.png');
    app.expectAllAnswered();
  });

  test('narrow window: the menu is a drawer from the right', async ({ page }) => {
    await page.setViewportSize({ width: 800, height: 1000 });
    const app = await openApp(page, '/accounts', { locale: 'ar' });
    // Let the page finish loading first: opening the menu any earlier, a late update could close it again.
    await expect(page.locator('table tbody tr .account-code').first()).toHaveText('10');
    await page.locator('button.menu-button').click();
    await expect(page.locator('.drawer-close')).toBeVisible();
    const menu = await box(page, 'aside.sidebar');
    expect(menu.x + menu.width).toBeGreaterThan(790);
    await expect(page).toHaveScreenshot('drawer-ar.png');
    app.expectAllAnswered();
  });
});

test.describe('English, left to right', () => {
  test('chart of accounts', async ({ page }) => {
    const app = await openApp(page, '/accounts', { locale: 'en' });
    await expect(page.locator('table tbody tr .account-code').first()).toHaveText('10');
    const menu = await box(page, 'aside.sidebar');
    const main = await box(page, 'main.main');
    expect(menu.x).toBeLessThan(main.x);
    await expect(page).toHaveScreenshot('accounts-en.png');
    app.expectAllAnswered();
  });
});

test.describe('Menu labels', () => {
  for (const locale of ['ar', 'en'] as const) {
    test(`${locale}: every screen name fits inside the menu, long ones end in an ellipsis`, async ({ page }) => {
      const app = await openApp(page, '/accounts', { locale });
      await expect(page.locator('table tbody tr .account-code').first()).toHaveText('10');
      const overflow = await page.locator('aside.sidebar .nav').evaluate((nav) => {
        const edge = nav.getBoundingClientRect();
        return [...nav.querySelectorAll('a')].flatMap((a) => {
          const r = a.getBoundingClientRect();
          return r.left < edge.left - 0.5 || r.right > edge.right + 0.5 ? [a.textContent ?? ''] : [];
        });
      });
      expect(overflow).toEqual([]);
      app.expectAllAnswered();
    });
  }
});
