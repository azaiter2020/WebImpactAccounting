import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test } from '@playwright/test';
import { openApp } from './support';

/**
 * When the fiscal calendar ran out before today, the overview says so, and offers
 * the fiscal years only to someone who may add one. The fixtures' December is taken
 * away: their calendar then ends on 30 November, before the tests' fixed day.
 */
const periods = JSON.parse(readFileSync(join(__dirname, 'fixtures', 'periods.json'), 'utf8')) as { periods: { startDate: string }[] };
const untilNovember = { ...periods, periods: periods.periods.filter((p) => p.startDate < '2026-12-01') };
const answers = ({ path }: { path: string }) => (path.endsWith('/periods') ? { body: untilNovember } : null);
const MANAGE = 'organization.period.manage';

for (const locale of ['en', 'ar'] as const) {
  const L = <T,>(en: string, ar: T) => (locale === 'ar' ? ar : en);
  // In Arabic the date sits between direction marks.
  const ended = L('The last fiscal period ended on 2026-11-30', /انتهت آخر فترة مالية في \S?2026-11-30/);

  test(`the overview says the calendar ended, ${locale}`, async ({ page }) => {
    const app = await openApp(page, '/overview', { locale, permissions: [MANAGE], answers });
    await expect(page.getByText(ended)).toBeVisible();
    await expect(page.getByRole('heading', { name: L('Latest period', 'آخر فترة') })).toBeVisible();
    await expect(page.getByRole('link', { name: L('Add the next fiscal year', 'إضافة السنة المالية التالية') })).toHaveAttribute('href', '/fiscal-years');
    app.expectAllPublished();
  });

  test(`without the right to add a year it says who to ask, ${locale}`, async ({ page }) => {
    await openApp(page, '/overview', { locale, without: [MANAGE], answers });
    await expect(page.getByText(ended)).toBeVisible();
    await expect(page.getByText(L('Ask whoever manages the fiscal years', 'اطلب ممّن يدير السنوات المالية'))).toBeVisible();
    await expect(page.getByRole('link', { name: L('Add the next fiscal year', 'إضافة السنة المالية التالية') })).toHaveCount(0);
  });
}

test('a calendar that covers today is not mentioned', async ({ page }) => {
  await openApp(page, '/overview');
  await expect(page.getByRole('heading', { name: 'Current period' })).toBeVisible();
  await expect(page.getByText('The last fiscal period ended')).toHaveCount(0);
});
