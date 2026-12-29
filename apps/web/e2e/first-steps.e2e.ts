import { expect, test } from '@playwright/test';
import { openApp } from './support';

/** A new company has no legal entity: whoever may add one is shown where, anyone else is only told. */
const noEntities = (call: { path: string }) => (call.path === '/api/v1/entities' ? { body: { entities: [], nextCursor: null } } : null);

test('a new administrator goes from sign-in to adding the first legal entity', async ({ page }) => {
  await openApp(page, '/sign-in', { permissions: ['organization.entity.create'], answers: noEntities });
  await expect(page.getByText('This company has no active legal entity yet.')).toBeVisible();
  await page.getByRole('link', { name: 'Add a legal entity' }).click();
  await expect(page).toHaveURL(/\/entities$/);
  await expect(page.getByRole('heading', { name: 'Legal entities', exact: true })).toBeVisible();
});

test('someone who may not add one is only told', async ({ page }) => {
  await openApp(page, '/sign-in', { without: ['organization.entity.create'], answers: noEntities });
  await expect(page.getByText('This company has no active legal entity yet.')).toBeVisible();
  await expect(page.getByRole('link', { name: 'Add a legal entity' })).toHaveCount(0);
});
