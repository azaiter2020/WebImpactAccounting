import { expect, test } from '@playwright/test';
import { ENTITY_ID, openApp, type Call } from './support';

const base = `/api/v1/entities/${ENTITY_ID}`;
const LEDGER = '00000000-0000-4000-8000-0000000000c3';

test('a removed bank statement leaves the list, and the screen says so', async ({ page }) => {
  const account = { id: '00000000-0000-4000-8000-0000000000b1', code: 'BANK', name: 'Bank USD', account_type: 'BANK', currency: 'USD', gl_account_id: LEDGER, is_active: true };
  const id = '00000000-0000-4000-8000-0000000000b2';
  const cashAccount = { id: account.id, code: 'BANK', name: 'Bank USD', currency: 'USD' };
  const head = { id, cashAccount, statementDate: '2026-11-30', openingBalance: '100.0000', closingBalance: '92.5000', reference: 'STMT-11' };
  const line = { id: LEDGER, lineNumber: 1, date: '2026-11-30', description: 'Bank charges', reference: null, amount: '-7.5000', status: 'UNMATCHED', match: null, suggestion: null };
  let removed = false;
  const answers = (call: Call) => {
    if (call.path === `${base}/cash-accounts`) return { body: { cashAccounts: [account] } };
    if (call.path === `${base}/bank-statements`) return { body: { statements: removed ? [] : [{ ...head, lineCount: 1, matchedCount: 0, createdAt: '2026-12-01T09:00:00Z' }] } };
    if (call.path !== `${base}/bank-statements/${id}`) return null;
    if (call.method === 'DELETE') { removed = true; return { status: 200, body: null }; }
    if (removed) return { status: 404, body: { error: 'Bank statement not found', code: 'statement_not_found' } };
    return { body: { ...head, lines: [line], previous: null, openingDiffers: false, unmatchedBook: [], totals: { unmatchedLines: '-7.5000', unmatchedBook: '0.0000' }, ledger: null, reconciliation: null } };
  };
  await openApp(page, '/cash/bank', { answers });
  await page.getByRole('button', { name: 'Open', exact: true }).click();
  await page.getByRole('button', { name: 'Remove the statement' }).click();
  await page.getByRole('button', { name: 'Remove it' }).click();
  await expect(page.getByText('Statement removed.')).toBeVisible();
  await expect(page.getByText('STMT-11')).toHaveCount(0);
  await expect(page.getByText('Bank statement not found.')).toHaveCount(0);
});
