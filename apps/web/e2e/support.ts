import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { Buffer } from 'node:buffer';
import { expect, type Page } from '@playwright/test';
import { callProblems } from './contract';

/**
 * A signed-in browser with a fixed clock and an API answered from e2e/fixtures
 * (anonymised answers of the dev API: the draft Lebanese chart, a fiscal year,
 * thirteen journals). Calls without a fixture get a 404 and are listed in
 * `unanswered`, so a screen that starts calling something new fails the test
 * instead of drawing an error that would end up in the baseline. Every call is also
 * checked against the API's published contract (method, path, query and body), and
 * each fixture's answer against the fields the API always returns.
 */
const fixture = (name: string) => JSON.parse(readFileSync(join(__dirname, 'fixtures', `${name}.json`), 'utf8'));

const BASE_URL = process.env['E2E_BASE_URL'] ?? 'http://localhost:3000';
export const ENTITY_ID = '00000000-0000-4000-8000-0000000000e1';
const NOW = new Date('2026-12-11T09:00:00+02:00');

const me = fixture('me');
const journals = fixture('journals');

/** An unsigned token: the screens only read roles and permissions from it, and every call is answered here. */
const base64url = (value: unknown) => Buffer.from(JSON.stringify(value)).toString('base64url');
export const tokenWith = (permissions: string[], exp = 4102444800, sub: string = me.id) =>
  [base64url({ alg: 'none' }), base64url({ sub, roles: me.roles, permissions, exp }), 'e2e'].join('.');

const session = {
  accessToken: tokenWith(me.permissions),
  refreshable: false,
  user: { id: me.id, email: me.email, firstName: me.firstName, lastName: me.lastName, tenantId: me.tenantId, roles: me.roles },
  entityId: ENTITY_ID,
  entityName: 'Cedar Trading',
};

type Answer = { status?: number; body: unknown };
/** One call a screen made; `answers` gets it before the fixtures do. */
export type Call = { method: string; path: string; body: unknown; token: string };

/** The payroll run, its employees and the pay summary of the payroll fixtures. */
const PAYROLL_RUN_ID = '00000000-0000-4000-8000-0000000000a1';
export const PAYROLL = {
  runId: PAYROLL_RUN_ID,
  employees: { '00000000-0000-4000-8000-000000000101': 'payslip-e1', '00000000-0000-4000-8000-000000000102': 'payslip-e2' } as Record<string, string>,
};

function answer(method: string, path: string, query: { get(name: string): string | null }, meBody: unknown = me): Answer | null {
  if (method !== 'GET') return null;
  if (path === '/api/v1/me') return { body: meBody };
  if (path === '/api/v1/entities') return { body: fixture('entities') };
  if (path === `/api/v1/entities/${ENTITY_ID}`) return { body: fixture('entity') };
  if (path === `/api/v1/entities/${ENTITY_ID}/payroll-runs/${PAYROLL_RUN_ID}`) return { body: fixture('payroll-run') };
  const slip = path.match(new RegExp(`^/api/v1/entities/${ENTITY_ID}/payroll-runs/${PAYROLL_RUN_ID}/payslips/([0-9a-f-]+)$`));
  if (slip && PAYROLL.employees[slip[1]!]) return { body: fixture(PAYROLL.employees[slip[1]!]!) };
  if (path === `/api/v1/entities/${ENTITY_ID}/payroll-summary`) return { body: fixture('payroll-summary') };
  if (path === '/api/v1/notifications') return { body: fixture('notifications') };
  if (path === '/api/v1/currencies') return { body: fixture('currencies') };
  if (path === `/api/v1/entities/${ENTITY_ID}/periods`) return { body: fixture('periods') };
  if (path === `/api/v1/entities/${ENTITY_ID}/depreciation-runs`) return { body: fixture('depreciation-runs') };
  if (path === `/api/v1/entities/${ENTITY_ID}/accounts`) return { body: fixture('accounts') };
  if (path === `/api/v1/entities/${ENTITY_ID}/reports/balance-sheet`) return { body: fixture('report-bs') };
  if (path === `/api/v1/entities/${ENTITY_ID}/reports/cash-flow`) return { body: fixture('report-cf') };
  if (path === `/api/v1/entities/${ENTITY_ID}/reports/profit-and-loss`) {
    return { body: fixture(query.get('compareTo') ? 'report-pl-compare' : 'report-pl') };
  }
  if (path === `/api/v1/entities/${ENTITY_ID}/journals`) {
    const status = query.get('status');
    const list = journals.journals.filter((j: { status: string }) => !status || j.status === status);
    return { body: { journals: list, nextCursor: null } };
  }
  return null;
}

