import { expect, test } from '@playwright/test';
import { callProblems } from './contract';
import { openApp } from './support';

/**
 * Units of production: registering an asset in such a category asks for its total units, and the
 * units used are recorded per period. January 2026 is depreciated in the fixtures, so it is not
 * offered. Answers are made here; what the screen sends must fit the published contract.
 */
const id = (n: string) => `00000000-0000-4000-8000-0000000000${n}`;
const asset = { id: id('e1'), asset_number: 'UOP-1', name: 'Press', acquisition_date: '2026-01-01', acquisition_cost: '10000.0000', accumulated_depreciation: '0.0000',
  accumulated_impairment: '0.0000', residual_value: '1000.0000', current_book_value: '10000.0000', status: 'ACTIVE', disposal_date: null, disposal_proceeds: null, disposal_gain_loss: null, placement: null };
const category = (n: string, code: string, method: string) => ({ id: id(n), code, name: code, depreciation_method: method, useful_life_months: 60, declining_balance_factor: null, is_active: true,
  asset_account_id: null, accumulated_depreciation_account_id: null, depreciation_expense_account_id: null, disposal_account_id: null, impairment_account_id: null });

for (const locale of ['en', 'ar'] as const) {
  const L = (en: string, ar: string) => (locale === 'ar' ? ar : en);

  test(`total units and units used, ${locale}`, async ({ page }) => {
    await openApp(page, '/overview', { locale, permissions: ['assets.asset.read', 'assets.asset.create', 'assets.usage.record', 'accounting.period.read'] });
    const usage: { periodId: string; periodName: string; startDate: string; endDate: string; units: string; note: string | null; recordedBy: string; recordedAt: string }[] = [];
    const sent: unknown[] = [];
    const problems: string[] = [];
    const json = (body: unknown) => ({ contentType: 'application/json', body: JSON.stringify(body) });
    await page.route('**/api/v1/entities/*/asset-categories', (route) => route.fulfill(json({ categories: [category('c1', 'IT', 'STRAIGHT_LINE'), category('c2', 'MACH', 'UNITS_OF_PRODUCTION')] })));
    await page.route('**/api/v1/entities/*/assets', (route) => route.fulfill(json({ assets: [asset] })));
    await page.route('**/api/v1/entities/*/assets/*/usage', (route) => route.fulfill(json({ totalUnits: '900.0000', unitsRecorded: usage[0]?.units ?? '0', usage })));
    await page.route('**/api/v1/entities/*/assets/*/usage/*', (route) => {
      const request = route.request();
      const body = request.postDataJSON();
      const periodId = new URL(request.url()).pathname.split('/').at(-1)!;
      const saved = { periodId, units: String(body.units), note: body.note ?? null, recordedBy: id('a1'), recordedAt: '2026-02-28T10:00:00.000Z' };
      sent.push(body);
      problems.push(...callProblems({ method: 'PUT', url: new URL(request.url()), body, status: 200, answer: saved }));
      usage.push({ ...saved, periodName: 'February 2026', startDate: '2026-02-01', endDate: '2026-02-28' });
      return route.fulfill(json(saved));
    });
    await page.goto('/phase4?section=assets');

    await page.getByRole('button', { name: L('Register asset', 'تسجيل أصل') }).first().click();
    await page.locator('#categoryId').selectOption(id('c1'));
    await expect(page.locator('#totalUnits')).toHaveCount(0);
    await page.locator('#categoryId').selectOption(id('c2'));
    await expect(page.getByLabel(L('Total units over its life', 'مجموع الوحدات طوال عمره'))).toBeVisible();

    // A category was chosen, so Esc asks before the window closes.
    await page.keyboard.press('Escape');
    await page.getByRole('button', { name: L('Close without saving', 'إغلاق من دون حفظ') }).click();
    await page.locator('tr', { hasText: 'UOP-1' }).getByRole('button', { name: L('Open', 'فتح') }).click();
    await page.getByRole('button', { name: L('Record units', 'تسجيل الوحدات') }).click();
    const period = page.locator('#usage-period');
    await expect(period.locator('option', { hasText: L('January 2026', 'كانون الثاني 2026') })).toHaveCount(0);
    await period.selectOption({ label: L('February 2026', 'شباط 2026') });
    await page.getByRole('button', { name: L('Save the units', 'حفظ الوحدات') }).click();
    await expect(page.getByText(L('Enter the units used, zero or more.', 'أدخل الوحدات المستعملة، صفراً أو أكثر.'))).toBeVisible();
    await page.locator('#usage-units').fill('90');
    await page.getByRole('button', { name: L('Save the units', 'حفظ الوحدات') }).click();
    await expect(page.locator('tr', { hasText: L('February 2026', 'شباط 2026') }).filter({ hasText: '90.00' })).toBeVisible();
    await expect(page.locator('.facts', { hasText: L('Left', 'المتبقي') }).last()).toContainText('810.00');
    expect(sent).toEqual([{ units: 90 }]);
    expect(problems).toEqual([]);
  });
}
