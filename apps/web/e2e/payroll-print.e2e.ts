import { expect, test } from '@playwright/test';
import { accessibilityProblems } from './a11y';
import { PAYROLL, openApp } from './support';

/**
 * The payroll print pages, from fixtures (a posted run of two employees with Lebanese items: transport,
 * salary tax with its allowance, NSSF, overtime by the hour): one payslip, all of a run's payslips and an
 * employee's earnings statement, in English and Arabic. Each must draw from published API answers, pass
 * the accessibility check and, for all payslips, start each on a new printed page.
 */
const [E1] = Object.keys(PAYROLL.employees) as [string, ...string[]];
const asPayroll = { permissions: ['payroll.run.read'] };

for (const locale of ['en', 'ar'] as const) {
  const L = (en: string, ar: string) => (locale === 'ar' ? ar : en);

  test.describe(`payroll print pages, ${locale}`, () => {
    test('one payslip', async ({ page }) => {
      const app = await openApp(page, `/phase4/payslip?run=${PAYROLL.runId}&employee=${E1}`, { locale, ...asPayroll });
      const sheet = page.locator('article.payslip-sheet');
      await expect(sheet).toContainText(L('Rania Khoury', 'رانيا خوري'));
      await expect(sheet).toContainText(L('Salary tax', 'ضريبة الرواتب'));
      await expect(sheet).toContainText('57,200,000.00');
      expect(await accessibilityProblems(page)).toEqual([]);
      app.expectAllAnswered();
    });

    test('all payslips of a run, one to a page', async ({ page }) => {
      const app = await openApp(page, `/phase4/payslips?run=${PAYROLL.runId}`, { locale, ...asPayroll });
      const sheets = page.locator('article.payslip-sheet');
      await expect(sheets).toHaveCount(2);
      await expect(sheets.nth(0)).toContainText('E-1');
      await expect(sheets.nth(1)).toContainText('E-2');
      // Overtime shows the hours it was paid for.
      await expect(sheets.nth(1)).toContainText(L('10 hours at 150%', '10 ساعة بنسبة 150%'));
      await expect(page).toHaveTitle(/PR-2026-11/);
      expect(await accessibilityProblems(page)).toEqual([]);
      await page.emulateMedia({ media: 'print' });
      expect(await sheets.nth(1).evaluate((el) => globalThis.getComputedStyle(el).breakBefore)).toBe('page');
      expect(await sheets.nth(0).evaluate((el) => globalThis.getComputedStyle(el).breakBefore)).not.toBe('page');
      app.expectAllAnswered();
    });

    test('earnings statement', async ({ page }) => {
      const app = await openApp(page, `/phase4/pay-statement?employee=${E1}&from=2026-01-01&to=2026-12-11`, { locale, ...asPayroll });
      const sheet = page.locator('article.invoice-sheet');
      await expect(sheet).toContainText('Cedar Trading SAL');
      await expect(sheet).toContainText('3344556');
      await expect(sheet).toContainText(L('on 12,250,000.00', 'على 12,250,000.00'));
      await expect(sheet).toContainText('PR-2026-11');
      expect(await accessibilityProblems(page)).toEqual([]);
      app.expectAllAnswered();
    });

    test('an earnings statement for someone not paid in the dates says so', async ({ page }) => {
      const app = await openApp(page, `/phase4/pay-statement?employee=00000000-0000-4000-8000-000000000999&from=2026-01-01&to=2026-12-11`, { locale, ...asPayroll });
      await expect(page.getByText(L('Open an earnings statement from the pay summary', 'افتح إفادة الرواتب من ملخص الرواتب'))).toBeVisible();
      app.expectAllAnswered();
    });
  });
}
