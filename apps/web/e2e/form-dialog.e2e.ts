import { expect, test } from '@playwright/test';
import { accessibilityProblems } from './a11y';
import { ENTITY_ID, openApp } from './support';

/** Adding and changing a record happens in a window over the page. */
const api = `/api/v1/entities/${ENTITY_ID}`;
const items = { permissions: ['inventory.item.read', 'inventory.item.create'] };

test('the window opens on its first field, covers the page and closes with Esc while nothing is typed', async ({ page }) => {
  await openApp(page, '/inventory', items);
  const open = page.getByRole('button', { name: 'New item' }).first();
  await open.click();
  const dialog = page.getByRole('dialog', { name: 'New item' });
  await expect(dialog).toBeVisible();
  await expect(page.locator('#code')).toBeFocused();
  await expect(page.locator('dialog:modal')).toHaveCount(1);
  await page.keyboard.press('Escape');
  await expect(dialog).toHaveCount(0);
  await expect(open).toBeFocused();
});

test('closing asks first once something is typed, and a click beside the window does nothing', async ({ page }) => {
  await openApp(page, '/inventory', items);
  await page.getByRole('button', { name: 'New item' }).first().click();
  await page.locator('#code').fill('PAPER');
  const dialog = page.getByRole('dialog', { name: 'New item' });
  await page.mouse.click(5, 5);
  await expect(dialog).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(dialog.getByText('What you have entered is not saved.')).toBeVisible();
  await dialog.getByRole('button', { name: 'Keep editing' }).click();
  await expect(page.locator('#code')).toHaveValue('PAPER');
  await dialog.getByRole('button', { name: 'Close window' }).click();
  await dialog.getByRole('button', { name: 'Close without saving' }).click();
  await expect(dialog).toHaveCount(0);
});

test('why a save failed is shown in the window, which stays open with what was typed', async ({ page }) => {
  await openApp(page, '/inventory', {
    ...items,
    answers: (call) => (call.path === `${api}/items` && call.method === 'POST' ? { status: 409, body: { error: 'Item code PAPER is taken' } } : null),
  });
  await page.getByRole('button', { name: 'New item' }).first().click();
  const dialog = page.getByRole('dialog', { name: 'New item' });
  await page.locator('#code').fill('PAPER');
  await page.locator('#name').fill('Paper A4');
  await page.locator('#standardCost').fill('12');
  await dialog.locator('form button[type="submit"]').click();
  await expect(dialog.getByRole('alert')).toBeVisible();
  await expect(page.locator('#code')).toHaveValue('PAPER');
});

test('changing a row opens the window over the list', async ({ page }) => {
  await openApp(page, '/accounts', { permissions: ['accounting.account.read', 'accounting.account.manage', 'accounting.coa.manage', 'accounting.account.create', 'accounting.account.update'] });
  await page.getByRole('button', { name: 'Edit 101' }).first().click();
  const dialog = page.getByRole('dialog');
  await expect(dialog).toBeVisible();
  await expect(dialog.locator('#ea-name')).toBeFocused();
  await dialog.getByRole('button', { name: 'Cancel' }).click();
  await expect(dialog).toHaveCount(0);
});

for (const locale of ['en', 'ar'] as const) {
  test(`the window is accessible, ${locale}`, async ({ page }) => {
    await openApp(page, '/inventory', { ...items, locale });
    await page.getByRole('button', { name: locale === 'ar' ? 'صنف جديد' : 'New item' }).first().click();
    await expect(page.getByRole('dialog')).toBeVisible();
    expect(await accessibilityProblems(page)).toEqual([]);
  });
}

test('on a phone the window fills the screen', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 700 });
  await openApp(page, '/inventory', items);
  await page.getByRole('button', { name: 'New item' }).first().click();
  const box = (await page.getByRole('dialog', { name: 'New item' }).boundingBox())!;
  expect([box.x, Math.round(box.width), Math.round(box.height)]).toEqual([0, 390, 700]);
});
