import { expect, test } from '@playwright/test';
import { openApp } from './support';

/** A list that could not be loaded must not pass for an empty one, and a slow answer must not replace a newer one. */
test('a failed list says so, and "Try again" loads it', async ({ page }) => {
  let broken = true;
  const asked: string[] = [];
  await openApp(page, '/phase4?section=tax', {
    answers: ({ path }) => {
      asked.push(path);
      if (!path.endsWith('/tax-summary')) return null;
      return broken ? { status: 500, body: { error: 'Internal Server Error' } }
        : { body: { summary: [{ id: 'OUTPUT', direction: 'OUTPUT', taxable_amount: '1000.0000', tax_amount: '110.0000' }], byCode: [], withoutCode: [], untaxed: [] } };
    },
  });
  const problem = page.getByRole('alert').filter({ hasText: 'Part of this screen could not be loaded' });
  await expect(problem).toBeVisible();
  broken = false;
  await problem.getByRole('button', { name: 'Try again' }).click();
  await expect(page.locator('main table')).toContainText('110.00');
  await expect(problem).toBeHidden();
  // Only the open tab's figures are fetched.
  expect(asked.filter((path) => /\/(assets|project-costs|employees|payroll-runs)$/.test(path))).toEqual([]);
});

test('a slow answer to an earlier filter is dropped', async ({ page }) => {
  const list = (subject: string) => ({ body: {
    emails: [{ id: '00000000-0000-4000-8000-000000000901', kind: 'x', to: 'a@example.com', subject, status: 'SENT', attempts: 1, lastError: null,
      createdAt: '2026-12-10T08:00:00.000Z', sentAt: '2026-12-10T08:00:01.000Z', nextAttemptAt: null, user: { id: '00000000-0000-4000-8000-000000000001', name: 'Rania' }, retriable: false }],
    counts: { PENDING: 0, SENT: 1, FAILED: 0 }, kinds: ['x'], more: false,
  } });
  let release = () => {};
  const held = new Promise<void>((resolve) => { release = resolve; });
  let calls = 0;
  await openApp(page, '/settings/emails', {
    permissions: ['platform.email.read'],
    answers: async ({ path }) => {
      if (!/email/.test(path)) return null;
      calls += 1;
      if (calls === 2) { await held; return list('Earlier filter'); }
      return list(calls === 1 ? 'No filter' : 'Later filter');
    },
  });
  await expect(page.getByText('No filter')).toBeVisible();
  const status = page.locator('form[role="search"] select').first();
  await status.selectOption({ index: 1 });
  await expect.poll(() => calls).toBe(2);
  await status.selectOption({ index: 2 });
  await expect(page.getByText('Later filter')).toBeVisible();
  release();
  await page.waitForTimeout(500);
  await expect(page.getByText('Later filter')).toBeVisible();
  await expect(page.getByText('Earlier filter')).toBeHidden();
});
