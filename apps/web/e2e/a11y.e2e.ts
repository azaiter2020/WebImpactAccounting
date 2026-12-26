/* global document -- the deliberate faults are added inside the page */
import { expect, test } from '@playwright/test';
import { accessibilityProblems } from './a11y';
import { openApp } from './support';

/**
 * Automated accessibility check (T-021) of the screens the e2e fixtures can
 * draw, in English and Arabic, with the menu open and as icons. See a11y.ts for
 * what is checked. Disabled controls and the browser's own widgets are not
 * looked at; a screen reader pass by a person is still needed for the rest.
 */
const screens: { path: string; ready: string }[] = [
  { path: '/', ready: 'main.main h1' },
  { path: '/accounts', ready: 'table tbody tr .account-code' },
  { path: '/journals', ready: 'text=JE-000013' },
  { path: '/reports/balance-sheet', ready: 'main.main table tbody tr' },
  { path: '/reports/profit-and-loss', ready: 'main.main table tbody tr' },
  { path: '/reports/cash-flow', ready: 'main.main table tbody tr' },
];

for (const locale of ['en', 'ar'] as const) {
  test.describe(`accessibility, ${locale}`, () => {
    for (const screen of screens) {
      test(screen.path, async ({ page }) => {
        const app = await openApp(page, screen.path, { locale });
        await expect(page.locator(screen.ready).first()).toBeVisible();
        expect(await accessibilityProblems(page)).toEqual([]);
        app.expectAllPublished();
      });
    }

    test('icon menu', async ({ page }) => {
      await openApp(page, '/accounts', { locale, collapsed: true });
      await expect(page.locator('aside.sidebar.collapsed')).toBeVisible();
      await expect(page.locator('table tbody tr .account-code').first()).toBeVisible();
      expect(await accessibilityProblems(page)).toEqual([]);
    });
  });
}

test('the check finds deliberate faults', async ({ page }) => {
  await openApp(page, '/accounts', { locale: 'en' });
  await expect(page.locator('table tbody tr .account-code').first()).toBeVisible();
  await page.evaluate(() => {
    const main = document.querySelector('main.main')!;
    main.insertAdjacentHTML('afterbegin', `
      <div style="background:#fff">
        <button id="fault-button"><svg width="10" height="10"></svg></button>
        <input id="fault-input" type="text">
        <img src="data:image/gif;base64,R0lGODlhAQABAAAAACw=" width="5" height="5">
        <span id="fault-dup">a</span><span id="fault-dup">b</span>
        <p style="color:#bbb">faint words</p>
        <table><tbody><tr><td>1</td></tr></tbody></table>
      </div>`);
    // Dark text on the dark menu: the menu's background is a colour under a gradient.
    document.querySelector('aside.sidebar nav')!.insertAdjacentHTML('afterbegin', '<span style="color:#2a3550">hidden in the menu</span>');
  });
  const rules = (await accessibilityProblems(page)).map((p) => p.rule).sort();
  expect(rules).toEqual(['control without a name', 'control without a name', 'duplicate id', 'image without alt', 'low contrast', 'low contrast', 'table without headers']);
});
