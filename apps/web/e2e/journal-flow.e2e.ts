import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { Buffer } from 'node:buffer';
import { expect, test, type Page, type Route } from '@playwright/test';
import { callProblems } from './contract';

/**
 * End to end through the screens (T-018): sign in, write a journal, send it for
 * approval, sign in as someone else, approve and post it, and find it in the
 * trial balance. The API is a small fake kept in memory for the test: it keeps
 * the journals it is sent and works the trial balance out from the posted ones,
 * so the report shows what the screens did. Nothing reaches a real API or database.
 * Each call the fake cannot answer is listed, and the test fails on any.
 */
const fixture = (name: string) => JSON.parse(readFileSync(join(__dirname, 'fixtures', `${name}.json`), 'utf8'));

const ENTITY_ID = '00000000-0000-4000-8000-0000000000e1';
const NOW = new Date('2026-12-11T09:00:00+02:00');
const TODAY = '2026-12-11';
const me = fixture('me');
const accounts: { id: string; code: string; nameEn: string; nameAr: string; accountType: string }[] = fixture('accounts').accounts;
const RENT = accounts.find((a) => a.code === '611')!;
const BANK = accounts.find((a) => a.code === '512')!;

const people = {
  preparer: { ...me, email: 'preparer@example.com' },
  approver: { ...me, id: '00000000-0000-4000-8000-000000000002', email: 'approver@example.com', firstName: 'Karim', lastName: 'Saad', firstNameAr: 'كريم', lastNameAr: 'سعد' },
};
type Person = typeof people.preparer;

const base64url = (value: unknown) => Buffer.from(JSON.stringify(value)).toString('base64url');
// An hour, as a real token would: a far-off expiry would overflow the refresh timer and refresh at once.
const tokenFor = (p: Person) =>
  [base64url({ alg: 'none' }), base64url({ sub: p.id, tenantId: p.tenantId, roles: p.roles, permissions: p.permissions, exp: NOW.getTime() / 1000 + 3600 }), 'e2e'].join('.');
const personOf = (authorization: string | undefined) =>
  Object.values(people).find((p) => authorization === `Bearer ${tokenFor(p)}`) ?? null;

type Line = { accountId: string; debitFunc: string; creditFunc: string; debitTxn: string | null; creditTxn: string | null; description: string };
type Stored = { id: string; journalNumber: string; status: string; version: number; description: string; accountingDate: string; createdBy: string; submittedBy: string | null; approvedBy: string | null; postedBy: string | null; lines: Line[] };

const amount = (v: string | undefined | null) => Number(v ?? 0).toFixed(4);

/** What the screens send: a sign-in, a journal or a workflow step (only the fields the fake reads). */
type Sent = {
  email?: string; password?: string; expectedVersion?: number; description?: string; accountingDate?: string;
  lines?: { accountId: string; debitTxn?: string; creditTxn?: string; debitFunc?: string; creditFunc?: string; description: string }[];
};

