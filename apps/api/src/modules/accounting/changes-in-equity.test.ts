import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { Money } from '@impact-erp/domain';
import { TestData, callReadingAmounts as call, integrationEnabled, login, startApp, type TestTenant } from '../../test/fixtures.js';
import { buildChangesInEquity, UNCLOSED_EARNINGS, type ChangesInEquityRow } from './changes-in-equity.js';

const row = (code: string, type: string, before: string, increases: string, decreases: string, transfer = '0', oci: string | null = null): ChangesInEquityRow =>
  ({ account_id: code, account_code: code, account_name: code, account_type: type, oci_classification: oci, before_net: before, increases, decreases, transfer_net: transfer });

const COLUMNS = ['opening', 'profit', 'otherComprehensiveIncome', 'contributions', 'distributions', 'transfers', 'closing'] as const;
/** [name, opening, profit, OCI, contributions, distributions, transfers, closing] per component */
const table = (soce: ReturnType<typeof buildChangesInEquity>) => soce.components.map((c) =>
  [c.name, ...COLUMNS.map((k) => Money.toString(c[k], 0))]);

describe('buildChangesInEquity', () => {
  it('reconciles each component from opening to closing, with unclosed earnings last', () => {
    const soce = buildChangesInEquity([
      row('3000', 'EQUITY', '1000', '500', '0'),          // shares issued
      row('3100', 'EQUITY', '0', '0', '0', '10'),         // legal reserve, from retained earnings
      row('3200', 'EQUITY', '50', '0', '30', '-10'),      // retained earnings: dividend, transfer
      row('4000', 'REVENUE', '400', '200', '0'),
      row('6000', 'EXPENSE', '-100', '0', '80'),
    ]);
    expect(table(soce)).toEqual([
      ['3000', '1000', '0', '0', '500', '0', '0', '1500'],
      ['3100', '0', '0', '0', '0', '0', '10', '10'],
      ['3200', '50', '0', '0', '0', '-30', '-10', '10'],
      [UNCLOSED_EARNINGS, '300', '120', '0', '0', '0', '0', '420'],
    ]);
    expect(soce.components[3]).toMatchObject({ accountId: null, accountCode: null });
    expect(COLUMNS.map((k) => Money.toString(soce.total[k], 0))).toEqual(['1350', '120', '0', '500', '-30', '0', '1940']);
    expect(Money.toString(soce.total.comprehensiveIncome, 0)).toBe('120');
  });

  it('reads the movements of an OCI reserve as other comprehensive income, net', () => {
    const soce = buildChangesInEquity([
      // Revaluation surplus: 300 up, 20 of deferred tax on it, 50 realised to retained earnings.
      row('3400', 'EQUITY', '100', '300', '20', '-50', 'NOT_RECLASSIFIED'),
      row('3500', 'EQUITY', '0', '0', '40', '0', 'MAY_BE_RECLASSIFIED'),
      row('3200', 'EQUITY', '0', '0', '0', '50'),
      row('4000', 'REVENUE', '0', '90', '0'),
    ]);
    expect(table(soce)).toEqual([
      ['3400', '100', '0', '280', '0', '0', '-50', '330'],
      ['3500', '0', '0', '-40', '0', '0', '0', '-40'],
      ['3200', '0', '0', '0', '0', '0', '50', '50'],
      [UNCLOSED_EARNINGS, '0', '90', '0', '0', '0', '0', '90'],
    ]);
    expect(soce.components.map((c) => Money.toString(c.comprehensiveIncome, 0))).toEqual(['280', '-40', '0', '90']);
    expect(Money.toString(soce.total.otherComprehensiveIncome, 0)).toBe('240');
    expect(Money.toString(soce.total.comprehensiveIncome, 0)).toBe('330');
    expect(Money.toString(soce.total.transfers, 0)).toBe('0');
  });

  it('shows a loss as negative profit', () => {
    const soce = buildChangesInEquity([row('4000', 'REVENUE', '0', '50', '0'), row('6000', 'EXPENSE', '0', '0', '80')]);
    expect(table(soce)).toEqual([[UNCLOSED_EARNINGS, '0', '-30', '0', '0', '0', '0', '-30']]);
  });

  it('leaves out components with no balance and no movement, and other account types', () => {
    const soce = buildChangesInEquity([
      row('1000', 'ASSET', '500', '0', '0'),
      row('3000', 'EQUITY', '0', '0', '0'),
      row('4000', 'REVENUE', '0', '0', '0'),
    ]);
    expect(soce.components).toEqual([]);
    expect(Money.isZero(soce.total.closing)).toBe(true);
  });

  it('keeps a component whose movements cancel out', () => {
    const soce = buildChangesInEquity([row('3000', 'EQUITY', '0', '25', '25')]);
    expect(table(soce)).toEqual([['3000', '0', '0', '0', '25', '-25', '0', '0']]);
  });
});

