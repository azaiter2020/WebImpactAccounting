/* global document, HTMLElement -- the deliberate faults are added inside the page */
import { expect, test } from '@playwright/test';
import { accessibilityProblems } from './a11y';
import { PAYROLL, openApp } from './support';

/**
 * Automated accessibility check (T-021) of the screens the e2e fixtures can
 * draw, in English and Arabic, at desk and phone width, with the menu open and as icons. See a11y.ts for
 * what is checked. Disabled controls and the browser's own widgets are not
 * looked at; a screen reader pass by a person is still needed for the rest.
 */
const screens: { path: string; ready: string }[] = [
  { path: '/', ready: 'main.main h1' },
  { path: '/accounts', ready: 'table tbody tr .account-code' },
  { path: '/journals', ready: 'text=JE-000013' },
  { path: '/settings', ready: '.settings-tile' },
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

    for (const screen of screens) {
      test(`${screen.path} on a phone`, async ({ page }) => {
        await page.setViewportSize({ width: 390, height: 844 });
        await openApp(page, screen.path, { locale });
        await expect(page.locator(screen.ready).first()).toBeVisible();
        expect(await accessibilityProblems(page)).toEqual([]);
      });
    }

    test('tabs move with the arrow keys, in reading direction', async ({ page }) => {
      await openApp(page, '/accounts', { locale });
      await expect(page.locator('table tbody tr .account-code').first()).toBeVisible();
      const tabs = page.getByRole('tab');
      const last = (await tabs.count()) - 1;
      await tabs.nth(0).focus();
      await page.keyboard.press(locale === 'ar' ? 'ArrowLeft' : 'ArrowRight');
      await expect(tabs.nth(1)).toBeFocused();
      await expect(tabs.nth(1)).toHaveAttribute('aria-selected', 'true');
      await page.keyboard.press('End');
      await expect(tabs.nth(last)).toBeFocused();
      // One stop for the Tab key: the chosen tab.
      expect(await tabs.evaluateAll((all) => all.map((tab) => (tab as HTMLElement).tabIndex))).toEqual([...Array(last).fill(-1), 0]);
    });

    test('the account menu works with the keyboard', async ({ page }) => {
      await openApp(page, '/accounts', { locale });
      const button = page.locator('.user-button');
      await button.focus();
      await page.keyboard.press('Enter');
      const items = page.getByRole('menuitem');
      await expect(items.first()).toBeFocused();
      await page.keyboard.press('ArrowDown');
      await expect(items.nth(1)).toBeFocused();
      await page.keyboard.press('End');
      await expect(items.last()).toBeFocused();
      await page.keyboard.press('Escape');
      await expect(items).toHaveCount(0);
      await expect(button).toBeFocused();
    });

    test('a print page has its main part marked', async ({ page }) => {
      await openApp(page, `/phase4/payslips?run=${PAYROLL.runId}`, { locale });
      await expect(page.getByRole('main')).toHaveCount(1);
    });

    test('icon menu', async ({ page }) => {
      await openApp(page, '/accounts', { locale, collapsed: true });
      await expect(page.locator('aside.sidebar.collapsed')).toBeVisible();
      await expect(page.locator('table tbody tr .account-code').first()).toBeVisible();
      expect(await accessibilityProblems(page)).toEqual([]);
    });
  });
}

test('nothing moves for those who asked for less motion', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await openApp(page, '/accounts', { locale: 'en' });
  await page.locator('.user-button').click();
  expect(await page.locator('.menu-popover').evaluate((el) => globalThis.getComputedStyle(el).animationName)).toBe('none');
});

test('says in Arabic why the session ended', async ({ page }) => {
  await page.context().addCookies([{ name: 'impact.locale', value: 'ar', url: process.env['E2E_BASE_URL'] ?? 'http://localhost:3000' }]);
  await page.goto('/sign-in?ended=ended');
  await expect(page.getByRole('status')).toHaveText('انتهت جلستك. سجّل الدخول مجدداً.');
});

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