function fakeApi() {
  const journals: Stored[] = [];
  const unanswered: string[] = [];
  const contractProblems: string[] = [];
  const requests: { method: string; path: string; body: unknown }[] = [];
  /** Who the refresh cookie belongs to: set at sign-in, cleared at sign-out. */
  let signedIn: Person | null = null;

  const summary = (j: Stored) => ({
    id: j.id, journalNumber: j.journalNumber, accountingDate: j.accountingDate, documentDate: j.accountingDate, status: j.status, source: 'MANUAL',
    description: j.description, transactionCurrency: 'LBP', exchangeRate: '1',
    totalDebitFunc: amount(String(j.lines.reduce((s, l) => s + Number(l.debitFunc), 0))),
    totalCreditFunc: amount(String(j.lines.reduce((s, l) => s + Number(l.creditFunc), 0))),
    createdAt: NOW.toISOString(), createdBy: j.createdBy, createdByEmail: people.preparer.email, submittedBy: j.submittedBy,
    submittedAt: j.submittedBy ? NOW.toISOString() : null, lastEditedBy: null, editedByIds: [], version: j.version, fileCount: 0,
  });
  const detail = (j: Stored) => ({
    ...summary(j), periodId: '00000000-0000-4000-8000-000000000017', functionalCurrency: 'LBP',
    approvedBy: j.approvedBy, approvedAt: j.approvedBy ? NOW.toISOString() : null, postedBy: j.postedBy, postedAt: j.postedBy ? NOW.toISOString() : null,
    reversedAt: null, reversalJournalId: null, reversalReason: null, reversesJournalId: null, rejectedBy: null, rejectedAt: null, rejectionReason: null,
    cancelledAt: null, cancelledBy: null, cancellationReason: null, lastEditedAt: null, reversedBy: null, reverseOn: null, autoReversalProblem: null,
    descriptionAr: null, idempotencyKey: `e2e-${j.id}`, postingRuleVersion: null, journalImport: null, recurringJournal: null,
    people: { [people.preparer.id]: 'Rania Haddad', [people.approver.id]: 'Karim Saad' },
    lines: j.lines.map((l, i) => {
      const account = accounts.find((a) => a.id === l.accountId)!;
      return {
        id: `${j.id}-${i}`, lineNumber: i + 1, accountCode: account.code, accountNameEn: account.nameEn, ...l, currency: 'LBP', exchangeRate: '1', descriptionAr: null,
        branchId: null, departmentId: null, costCenterId: null, profitCenterId: null, projectId: null, customerId: null, supplierId: null, employeeId: null, assetId: null,
        taxCodeId: null, taxClassification: null, taxAmountFunc: null,
      };
    }),
  });
  const trialBalance = () => {
    const rows = new Map<string, { debit: number; credit: number }>();
    for (const j of journals.filter((x) => x.status === 'POSTED')) {
      for (const l of j.lines) {
        const row = rows.get(l.accountId) ?? { debit: 0, credit: 0 };
        row.debit += Number(l.debitFunc);
        row.credit += Number(l.creditFunc);
        rows.set(l.accountId, row);
      }
    }
    const list = [...rows].map(([id, r]) => {
      const a = accounts.find((x) => x.id === id)!;
      const net = r.debit - r.credit;
      return {
        accountId: id, accountCode: a.code, accountNameEn: a.nameEn, accountNameAr: a.nameAr, accountType: a.accountType,
        openingDebit: amount('0'), openingCredit: amount('0'), periodDebit: amount(String(r.debit)), periodCredit: amount(String(r.credit)),
        closingDebit: amount(String(Math.max(net, 0))), closingCredit: amount(String(Math.max(-net, 0))),
      };
    }).sort((x, y) => x.accountCode.localeCompare(y.accountCode));
    const total = (k: keyof (typeof list)[number]) => amount(String(list.reduce((s, r) => s + Number(r[k]), 0)));
    return {
      reportDate: TODAY, fromDate: '2026-12-01', toDate: TODAY, currency: 'LBP', accounts: list,
      totals: {
        totalOpeningDebit: amount('0'), totalOpeningCredit: amount('0'), totalPeriodDebit: total('periodDebit'), totalPeriodCredit: total('periodCredit'),
        totalClosingDebit: total('closingDebit'), totalClosingCredit: total('closingCredit'),
      },
    };
  };

  function answer(method: string, path: string, query: URL['searchParams'], body: Sent | null, who: Person | null): { status?: number; body: unknown } | null {
    const entity = `/api/v1/entities/${ENTITY_ID}`;
    if (method === 'POST' && path === '/api/v1/login') {
      const person = Object.values(people).find((p) => p.email === body?.email);
      if (!person || body?.password !== 'correct horse battery staple') return { status: 401, body: { error: 'Invalid email or password', code: 'invalid_credentials' } };
      signedIn = person;
      return { body: { accessToken: tokenFor(person), user: { id: person.id, email: person.email, firstName: person.firstName, lastName: person.lastName, tenantId: person.tenantId, roles: person.roles, mfaEnabled: false, passwordChangeRequired: false } } };
    }
    if (method === 'POST' && path === '/api/v1/logout') {
      signedIn = null;
      return { body: { message: 'Signed out' } };
    }
    if (method === 'POST' && path === '/api/v1/refresh') {
      return signedIn ? { body: { accessToken: tokenFor(signedIn) } } : { status: 401, body: { error: 'Your session has ended' } };
    }
    if (!who) return { status: 401, body: { error: 'Sign in first' } };
    if (method === 'GET') {
      if (path === '/api/v1/me') return { body: who };
      if (path === '/api/v1/me/tenants') return { body: { tenants: [{ id: who.tenantId, name: 'Cedar Trading', role: 'tenant_admin', current: true }] } };
      if (path === '/api/v1/entities') return { body: { entities: [{ id: ENTITY_ID, name: 'Cedar Trading', legalName: 'Cedar Trading SAL', baseCurrency: 'LBP', status: 'ACTIVE', createdAt: NOW.toISOString() }], nextCursor: null } };
      if (path === '/api/v1/notifications') return { body: fixture('notifications') };
      if (path === '/api/v1/currencies') return { body: fixture('currencies') };
      if (path === `${entity}/periods`) return { body: fixture('periods') };
      if (path === `${entity}/accounts`) return { body: fixture('accounts') };
      // No branches, departments, cost or profit centres, or projects to tag lines with.
      if (path === `${entity}/branches`) return { body: { branches: [] } };
      if (/^\/api\/v1\/entities\/[^/]+\/(departments|cost_centers|profit_centers)$/.test(path)) return { body: { items: [] } };
      if (path === `${entity}/project-costs`) return { body: { projects: [] } };
      // No customers or suppliers, so no control accounts asking lines for one.
      if (path === `${entity}/customers`) return { body: { customers: [] } };
      if (path === `${entity}/suppliers`) return { body: { suppliers: [] } };
      if (path === `${entity}/journals`) {
        const status = query.get('status');
        return { body: { journals: journals.filter((j) => !status || j.status === status).map(summary).reverse(), nextCursor: null } };
      }
      const one = path.match(/^\/api\/v1\/journals\/([^/]+)$/);
      if (one) {
        const j = journals.find((x) => x.id === one[1]);
        return j ? { body: detail(j) } : { status: 404, body: { error: 'Journal not found' } };
      }
      if (path === `${entity}/reports/trial-balance`) return { body: trialBalance() };
      // The trial balance asks which invoices are still drafts: none here.
      if (path === `${entity}/ar-invoices` || path === `${entity}/ap-invoices`) return { body: { invoices: [], nextCursor: null } };
      // The overview after signing in: whether its figures are asked for before the test moves on is a matter of timing.
      if (path === `${entity}/reports/profit-and-loss`) return { body: fixture(query.get('compareTo') ? 'report-pl-compare' : 'report-pl') };
      if (path === `${entity}/reports/cash-flow`) return { body: fixture('report-cf') };
      if (path === `${entity}/reports/balance-sheet`) return { body: fixture('report-bs') };
    }
    if (method === 'POST' && path === `${entity}/journals` && body) {
      const n = journals.length + 1;
      const j: Stored = {
        id: `00000000-0000-4000-8000-0000000009${String(n).padStart(2, '0')}`, journalNumber: `JE-0001${String(n).padStart(2, '0')}`, status: 'DRAFT', version: 1,
        description: body.description ?? '', accountingDate: body.accountingDate ?? TODAY, createdBy: who.id, submittedBy: null, approvedBy: null, postedBy: null,
        lines: (body.lines ?? []).map((l) => ({
          accountId: l.accountId, debitTxn: l.debitTxn ?? null, creditTxn: l.creditTxn ?? null,
          debitFunc: amount(l.debitFunc ?? l.debitTxn), creditFunc: amount(l.creditFunc ?? l.creditTxn), description: l.description,
        })),
      };
      journals.push(j);
      return { status: 201, body: { id: j.id, journalNumber: j.journalNumber, status: j.status, version: j.version, accountingDate: j.accountingDate } };
    }
    const step = path.match(/^\/api\/v1\/journals\/([^/]+)\/(submit|approve|post)$/);
    if (method === 'POST' && step) {
      const j = journals.find((x) => x.id === step[1]);
      if (!j) return { status: 404, body: { error: 'Journal not found' } };
      if (body?.expectedVersion !== j.version) return { status: 409, body: { error: 'Changed by someone else', code: 'version_conflict' } };
      const action = step[2];
      const from = { submit: 'DRAFT', approve: 'SUBMITTED', post: 'APPROVED' }[action as 'submit'];
      if (j.status !== from) return { status: 409, body: { error: `Journal is ${j.status}` } };
      if (action !== 'submit' && j.createdBy === who.id) return { status: 403, body: { error: 'You cannot approve your own journal', code: 'sod_self_approval' } };
      j.status = { submit: 'SUBMITTED', approve: 'APPROVED', post: 'POSTED' }[action as 'submit'];
      if (action === 'submit') j.submittedBy = who.id;
      if (action === 'approve') j.approvedBy = who.id;
      if (action === 'post') j.postedBy = who.id;
      j.version++;
      const at = { submit: 'submittedAt', approve: 'approvedAt', post: 'postedAt' }[action as 'submit'];
      return { body: { id: j.id, status: j.status, version: j.version, journalNumber: j.journalNumber, [at]: NOW.toISOString() } };
    }
    return null;
  }

  async function handle(route: Route) {
    const request = route.request();
    const url = new URL(request.url());
    let body: Sent | null = null;
    try {
      body = request.postDataJSON();
    } catch { /* no body */ }
    requests.push({ method: request.method(), path: url.pathname, body });
    const found = answer(request.method(), url.pathname, url.searchParams, body, personOf(request.headers()['authorization']));
    contractProblems.push(...callProblems({ method: request.method(), url, body, status: found ? found.status ?? 200 : undefined, answer: found?.body }));
    if (!found) {
      unanswered.push(`${request.method()} ${url.pathname}${url.search}`);
      return route.fulfill({ status: 404, contentType: 'application/json', body: JSON.stringify({ error: 'No e2e fake' }) });
    }
    return route.fulfill({ status: found.status ?? 200, contentType: 'application/json', body: JSON.stringify(found.body) });
  }

  return { journals, unanswered, requests, contractProblems, handle };
}