/**
 * permissions: more than the fixture user's own, for screens that need them (the menu stays as it is in the pictures otherwise);
 * without: fixture permissions taken away, to see a screen as someone who lacks them;
 * answers: this test's own answers, 'lost' for a call whose reply never arrives; null leaves it to the fixtures;
 * renews: the access token is close to its end, and is renewed a few seconds after the page opens.
 */
export async function openApp(page: Page, path: string, options: { locale?: 'en' | 'ar'; theme?: 'light' | 'dark'; collapsed?: boolean; permissions?: string[]; without?: string[];
  answers?: (call: Call) => Answer | 'lost' | null | Promise<Answer | 'lost' | null>; renews?: boolean } = {}) {
  const permissions = [...new Set([...me.permissions, ...(options.permissions ?? [])])].filter((p) => !(options.without ?? []).includes(p));
  const meBody = { ...me, permissions };
  const signedIn = {
    ...session,
    ...(options.permissions || options.without ? { accessToken: tokenWith(permissions) } : {}),
    ...(options.renews ? { accessToken: tokenWith(permissions, NOW.getTime() / 1000 + 8), refreshable: true } : {}),
  };
  const unanswered: string[] = [];
  const notPublished: string[] = [];
  /** What the Content Security Policy (next.config.js) blocked: a screen that needs it widened. */
  const blocked: string[] = [];
  page.on('console', (message) => {
    if (message.type() === 'error' && /Content Security Policy/i.test(message.text())) blocked.push(message.text());
  });
  await page.clock.setFixedTime(NOW);
  await page.context().addCookies([
    { name: 'impact.locale', value: options.locale ?? 'en', url: BASE_URL },
    ...(options.theme ? [{ name: 'impact.theme', value: options.theme, url: BASE_URL }] : []),
  ]);
  await page.addInitScript(({ session, collapsed }) => {
    // Once per tab: a later page of it keeps what the app made of the session (signed out, say).
    if (!globalThis.sessionStorage.getItem('e2e.signedIn')) {
      globalThis.sessionStorage.setItem('e2e.signedIn', '1');
      globalThis.sessionStorage.setItem('impact-erp.session', session);
    }
    globalThis.localStorage.setItem('impact.sidebarCollapsed', collapsed ? '1' : '0');
  }, { session: JSON.stringify(signedIn), collapsed: options.collapsed ?? false });
  await page.route('**/api/v1/**', async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    let body: unknown;
    try {
      body = request.postDataJSON();
    } catch { /* no JSON body */ }
    const own = await options.answers?.({ method: request.method(), path: url.pathname, body, token: request.headers()['authorization']?.replace('Bearer ', '') ?? '' });
    if (own === 'lost') return route.abort('connectionreset');
    const renewed: Answer | null = options.renews && url.pathname === '/api/v1/refresh' ? { body: { accessToken: tokenWith(permissions, NOW.getTime() / 1000 + 3600) } } : null;
    const found = own ?? renewed ?? answer(request.method(), url.pathname, url.searchParams, meBody);
    notPublished.push(...callProblems({ method: request.method(), url, body, status: found ? found.status ?? 200 : undefined, answer: found?.body }));
    if (!found) {
      unanswered.push(`${request.method()} ${url.pathname}${url.search}`);
      return route.fulfill({ status: 404, contentType: 'application/json', body: JSON.stringify({ error: 'No e2e fixture' }) });
    }
    return route.fulfill({ status: found.status ?? 200, contentType: 'application/json', body: JSON.stringify(found.body) });
  });
  await page.goto(path);
  await expect(page.locator('html')).toHaveAttribute('dir', options.locale === 'ar' ? 'rtl' : 'ltr');
  return {
    /** Fails if a screen called the API for something the fixtures do not hold, or that the API does not publish. */
    expectAllAnswered: () => {
      expect(unanswered, 'API calls without a fixture').toEqual([]);
      expect(notPublished, 'API calls that do not fit the published contract').toEqual([]);
      expect(blocked, 'what the Content Security Policy blocked').toEqual([]);
    },
    /** Fails if a call or a fixture's answer does not fit the API's published contract. */
    expectAllPublished: () => {
      expect(notPublished, 'API calls that do not fit the published contract').toEqual([]);
      expect(blocked, 'what the Content Security Policy blocked').toEqual([]);
    },
  };
}
