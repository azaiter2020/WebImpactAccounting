import { expect, test } from '@playwright/test';
import { ENTITY_ID, openApp, type Call } from './support';

/** Opening balances: a file is checked, kept, and posted by someone else. */
const api = `/api/v1/entities/${ENTITY_ID}/opening-balances`;
const CLEARING = '00000000-0000-4000-8000-0000000000b1';
const BATCH = '00000000-0000-4000-8000-0000000000b2';
const clearingAccount = { id: CLEARING, code: '3900', nameEn: 'Opening balance clearing', nameAr: 'وسيط الأرصدة الافتتاحية' };
const row = { line: 2, reference: 'INV-1042', name: 'Cedar Books', date: '2026-10-15', dueDate: '2026-11-14', currency: 'EUR', amount: '200.0000', quantity: null, depreciation: null, total: '220.0000' };
const credit = { ...row, line: 3, reference: 'ADV-12', date: '2026-11-20', dueDate: null, amount: '-50.0000', total: '-55.0000' };
const batch = {
  id: BATCH, kind: 'CUSTOMER_INVOICES', openingDate: '2026-11-30', fileName: 'customers.csv', rowCount: 1, total: '220.0000', status: 'DRAFT', clearingAccount,
  createdBy: { id: '00000000-0000-4000-8000-0000000000b3', name: 'Rana Haddad' }, createdAt: '2026-12-01T08:00:00.000Z', postedBy: null, postedAt: null, journals: [],
};
const account = { ...clearingAccount, accountType: 'EQUITY', isActive: true, blockedForPosting: false, activeFrom: '2026-01-01', activeTo: null };

test('a file is checked before it is saved, with its problems by line', async ({ page }) => {
  const sent: Call[] = [];
  let batches: unknown[] = [];
  await openApp(page, '/journals/opening-balances', {
    permissions: ['accounting.journal.read', 'accounting.journal.create', 'accounting.coa.read'],
    answers: (call) => {
      if (call.path === `/api/v1/entities/${ENTITY_ID}/accounts`) return { body: { accounts: [account, { ...account, id: BATCH, code: '4000', accountType: 'REVENUE' }], nextCursor: null } };
      if (call.path !== api) return null;
      if (call.method === 'GET') return { body: { currency: 'USD', batches, clearing: [] } };
      sent.push(call);
      const body = call.body as { csv: string; dryRun: boolean };
      const bad = body.csv.includes('NOBODY');
      if (!body.dryRun) batches = [batch];
      return { status: body.dryRun ? 200 : 201, body: {
        dryRun: body.dryRun, batchId: body.dryRun ? null : BATCH, currency: 'USD', total: bad ? '0.0000' : '220.0000', rows: bad ? [] : [row, credit], existed: false,
        problems: bad ? [{ line: 2, subject: 'INV-1042', code: 'opening_no_customer', message: 'No customer', details: { value: 'NOBODY' } }] : [],
      } };
    },
  });
  await page.getByRole('button', { name: 'Load a file' }).first().click();
  await page.getByLabel('Opening date').fill('2026-11-30');
  // Income accounts are not offered.
  await expect(page.getByLabel('Clearing account').locator('option')).toHaveText(['Choose an account', '3900 Opening balance clearing']);
  const upload = (csv: string) => page.locator('input[type=file]').setInputFiles({ name: 'customers.csv', mimeType: 'text/csv', buffer: globalThis.Buffer.from(csv) });
  await upload('NOBODY');
  await expect(page.getByText('Choose the opening date and the clearing account first.')).toBeVisible();
  expect(sent).toHaveLength(0);
  // Chosen now: the same file is checked.
  await page.getByLabel('Clearing account').selectOption(CLEARING);
  await expect(page.getByText('No customer NOBODY in this company.')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Save for posting' })).toBeDisabled();
  await upload('fine');
  await expect(page.getByText('2 rows, ready to save.')).toBeVisible();
  await expect(page.getByRole('cell', { name: '200.00 EUR' })).toBeVisible();
  // A credit balance: money on the customer's account, never due.
  await expect(page.getByRole('row', { name: /ADV-12/ })).toContainText('On account');
  await expect(page.getByRole('row', { name: /ADV-12/ })).toContainText('50.00 EUR');
  await page.getByRole('button', { name: 'Save for posting' }).click();
  await expect(page.getByRole('status')).toHaveText('File saved. Someone else can now post it.');
  await expect(page.getByRole('button', { name: 'customers.csv' })).toBeVisible();
  expect(sent.at(-1)!.body).toMatchObject({ kind: 'CUSTOMER_INVOICES', openingDate: '2026-11-30', clearingAccountId: CLEARING, dryRun: false });
});

for (const locale of ['en', 'ar'] as const) {
  test(`someone else posts the file, and sees what the clearing account still holds (${locale})`, async ({ page }) => {
    let posted = false;
    const now = () => (posted ? { ...batch, status: 'POSTED', postedBy: { id: BATCH, name: 'Karim' }, postedAt: '2026-12-02T08:00:00.000Z', journals: [{ id: CLEARING, number: 'OB-1' }] } : batch);
    const app = await openApp(page, `/journals/opening-balances?id=${BATCH}`, {
      locale, permissions: ['accounting.journal.read', 'accounting.journal.approve'],
      answers: (call) => {
        if (call.path === api) return { body: { currency: 'USD', batches: [now()], clearing: [{ ...clearingAccount, balance: posted ? '-220.0000' : '0.0000' }] } };
        if (call.path === `${api}/${BATCH}`) return { body: { ...now(), rows: [row], problems: [] } };
        if (call.path === `${api}/${BATCH}/post`) { posted = true; return { body: now() }; }
        return null;
      },
    });
    // Nothing on the account yet, but not because everything is in.
    await expect(page.getByText(locale === 'en' ? 'Zero so far. Files not posted yet: 1' : 'صفر حتى الآن. ملفات لم تُرحَّل بعد: 1')).toBeVisible();
    await page.getByRole('button', { name: locale === 'en' ? 'Post' : 'ترحيل', exact: true }).click();
    await expect(page.getByRole('link', { name: 'OB-1' })).toBeVisible();
    await expect(page.getByText(locale === 'en' ? '220.00 USD credit' : 'دائن')).toBeVisible();
    await expect(page.getByRole('button', { name: locale === 'en' ? 'Post' : 'ترحيل', exact: true })).toHaveCount(0);
    expect(app).toBeTruthy();
  });
}