async function signIn(page: Page, email: string) {
  await page.goto('/sign-in');
  await page.locator('input[type="email"]').fill(email);
  await page.locator('input[type="password"]').fill('correct horse battery staple');
  await page.locator('form button[type="submit"]').click();
  // With one entity the app picks it and opens the overview; a busy dev server can take a few seconds to serve it.
  await expect(page.locator('main.main h1')).toBeVisible({ timeout: 20_000 });
}

test('sign in, write a journal, have it approved and posted, and see it in the trial balance', async ({ page }) => {
  // Two sign-ins and four screens: about 20 s alone, but past the usual 60 s on a dev server busy with the rest of the suite.
  test.setTimeout(180_000);
  const api = fakeApi();
  await page.clock.setFixedTime(NOW);
  await page.context().addCookies([{ name: 'impact.locale', value: 'en', url: process.env['E2E_BASE_URL'] ?? 'http://localhost:3000' }]);
  await page.route('**/api/v1/**', api.handle);

  // The preparer writes the rent and sends it for approval.
  await signIn(page, people.preparer.email);
  await page.goto('/journals');
  await page.getByRole('button', { name: 'New journal' }).click();
  await page.locator('#je-description').fill('December rent');
  await page.getByLabel('Account 1', { exact: true }).selectOption(RENT.id);
  await page.getByLabel('Debit 1', { exact: true }).fill('45000000');
  await page.getByLabel('Account 2', { exact: true }).selectOption(BANK.id);
  await page.getByLabel('Credit 2', { exact: true }).fill('45000000');
  await page.getByRole('button', { name: 'Save as draft' }).click();
  await expect(page.getByText('JE-000101').first()).toBeVisible();
  expect(api.journals[0]).toMatchObject({ status: 'DRAFT', description: 'December rent' });
  expect(api.journals[0]!.lines.map((l) => [l.accountId, l.debitFunc, l.creditFunc])).toEqual([
    [RENT.id, '45000000.0000', '0.0000'], [BANK.id, '0.0000', '45000000.0000'],
  ]);
  await page.getByRole('button', { name: 'Submit for approval' }).first().click();
  await expect.poll(() => api.journals[0]!.status).toBe('SUBMITTED');
  await page.waitForLoadState('networkidle');
  // Segregation of duties: the preparer is not offered their own approval.
  await expect(page.getByRole('button', { name: /^Approve/ })).toHaveCount(0);

  // Someone else approves and posts it.
  await page.evaluate(() => globalThis.sessionStorage.clear());
  await page.context().clearCookies({ name: 'impact.refresh' }).catch(() => {});
  await signIn(page, people.approver.email);
  await page.goto('/journals');
  await page.getByText('JE-000101').first().click();
  await page.getByRole('button', { name: /^Approve/ }).first().click();
  await expect.poll(() => api.journals[0]!.status).toBe('APPROVED');
  // Post only once the screen has the approved journal (and its new version) back.
  await page.waitForLoadState('networkidle');
  await expect(page.getByRole('button', { name: /^Approve/ })).toHaveCount(0);
  await page.getByRole('button', { name: /^Post/ }).first().click();
  // Posting asks first: it can only be undone by a reversal.
  await expect(page.getByText('Post JE-000101 to the ledger on 2026-12-11?', { exact: false })).toBeVisible();
  await page.getByRole('button', { name: 'Post', exact: true }).last().click();
  await expect.poll(() => api.journals[0]!.status).toBe('POSTED');
  expect(api.journals[0]).toMatchObject({ createdBy: people.preparer.id, approvedBy: people.approver.id, postedBy: people.approver.id });

  // The trial balance shows it, and balances.
  await page.goto('/reports/trial-balance');
  const rent = page.locator('table tbody tr', { hasText: '611' }).first();
  await expect(rent).toContainText('45,000,000');
  await expect(page.locator('table tbody tr', { hasText: '512' }).first()).toContainText('45,000,000');
  expect(api.unanswered, 'API calls the fake did not answer').toEqual([]);
  // Every call the screens made, sign-in and workflow steps included, fits the API's published contract,
  // and so does every answer the fake gave.
  expect(api.contractProblems, 'API calls that do not fit the published contract').toEqual([]);
});
