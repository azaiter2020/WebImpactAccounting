import { expect, test } from '@playwright/test';
import { ENTITY_ID, openApp, type Call } from './support';

/** A form that cannot be saved says why, ties the reason to the field, and starts clean the next time. */
const api = `/api/v1/entities/${ENTITY_ID}`;

test('the reason a journal cannot be saved belongs to the field it is about, and moves on as it is put right', async ({ page }) => {
  await openApp(page, '/journals', { permissions: ['accounting.journal.create'] });
  await page.getByRole('button', { name: 'New journal' }).first().click();
  await page.locator('#je-description').fill('Rent');
  const save = page.getByRole('button', { name: 'Save as draft' });
  await save.click();
  const problem = page.locator('form .error[role="alert"]');
  const account = page.locator('#je-line-1-account');
  await expect(problem).toHaveText('Line 1: choose an account.');
  await expect(account).toHaveAttribute('aria-invalid', 'true');
  await expect(account).toHaveAccessibleDescription('Line 1: choose an account.');

  await account.selectOption({ index: 1 });
  await expect(account).not.toHaveAttribute('aria-invalid', /.*/);
  await expect(account).not.toHaveAttribute('aria-describedby', /.*/);
  await expect(page.locator('#je-line-1-debit')).toHaveAttribute('aria-invalid', 'true');
  await expect(page.locator('form [aria-invalid="true"]')).toHaveCount(1);
});

test('a form that checks one thing after another points to each field in turn', async ({ page }) => {
  await openApp(page, '/phase4', { permissions: ['assets.asset.read', 'assets.asset.create', 'assets.category.create', 'assets.category.manage'] });
  await page.getByRole('button', { name: 'Add category' }).click();
  const add = page.getByRole('button', { name: 'Add', exact: true });
  await add.click();
  await expect(page.locator('#cat-name')).toHaveAccessibleDescription('Give the name.');
  await page.locator('#cat-name').fill('Cars');
  await page.locator('#cat-life').fill('');
  await add.click();
  await expect(page.locator('#cat-life')).toHaveAccessibleDescription('Give the useful life as a whole number of months.');
  await expect(page.locator('#cat-life')).toHaveAttribute('aria-invalid', 'true');
  await expect(page.locator('#cat-name')).not.toHaveAttribute('aria-invalid', /.*/);
});

test('text shown while a form is being filled in describes its field without calling it wrong', async ({ page }) => {
  await openApp(page, '/ar', { permissions: ['ar.customer.read', 'ar.customer.create'] });
  await page.getByRole('button', { name: 'New customer' }).first().click();
  const wanting = page.locator('form .warning-text');
  await expect(wanting).toBeVisible();
  await expect(wanting).not.toHaveAttribute('role', /.*/);
  await expect(page.locator('form [aria-invalid]')).toHaveCount(0);
  const id = await wanting.getAttribute('id');
  await expect(page.locator(`form [aria-describedby~="${id}"]`)).toHaveCount(1);
});

test('a form opened again after saving is empty', async ({ page }) => {
  const sent: Call[] = [];
  await openApp(page, '/inventory', {
    permissions: ['inventory.item.read', 'inventory.item.create'],
    answers: (call) => {
      if (call.path !== `${api}/items` || call.method !== 'POST') return null;
      sent.push(call);
      return { status: 201, body: { id: '00000000-0000-4000-8000-0000000000a1', code: 'PAPER' } };
    },
  });
  const open = page.getByRole('button', { name: 'New item' }).first();
  await open.click();
  await page.locator('#code').fill('PAPER');
  await page.locator('#name').fill('Paper A4');
  await page.locator('#standardCost').fill('12');
  await page.locator('main form').getByRole('button', { name: /create|add/i }).first().click();
  await expect(page.locator('.success[role="status"]')).toBeVisible();
  expect(sent).toHaveLength(1);
  await open.click();
  await expect(page.locator('#code')).toHaveValue('');
  await expect(page.locator('#name')).toHaveValue('');
  await expect(page.locator('#standardCost')).toHaveValue('0');
});

test('the stock screen fetches what is far down only when the reader gets there', async ({ page }) => {
  const asked: string[] = [];
  await openApp(page, '/inventory', {
    permissions: ['inventory.item.read', 'inventory.warehouse.read'],
    answers: ({ path }) => { asked.push(path); return null; },
  });
  await expect(page.getByRole('heading', { level: 1, name: 'Inventory' })).toBeVisible();
  await page.waitForLoadState('networkidle');
  const far = /grni|inventory-accounts|reorder/;
  expect(asked.filter((p) => far.test(p))).toEqual([]);
  // The heading is there to be found all the same, and going to it loads the part.
  const accounts = page.getByRole('heading', { name: 'Accounts stock movements post to' });
  await accounts.scrollIntoViewIfNeeded();
  await expect.poll(() => asked.some((p) => /inventory-accounts/.test(p))).toBe(true);
});
