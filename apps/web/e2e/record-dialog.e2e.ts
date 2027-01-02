import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test } from '@playwright/test';
import { accessibilityProblems } from './a11y';
import { openApp, type Call } from './support';

/** Opening a record shows it in a window over the list or the screen the reader is on. */
const fixture = (name: string) => JSON.parse(readFileSync(join(__dirname, 'fixtures', `${name}.json`), 'utf8'));
const summary = fixture('journals').journals[1];
const account = fixture('accounts').accounts[0];
const line = {
  currency: 'LBP', exchangeRate: '1', debitTxn: null, creditTxn: null, description: 'Paper', descriptionAr: null, accountId: account.id, accountCode: account.code, accountNameEn: account.nameEn,
  branchId: null, departmentId: null, costCenterId: null, profitCenterId: null, projectId: null, customerId: null, supplierId: null, employeeId: null, assetId: null, taxCodeId: null, taxClassification: null, taxAmountFunc: null,
};
const journal = {
  ...summary, periodId: '00000000-0000-4000-8000-000000000017', functionalCurrency: 'LBP', approvedBy: null, approvedAt: null, postedBy: null, postedAt: null,
  reversedAt: null, reversalJournalId: null, reversalReason: null, reversesJournalId: null, rejectedBy: null, rejectedAt: null, rejectionReason: null,
  cancelledAt: null, cancelledBy: null, cancellationReason: null, lastEditedAt: null, reversedBy: null, reverseOn: null, autoReversalProblem: null,
  descriptionAr: null, idempotencyKey: 'e2e', postingRuleVersion: null, journalImport: null, recurringJournal: null, people: {},
  lines: [
    { ...line, id: `${summary.id}-1`, lineNumber: 1, debitFunc: '12000000.0000', creditFunc: '0.0000' },
    { ...line, id: `${summary.id}-2`, lineNumber: 2, debitFunc: '0.0000', creditFunc: '12000000.0000' },
  ],
};
const answers = (call: Call) => (call.path === `/api/v1/journals/${summary.id}` ? { body: journal } : null);

test('a journal opens in a window over the list, and Esc goes back to where it was opened', async ({ page }) => {
  await openApp(page, '/journals', { answers });
  const opener = page.getByRole('row', { name: new RegExp(summary.journalNumber) }).getByRole('button', { name: summary.journalNumber });
  await opener.click();
  const dialog = page.getByRole('dialog', { name: new RegExp(summary.journalNumber) });
  await expect(dialog).toBeVisible();
  await expect(dialog.getByRole('heading', { name: new RegExp(summary.journalNumber) })).toBeFocused();
  await expect(page.locator('dialog:modal')).toHaveCount(1);
  await page.keyboard.press('Escape');
  await expect(dialog).toHaveCount(0);
  await expect(opener).toBeFocused();
});

test('a link to a journal opens it over the screen the reader is on', async ({ page }) => {
  await openApp(page, '/overview', { answers });
  await page.getByRole('link', { name: summary.journalNumber }).first().click();
  const dialog = page.getByRole('dialog', { name: new RegExp(summary.journalNumber) });
  await expect(dialog).toBeVisible();
  await expect(page).toHaveURL(/\/overview/);
  await dialog.getByRole('button', { name: 'Close window' }).click();
  await expect(dialog).toHaveCount(0);
  await page.getByRole('link', { name: summary.journalNumber }).first().click();
  await dialog.getByRole('link', { name: 'Open in Journals' }).click();
  await expect(page).toHaveURL(new RegExp(`/journals\\?id=${summary.id}`));
  await expect(dialog).toBeVisible();
});

for (const look of [{ locale: 'en' }, { locale: 'ar' }, { locale: 'en', theme: 'dark' }] as const) {
  test(`the window of a record is accessible, ${look.locale}${'theme' in look ? ' dark' : ''}`, async ({ page }) => {
    await openApp(page, `/journals?id=${summary.id}`, { answers, ...look });
    await expect(page.getByRole('dialog')).toBeVisible();
    await expect(page.getByRole('dialog')).toContainText(summary.journalNumber);
    expect(await accessibilityProblems(page)).toEqual([]);
  });
}

test('on a phone the window of a record fills the screen', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 700 });
  await openApp(page, `/journals?id=${summary.id}`, { answers });
  const box = (await page.getByRole('dialog').boundingBox())!;
  expect([box.x, Math.round(box.width), Math.round(box.height)]).toEqual([0, 390, 700]);
});