describe.skipIf(!integrationEnabled)('GET /entities/:entityId/reports/changes-in-equity', () => {
  let app: FastifyInstance;
  let data: TestData;
  let T: TestTenant;
  let token: string;
  let outsiderToken: string;
  let november: string;
  const accounts: Record<string, string> = {};

  // Books (posted unless noted), fiscal year 2026:
  //    1 Nov  DR cash 1000     / CR share capital 1000
  //    2 Nov  DR cash 50       / CR retained earnings 50
  //   10 Nov  DR cash 400      / CR sales 400
  //   20 Nov  DR rent 100      / CR cash 100
  //    2 Dec  DR cash 500      / CR share capital 500          (shares issued)
  //    5 Dec  DR cash 200      / CR sales 200
  //    8 Dec  DR rent 80       / CR cash 80
  //   10 Dec  DR retained 30   / CR dividends payable 30       (dividend)
  //   12 Dec  DR retained 10   / CR legal reserve 10           (transfer: equity only)
  //   15 Dec  DR treasury 60   / CR cash 60                    (own shares bought back)
  //   18 Dec  DR cash 25 / CR share capital 25 (REVERSED), 19 Dec its reversal
  //   20 Dec  DR cash 999      / CR share capital 999          (draft: not in the ledger)
  //   21 Dec  DR property 300  / CR revaluation surplus 300    (OCI, not reclassified)
  //   22 Dec  DR translation 40 / CR cash 40                   (OCI, may be reclassified)
  //   23 Dec  DR revaluation surplus 50 / CR retained 50       (realised: transfer, not OCI)
  beforeAll(async () => {
    app = await startApp();
    data = new TestData();
    T = await data.tenant('soce');
    const other = await data.tenant('soce-other');
    token = (await login(app, (await data.user('ce-user', { tenant: T, role: 'tenant_admin' })).email)).accessToken;
    outsiderToken = (await login(app, (await data.user('ce-outsider', { tenant: other, role: 'tenant_admin' })).email)).accessToken;

    november = (await data.owner.query(
      `INSERT INTO period (fiscal_calendar_id, period_number, start_date, end_date, state)
       SELECT fiscal_calendar_id, 11, '2026-11-01', '2026-11-30', 'OPEN' FROM period WHERE id = $1
       RETURNING id`,
      [T.periodId]
    )).rows[0].id;

    const coa = (await data.owner.query(
      `INSERT INTO chart_of_accounts (legal_entity_id, name) VALUES ($1, 'Equity test') RETURNING id`,
      [T.entityId]
    )).rows[0].id;
    for (const [code, type, normal, oci] of [
      ['1000', 'ASSET', 'DEBIT', null], ['1500', 'ASSET', 'DEBIT', null], ['2100', 'LIABILITY', 'CREDIT', null],
      ['3000', 'EQUITY', 'CREDIT', null], ['3100', 'EQUITY', 'CREDIT', null], ['3200', 'EQUITY', 'CREDIT', null],
      ['3400', 'EQUITY', 'CREDIT', 'NOT_RECLASSIFIED'], ['3500', 'EQUITY', 'CREDIT', 'MAY_BE_RECLASSIFIED'],
      ['3900', 'EQUITY', 'DEBIT', null], ['4000', 'REVENUE', 'CREDIT', null], ['6000', 'EXPENSE', 'DEBIT', null],
    ]) {
      accounts[code!] = (await data.owner.query(
        `INSERT INTO account (chart_of_accounts_id, code, name_en, name_ar, account_type, normal_balance, active_from, oci_classification)
         VALUES ($1, $2, $2, $2, $3, $4, '2026-01-01', $5) RETURNING id`,
        [coa, code, type, normal, oci]
      )).rows[0].id;
    }

    await journal('2026-11-01', november, '1000', '3000', 1000);
    await journal('2026-11-02', november, '1000', '3200', 50);
    await journal('2026-11-10', november, '1000', '4000', 400);
    await journal('2026-11-20', november, '6000', '1000', 100);
    await journal('2026-12-02', T.periodId, '1000', '3000', 500);
    await journal('2026-12-05', T.periodId, '1000', '4000', 200);
    await journal('2026-12-08', T.periodId, '6000', '1000', 80);
    await journal('2026-12-10', T.periodId, '3200', '2100', 30);
    await journal('2026-12-12', T.periodId, '3200', '3100', 10);
    await journal('2026-12-15', T.periodId, '3900', '1000', 60);
    await journal('2026-12-18', T.periodId, '1000', '3000', 25, 'REVERSED');
    await journal('2026-12-19', T.periodId, '3000', '1000', 25);
    await journal('2026-12-20', T.periodId, '1000', '3000', 999, 'DRAFT');
    await journal('2026-12-21', T.periodId, '1500', '3400', 300);
    await journal('2026-12-22', T.periodId, '3500', '1000', 40);
    await journal('2026-12-23', T.periodId, '3400', '3200', 50);
  });

  afterAll(async () => {
    await data?.cleanup();
    await app?.close();
  });

  async function journal(date: string, periodId: string, dr: string, cr: string, amount: number, status = 'POSTED') {
    const number = `CE-${randomUUID().slice(0, 8)}`;
    const posted = status === 'POSTED' || status === 'REVERSED';
    const id = (await data.owner.query(
      `INSERT INTO journal_header (tenant_id, legal_entity_id, journal_number, source, accounting_date, document_date,
         period_id, transaction_currency, exchange_rate, functional_currency, idempotency_key, created_by, status, posted_at)
       VALUES ($1, $2, $3, 'MANUAL', $4, $4, $5, 'USD', 1, 'USD', $3, $6, $7, ${posted ? 'NOW()' : 'NULL'})
       RETURNING id`,
      [T.tenantId, T.entityId, number, date, periodId, randomUUID(), status]
    )).rows[0].id;
    await data.owner.query(
      `INSERT INTO journal_line (journal_id, line_number, account_id, debit_func, credit_func, currency, exchange_rate)
       VALUES ($1, 1, $2, $4, 0, 'USD', 1), ($1, 2, $3, 0, $4, 'USD', 1)`,
      [id, accounts[dr], accounts[cr], amount]
    );
  }

  const soce = (query: string, tok = token) =>
    call(app, 'GET', `/entities/${T.entityId}/reports/changes-in-equity?${query}`, { token: tok });
  /** name -> [opening, profit, OCI, contributions, distributions, transfers, closing] */
  const table = (b: { components: Array<{ name: string } & Record<(typeof COLUMNS)[number], number>> }) => Object.fromEntries(b.components.map((c) => [c.name, COLUMNS.map((k) => c[k])]));
  const totals = (b: { total: Record<(typeof COLUMNS)[number], number> }) => COLUMNS.map((k) => b.total[k]);

  it("reconciles a period's equity, component by component", async () => {
    const res = await soce(`periodId=${T.periodId}`);
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ fromDate: '2026-12-01', toDate: '2026-12-31', currency: 'USD' });
    expect(res.body.components.map((c: { accountCode: string | null }) => c.accountCode)).toEqual(['3000', '3100', '3200', '3400', '3500', '3900', null]);
    expect(res.body.components[0]).toMatchObject({ accountId: accounts['3000'], name: '3000' });
    expect(table(res.body)).toEqual({
      // Shares issued 500; the reversed issue of 25 shows in and out; the draft is not there.
      3000: [1000, 0, 0, 525, -25, 0, 1500],
      // The transfers (retained earnings to legal reserve, realised surplus to retained) net to zero.
      3100: [0, 0, 0, 0, 0, 10, 10],
      3200: [50, 0, 0, 0, -30, 40, 60],
      3400: [0, 0, 300, 0, 0, -50, 250],
      3500: [0, 0, -40, 0, 0, 0, -40],
      3900: [0, 0, 0, 0, -60, 0, -60],
      // November's profit 300 opens; December's 120 (200 - 80) is the profit.
      [UNCLOSED_EARNINGS]: [300, 120, 0, 0, 0, 0, 420],
    });
    expect(totals(res.body)).toEqual([1350, 120, 260, 525, -115, 0, 2140]);
    expect(res.body.total.comprehensiveIncome).toBe(380);
    expect(res.body.components.find((c: { accountCode: string | null }) => c.accountCode === '3400').comprehensiveIncome).toBe(300);
  });

  it('reports another period on its own, leaving out idle components', async () => {
    const res = await soce(`periodId=${november}`);
    expect(table(res.body)).toEqual({
      3000: [0, 0, 0, 1000, 0, 0, 1000],
      3200: [0, 0, 0, 50, 0, 0, 50],
      [UNCLOSED_EARNINGS]: [0, 300, 0, 0, 0, 0, 300],
    });
    expect(totals(res.body)).toEqual([0, 300, 0, 1050, 0, 0, 1350]);
  });

  it('reports year to date and custom ranges', async () => {
    const ytd = await soce(`periodId=${T.periodId}&yearToDate=true`);
    expect(ytd.body.fromDate).toBe('2026-01-01');
    expect(totals(ytd.body)).toEqual([0, 420, 260, 1575, -115, 0, 2140]);

    const range = await soce('fromDate=2026-11-15&toDate=2026-12-10');
    expect(table(range.body)).toEqual({
      3000: [1000, 0, 0, 500, 0, 0, 1500],
      3200: [50, 0, 0, 0, -30, 0, 20],
      [UNCLOSED_EARNINGS]: [400, 20, 0, 0, 0, 0, 420],
    });
  });

  it('ties to the balance sheet and the P&L', async () => {
    for (const [query, from, to] of [
      [`periodId=${T.periodId}`, '2026-11-30', '2026-12-31'],
      [`periodId=${november}`, '2026-10-31', '2026-11-30'],
    ] as const) {
      const b = (await soce(query)).body;
      const equity = async (date: string) =>
        (await call(app, 'GET', `/entities/${T.entityId}/reports/balance-sheet?accountingDate=${date}`, { token })).body.equity;
      const pl = (await call(app, 'GET', `/entities/${T.entityId}/reports/profit-and-loss?${query}`, { token })).body;
      expect(b.total.opening).toBe((await equity(from)).total);
      expect(b.total.closing).toBe((await equity(to)).total);
      expect(b.components.at(-1).closing).toBe((await equity(to)).currentEarnings);
      expect(b.total.profit).toBe(pl.netProfit);
      expect(b.total.otherComprehensiveIncome).toBe(pl.otherComprehensiveIncome.total);
      expect(b.total.comprehensiveIncome).toBe(pl.totalComprehensiveIncome);
    }
  });

  it.each([
    ['another currency', () => `periodId=${T.periodId}&currency=EUR`, "The statement of changes in equity is only available in the entity's functional currency (USD)"],
    ['a custom range with a period', () => `fromDate=2026-11-01&toDate=2026-11-30&periodId=${T.periodId}`, 'Pass either fromDate and toDate, or periodId, accountingDate and yearToDate'],
    ["another entity's period", () => `periodId=${randomUUID()}`, 'Period not found for this entity'],
  ])('refuses %s', async (_label, query, error) => {
    const res = await soce(query());
    expect(res.status).toBe(400);
    expect(res.body.error).toBe(error);
  });

  it("can't be read by another tenant", async () => {
    expect((await soce(`periodId=${T.periodId}`, outsiderToken)).status).toBe(404);
  });
});
