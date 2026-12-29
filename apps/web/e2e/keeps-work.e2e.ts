import { expect, test } from '@playwright/test';
import { ENTITY_ID, openApp, tokenWith, type Call } from './support';

/**
 * What a person has typed or opened is not lost or sent twice: a reply that never
 * arrives, a second click, and the access token being renewed while they work.
 */
const api = `/api/v1/entities/${ENTITY_ID}`;
const CUSTOMER = '00000000-0000-4000-8000-0000000000c1';
const BANK = '00000000-0000-4000-8000-0000000000b1';
const RECORD = '00000000-0000-4000-8000-0000000000d1';

const cashAccounts = { cashAccounts: [{ id: BANK, code: 'BANK', name: 'Main bank', accountType: 'BANK', currency: 'LBP', isActive: true }] };

test('a receipt whose reply was lost is sent again as the same receipt', async ({ page }) => {
  const sent: Call[] = [];
  await openApp(page, '/ar/receipts', {
    permissions: ['ar.invoice.read', 'ar.receipt.create'],
    answers: (call) => {
      if (call.path === `${api}/cash-accounts`) return { body: cashAccounts };
      if (call.path === `${api}/customers`) return { body: { customers: [{ id: CUSTOMER, code: 'C1', name: 'Cedar Books', is_active: true }] } };
      if (call.path === `${api}/ar-invoices`) return { body: { invoices: [], nextCursor: null } };
      if (call.path !== `${api}/ar-receipts`) return null;
      if (call.method === 'GET') return { body: { receipts: [], nextCursor: null } };
      sent.push(call);
      return sent.length === 1 ? 'lost' : { status: 201, body: { id: RECORD, receipt_number: 'R-1', realizedFx: '0' } };
    },
  });
  await page.getByRole('button', { name: 'New receipt' }).first().click();
  await page.locator('#set-party').selectOption(CUSTOMER);
  await page.locator('#set-cash').selectOption(BANK);
  await page.locator('#set-number').fill('R-1');
  await page.locator('#set-amount').fill('500');
  const save = page.getByRole('button', { name: 'Record and post' });
  await save.click();
  await expect(page.locator('.error[role="alert"]')).toBeVisible();
  await expect(page.locator('#set-amount')).toHaveValue('500');
  await save.click();
  await expect(page.locator('.success[role="status"]')).toBeVisible();
  const keys = sent.map((c) => (c.body as { idempotencyKey: string }).idempotencyKey);
  expect(keys).toHaveLength(2);
  expect(keys[1]).toBe(keys[0]);

  // The next one is another receipt.
  await page.getByRole('button', { name: 'New receipt' }).first().click();
  await page.locator('#set-party').selectOption(CUSTOMER);
  await page.locator('#set-cash').selectOption(BANK);
  await page.locator('#set-number').fill('R-2');
  await page.locator('#set-amount').fill('500');
  await save.click();
  await expect.poll(() => sent.length).toBe(3);
  expect((sent[2]!.body as { idempotencyKey: string }).idempotencyKey).not.toBe(keys[0]);
});

test('a project form cannot be sent twice, and says when it could not be sent', async ({ page }) => {
  let sent = 0;
  let reply: () => void = () => undefined;
  const held = new Promise<void>((done) => { reply = done; });
  await openApp(page, '/phase4?section=projects', {
    permissions: ['project.read', 'project.manage', 'projects.project.create', 'projects.project.read', 'projects.project.manage'],
    answers: async (call) => {
      if (call.path !== `${api}/projects` || call.method !== 'POST') return null;
      sent++;
      await held;
      return 'lost';
    },
  });
  await page.getByRole('button', { name: 'New project' }).first().click();
  await page.locator('#code').fill('P-1');
  await page.locator('#name').fill('Warehouse');
  const create = page.getByRole('button', { name: 'Create project' });
  await create.click();
  await expect(create).toBeDisabled();
  reply();
  await expect(page.getByText('Unable to create the project')).toBeVisible();
  await expect(create).toBeEnabled();
  await expect(page.locator('#name')).toHaveValue('Warehouse');
  expect(sent).toBe(1);
});

test('a bank statement being typed in survives the renewal of the access token', async ({ page }) => {
  const statementTokens: string[] = [];
  await openApp(page, '/cash/bank', {
    permissions: ['accounting.reconcile'], renews: true,
    answers: (call) => {
      if (call.path === `${api}/cash-accounts`) return { body: cashAccounts };
      if (!/\/(bank-)?statements$/.test(call.path)) return null;
      statementTokens.push(call.token);
      return { body: { statements: [] } };
    },
  });
  await page.getByRole('button', { name: 'Enter a statement' }).click();
  await page.locator('#st-ref').fill('ST-2026-12');
  // The list is read again with the new token: the renewal has reached the screen.
  await expect.poll(() => new Set(statementTokens).size, { timeout: 15_000 }).toBe(2);
  await expect(page.locator('#st-ref')).toHaveValue('ST-2026-12');
});

