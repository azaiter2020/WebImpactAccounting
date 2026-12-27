import { expect, test } from '@playwright/test';
import { callProblems } from './contract';
import { openApp } from './support';

/**
 * Fixed assets › Depreciation runs, from fixtures: January 2026 was run by the nightly job, so
 * February 2026 (the oldest ended period taking postings with no run) is offered to someone who
 * may run depreciation. The run is answered here, so nothing is posted; what the screen sends
 * must fit the published contract. Someone without the right sees the runs and no button.
 */
const asAssets = ['assets.asset.read'];
const runner = [...asAssets, 'assets.depreciation.run'];

for (const locale of ['en', 'ar'] as const) {
  const L = (en: string, ar: string) => (locale === 'ar' ? ar : en);

  test.describe(`depreciation runs, ${locale}`, () => {
    test('lists the runs and runs the next period after a confirmation', async ({ page }) => {
      const app = await openApp(page, '/phase4', { locale, permissions: runner });
      const sent: unknown[] = [];
      const problems: string[] = [];
      await page.route('**/api/v1/entities/*/depreciation-runs', async (route) => {
        const request = route.request();
        if (request.method() !== 'POST') return route.fallback();
        const body = request.postDataJSON();
        sent.push(body);
        const answer = { id: '00000000-0000-4000-8000-0000000000d3', status: 'POSTED', periodId: body.periodId, runDate: body.runDate,
          totalDepreciation: '395.5000', journalId: null, lines: [{ assetId: 'a', amount: '395.5', openingBookValue: '1000', closingBookValue: '604.5' }], skipped: [] };
        problems.push(...callProblems({ method: 'POST', url: new URL(request.url()), body, status: 201, answer }));
        return route.fulfill({ status: 201, contentType: 'application/json', body: JSON.stringify(answer) });
      });

      const panel = page.locator('section[aria-labelledby="dep-title"]');
      await expect(panel.getByRole('heading', { name: L('Depreciation runs', 'دورات الإهلاك') })).toBeVisible();
      const row = panel.locator('tbody tr').first();
      await expect(row).toContainText('DEP-2026-01');
      await expect(row).toContainText('410.00');
      await expect(row).toContainText(L('Nightly job', 'المهمة الليلية'));
      await expect(panel).toContainText(L('Next to run: February 2026 (ends 2026-02-28)', 'شباط 2026'));

      page.once('dialog', (dialog) => void dialog.accept());
      await panel.getByRole('button', { name: L('Run depreciation', 'احتساب الإهلاك') }).click();
      await expect(page.locator('p.success')).toContainText('395.50');
      expect(sent).toEqual([{ runDate: '2026-02-28', periodId: '00000000-0000-4000-8000-000000000007', idempotencyKey: 'ui-depreciation-00000000-0000-4000-8000-000000000007' }]);
      expect(problems).toEqual([]);
      app.expectAllPublished();
    });

    test('a cancelled confirmation sends nothing', async ({ page }) => {
      await openApp(page, '/phase4', { locale, permissions: runner });
      let posts = 0;
      await page.route('**/api/v1/entities/*/depreciation-runs', (route) => (route.request().method() === 'POST' ? (posts++, route.abort()) : route.fallback()));
      const panel = page.locator('section[aria-labelledby="dep-title"]');
      page.once('dialog', (dialog) => void dialog.dismiss());
      await panel.getByRole('button', { name: L('Run depreciation', 'احتساب الإهلاك') }).click();
      await expect(panel.getByRole('button', { name: L('Run depreciation', 'احتساب الإهلاك') })).toBeEnabled();
      expect(posts).toBe(0);
    });

    test('without the right to run, only the runs show', async ({ page }) => {
      const app = await openApp(page, '/phase4', { locale, permissions: asAssets, without: ['assets.depreciation.run'] });
      const panel = page.locator('section[aria-labelledby="dep-title"]');
      await expect(panel.locator('tbody tr')).toHaveCount(1);
      await expect(panel.getByRole('button')).toHaveCount(0);
      app.expectAllPublished();
    });
  });
}