test('a renewal of the access token that fails in passing is tried again, keeping what was typed', async ({ page }) => {
  test.slow();
  let renewals = 0;
  const statementTokens = new Set<string>();
  await openApp(page, '/cash/bank', {
    permissions: ['accounting.reconcile'], renews: true,
    answers: (call) => {
      if (call.path === '/api/v1/refresh') return ++renewals === 1 ? 'lost' : null;
      if (call.path === `${api}/cash-accounts`) return { body: cashAccounts };
      if (!/\/(bank-)?statements$/.test(call.path)) return null;
      statementTokens.add(call.token);
      return { body: { statements: [] } };
    },
  });
  await page.getByRole('button', { name: 'Enter a statement' }).click();
  await page.locator('#st-ref').fill('ST-2026-12');
  await expect.poll(() => statementTokens.size, { timeout: 25_000 }).toBe(2);
  expect(renewals).toBe(2);
  await expect(page.locator('#st-ref')).toHaveValue('ST-2026-12');
});

test('a tab stops when another tab signed in as someone else, instead of carrying on as them', async ({ page }) => {
  const someoneElse = tokenWith([], 4102444800, '00000000-0000-4000-8000-0000000000ff');
  const used = new Set<string>();
  await openApp(page, '/journals', {
    renews: true,
    answers: (call) => {
      used.add(call.token);
      return call.path === '/api/v1/refresh' ? { body: { accessToken: someoneElse } } : null;
    },
  });
  await expect(page).toHaveURL(/\/sign-in\?ended=other-session&next=%2Fjournals/, { timeout: 15_000 });
  await expect(page.getByText('another tab signed in as a different user or company')).toBeVisible();
  expect(used.has(someoneElse)).toBe(false);
});

for (const [name, path, record] of [
  ['sales order', '/ar/orders', 'sales-orders'],
  ['requisition', '/ap/requisitions', 'purchase-requisitions'],
  ['payment run', '/ap/payment-runs', 'ap-payment-runs'],
  ['expense claim', '/ap/expense-claims', 'expense-claims'],
] as const) {
  test(`${name}: the record named in the address opens once, not again when the access token is renewed`, async ({ page }) => {
    const opened: string[] = [];
    const tokens = new Set<string>();
    await openApp(page, `${path}?id=${RECORD}`, {
      permissions: ['sales.order.read', 'purchase.order.read', 'purchase.requisition.read', 'ap.payment.read', 'ap.invoice.read', 'ap.payment_run.read', 'expenses.claim.read', 'expense.claim.read'],
      renews: true,
      answers: (call) => {
        if (call.path === `${api}/${record}`) tokens.add(call.token);
        if (call.path === `${api}/${record}/${RECORD}`) opened.push(call.token);
        return null;
      },
    });
    await expect.poll(() => tokens.size, { timeout: 15_000 }).toBe(2);
    expect(opened).toHaveLength(1);
  });
}

test('who may only look at bank statements is offered nothing that changes them', async ({ page }) => {
  const entry = { kind: 'receipt', id: RECORD, number: 'R-1', date: '2026-12-03', amount: '500.0000', partyName: 'Cedar Books', reference: null };
  const line = { description: 'Cedar Books', reference: null, status: 'UNMATCHED', match: null, suggestion: null };
  const summary = { id: CUSTOMER, statementDate: '2026-12-15', openingBalance: '0.0000', closingBalance: '700.0000', reference: 'DEC-1',
    cashAccount: { id: BANK, code: 'BANK', name: 'Main bank', currency: 'LBP' } };
  const answers = (call: Call) => {
    if (call.path === `${api}/cash-accounts`) return { body: cashAccounts };
    if (call.path === `${api}/bank-statements`) return { body: { statements: [{ ...summary, lineCount: 2, matchedCount: 0, createdAt: '2026-12-15T08:00:00.000Z' }] } };
    if (call.path !== `${api}/bank-statements/${CUSTOMER}`) return null;
    return { body: { ...summary, previous: null, openingDiffers: false, ledger: null, reconciliation: null, unmatchedBook: [entry],
      totals: { unmatchedLines: '700.0000', unmatchedBook: '500.0000' },
      lines: [{ ...line, id: 'l1', lineNumber: 1, date: '2026-12-03', amount: '500.0000', suggestion: entry }, { ...line, id: 'l2', lineNumber: 2, date: '2026-12-04', amount: '200.0000' }] } };
  };
  const changes = page.locator('main').getByRole('button', { name: /^(Enter a statement|Match|Match all|Remove)/ });
  await openApp(page, '/cash/bank', { permissions: ['cash.statement.read'], without: ['accounting.reconcile', 'cash.entry.create'], answers });
  await page.getByRole('button', { name: 'Open' }).click();
  await expect(page.locator('main').getByText('Not matched', { exact: true })).toHaveCount(2);
  await expect(changes).toHaveCount(0);
});
