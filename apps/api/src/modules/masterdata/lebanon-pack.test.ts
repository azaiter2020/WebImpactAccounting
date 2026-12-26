import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { TestData, call, integrationEnabled, login, startApp, type TestTenant } from '../../test/fixtures.js';
import { elementProblem } from '../assets-tax-payroll-projects/payroll-calc.js';
import { LEBANON_ANNUAL_LEAVE, LEBANON_END_OF_SERVICE, LEBANON_MATERNITY, LEBANON_MINIMUM_WAGE, LEBANON_NOTICE, LEBANON_PAYROLL_ITEMS, LEBANON_SICK_LEAVE, LEBANON_TAX_CODES, fromLbp, payrollItemsIn, sourceNote } from './lebanon-pack.js';

describe('the Lebanon pack', () => {
  it('holds items the payroll accepts, each with a source that says it is not reviewed', () => {
    for (const item of LEBANON_PAYROLL_ITEMS) expect(elementProblem({ ...item, preTax: false }), item.code).toBeNull();
    for (const row of [...LEBANON_PAYROLL_ITEMS, ...LEBANON_TAX_CODES]) {
      expect(sourceNote(row.reference)).toContain('not reviewed by a CPA');
      expect(sourceNote(row.reference).length).toBeLessThanOrEqual(500);
    }
  });

  it('keeps payroll item names short, as payslips print them, with set-up notes apart', () => {
    for (const item of LEBANON_PAYROLL_ITEMS) {
      expect(item.name.length, item.code).toBeLessThanOrEqual(50);
      expect(item.name, item.code).not.toMatch(/[()]/);
    }
    expect(LEBANON_PAYROLL_ITEMS.find((i) => i.code === 'LB-SALARY-TAX')).toMatchObject({ name: 'Salary tax', note: expect.stringContaining('37.5M') });
  });

  it('keeps the notice scale rising with service, ending open', () => {
    const scale = LEBANON_NOTICE.scale;
    expect(scale.at(-1)!.serviceYearsBelow).toBeNull();
    for (let i = 1; i < scale.length; i++) expect(scale[i]!.months).toBeGreaterThan(scale[i - 1]!.months);
    for (let i = 1; i < scale.length - 1; i++) expect(scale[i]!.serviceYearsBelow!).toBeGreaterThan(scale[i - 1]!.serviceYearsBelow!);
  });

  it('keeps the sick leave scale rising with service, the disputed step marked', () => {
    const scale = LEBANON_SICK_LEAVE.scale;
    for (let i = 1; i < scale.length; i++) {
      expect(scale[i]!.serviceMonthsFrom).toBeGreaterThan(scale[i - 1]!.serviceMonthsFrom);
      expect(Number(scale[i]!.fullPayMonths)).toBeGreaterThan(Number(scale[i - 1]!.fullPayMonths));
    }
    expect(scale.filter((s) => s.disputed).map((s) => s.serviceMonthsFrom)).toEqual([48]);
  });

  it('converts LBP amounts with the rate the company typed, and leaves them for an LBP company', () => {
    expect(fromLbp('120000000', null)).toBe('120000000');
    expect(fromLbp('120000000', '89500')).toBe('1340.7800');
    const tax = payrollItemsIn('89500').find((i) => i.code === 'LB-SALARY-TAX')!;
    expect(tax).toMatchObject({ amount: '418.9900', roundUpTo: '0.1100' });
    expect(tax.brackets[0]).toEqual({ upTo: '335.2000', rate: '2' });
    expect(tax.brackets.at(-1)).toEqual({ upTo: null, rate: '25' });
    // Overtime's amount is hours a month, not LBP.
    expect(payrollItemsIn('89500').find((i) => i.code === 'LB-OVERTIME')).toMatchObject({ calculation: 'HOURLY', amount: '208', rate: '50' });
  });
});

describe.skipIf(!integrationEnabled)('loading the Lebanon pack into a company', () => {
  let app: FastifyInstance;
  let data: TestData;
  let T: TestTenant;
  let chief: string;
  let officer: string;
  let auditor: string;

  const path = (rest: string) => `/entities/${T.entityId}/${rest}`;

  beforeAll(async () => {
    app = await startApp();
    data = new TestData();
    T = await data.tenant('lebanon-pack');
    chief = (await login(app, (await data.user('lp-chief', { tenant: T, role: 'chief_accountant' })).email)).accessToken;
    officer = (await login(app, (await data.user('lp-officer', { tenant: T, role: 'payroll_officer' })).email)).accessToken;
    auditor = (await login(app, (await data.user('lp-auditor', { tenant: T, role: 'auditor' })).email)).accessToken;
  });

  afterAll(async () => {
    await data?.cleanup();
    await app?.close();
  });

  it('loads the tax codes once, marked with their source, for those who add tax codes', async () => {
    const load = (token: string) => call(app, 'POST', path('rule-packs/lebanon/tax-codes'), { token, body: { effectiveFrom: '2026-01-01' } });
    expect((await load(auditor)).status).toBe(403);
    // A code the company already has is left alone.
    expect((await call(app, 'POST', path('tax-codes'), {
      token: chief, body: { code: 'LB-VAT-11', nameEn: 'Own VAT', rate: 11, type: 'VAT', effectiveFrom: '2025-01-01' },
    })).status).toBe(201);
    const first = await load(chief);
    expect(first.status).toBe(201);
    expect(first.body.skipped).toEqual(['LB-VAT-11']);
    expect(first.body.created).toHaveLength(LEBANON_TAX_CODES.length - 1);
    expect(await load(chief)).toMatchObject({ status: 200, body: { created: [] } });

    const codes = (await call(app, 'GET', path('tax-codes?limit=100'), { token: chief })).body.taxCodes as Array<{ id: string; code: string; rate: number; source: string | null }>;
    expect(codes.find((c) => c.code === 'LB-VAT-11')!.source).toBeNull();
    const wht = codes.find((c) => c.code === 'LB-WHT-SRV')!;
    expect(wht).toMatchObject({ rate: 8.5, source: expect.stringContaining('not reviewed by a CPA') });
    // The company accepts it once checked.
    const accepted = await call(app, 'PATCH', path(`tax-codes/${wht.id}`), { token: chief, body: { source: null } });
    expect(accepted.body.source).toBeNull();
    expect((await call(app, 'PATCH', path(`tax-codes/${wht.id}`), { token: chief, body: { source: 'x' } })).status).toBe(400);

    const pack = await call(app, 'GET', path('rule-packs/lebanon'), { token: auditor });
    expect(pack.body).toMatchObject({ reviewed: false, companyCurrency: 'USD', packCurrency: 'LBP' });
    expect(pack.body.taxCodes.every((t: { present: boolean }) => t.present)).toBe(true);
    expect(pack.body.payrollItems.some((t: { present: boolean }) => t.present)).toBe(false);
  });

  it('loads the payroll items in the company currency at the LBP rate it types, never one it picks', async () => {
    const load = (body: Record<string, unknown>, token = officer) => call(app, 'POST', path('rule-packs/lebanon/payroll-items'), { token, body });
    expect((await load({ lbpPerUnit: '89500' }, auditor)).status).toBe(403);
    expect((await load({})).body).toMatchObject({ code: 'rule_pack_rate_required', details: { currency: 'USD' } });
    expect((await load({ lbpPerUnit: '0' })).status).toBe(400);
    const first = await load({ lbpPerUnit: '89500' });
    expect(first.status).toBe(201);
    expect(first.body.created).toHaveLength(LEBANON_PAYROLL_ITEMS.length);
    expect(await load({ lbpPerUnit: '89500' })).toMatchObject({ status: 200, body: { created: [], skipped: LEBANON_PAYROLL_ITEMS.map((i) => i.code) } });

    const items = (await call(app, 'GET', path('payroll-elements'), { token: auditor })).body.elements as Array<Record<string, unknown>>;
    expect(items.find((i) => i.code === 'LB-SALARY-TAX')).toMatchObject({ amount: '418.9900', roundUpTo: '0.1100', source: expect.stringContaining('Law 324/2024') });
    expect(items.find((i) => i.code === 'LB-NSSF-EE')).toMatchObject({ rate: '3.0000', ceiling: '1340.7800' });
    const transport = items.find((i) => i.code === 'LB-TRANSPORT')!;
    expect(transport).toMatchObject({ taxable: false, inGrossBase: false, appliesToAll: false });
    const accepted = await call(app, 'PATCH', path(`payroll-elements/${transport.id}`), { token: officer, body: { source: null } });
    expect(accepted.body.source).toBeNull();
  });

  it('gives the labour-law annual leave to employees who served 12 months and have none, leaving the others', async () => {
    const hire = async (n: string, start: string) => (await call(app, 'POST', path('payroll-employees'), {
      token: officer, body: { employeeNumber: n, firstName: 'Rana', lastName: n, contractStartDate: start, grossSalary: '50000000' },
    })).body.id as string;
    await hire('L-1', '2025-12-31');
    await hire('L-2', '2026-01-02');
    const own = await hire('L-3', '2020-01-01');
    expect((await call(app, 'PUT', path(`payroll-employees/${own}/leave-entitlement`), { token: officer, body: { annualLeaveDays: '21' } })).status).toBe(200);
    const load = (token = officer) => call(app, 'POST', path('rule-packs/lebanon/annual-leave'), { token, body: { asOf: '2026-12-31' } });
    expect((await load(auditor)).status).toBe(403);
    // L-1 started a year before the date; L-2 two days short of it; L-3 keeps its own 21 days.
    expect((await load()).body).toEqual({ set: ['L-1'], kept: ['L-3'], tooNew: ['L-2'] });
    expect((await load()).body).toEqual({ set: [], kept: ['L-1', 'L-3'], tooNew: ['L-2'] });
    const balances = (await call(app, 'GET', path('employee-leave/balances?year=2026'), { token: officer })).body.balances as Array<{ employee: { number: string }; entitlement: string | null }>;
    expect(Object.fromEntries(balances.map((b) => [b.employee.number, b.entitlement === null ? null : Number(b.entitlement)])))
      .toEqual({ 'L-1': Number(LEBANON_ANNUAL_LEAVE.days), 'L-2': null, 'L-3': 21 });
    expect((await call(app, 'GET', path('rule-packs/lebanon'), { token: officer })).body.annualLeave).toMatchObject({ days: '15', minimumServiceMonths: 12 });
    expect((await call(app, 'GET', path('rule-packs/lebanon'), { token: officer })).body.notice).toEqual(LEBANON_NOTICE);
    expect((await call(app, 'GET', path('rule-packs/lebanon'), { token: officer })).body.sickLeave).toEqual(LEBANON_SICK_LEAVE);
    expect((await call(app, 'GET', path('rule-packs/lebanon'), { token: officer })).body.endOfService).toEqual(LEBANON_END_OF_SERVICE);
    expect((await call(app, 'GET', path('rule-packs/lebanon'), { token: officer })).body.maternity).toEqual(LEBANON_MATERNITY);
  });

  it('sets the minimum wage once, converted at the LBP rate the company types, for those who set payroll accounts', async () => {
    const load = (body: Record<string, unknown>, token = chief) => call(app, 'POST', path('rule-packs/lebanon/minimum-wage'), { token, body });
    expect((await load({ lbpPerUnit: '89500' }, officer)).status).toBe(403);
    expect((await load({})).body).toMatchObject({ code: 'rule_pack_rate_required', details: { currency: 'USD' } });
    expect((await call(app, 'GET', path('rule-packs/lebanon'), { token: officer })).body.minimumWage)
      .toEqual({ ...LEBANON_MINIMUM_WAGE, present: false });
    const first = await load({ lbpPerUnit: '89500' });
    // 28,000,000 LBP at 89,500 a dollar.
    expect(first).toMatchObject({ status: 201, body: { set: true, minimumMonthlyWage: '312.8500', source: expect.stringContaining('not reviewed by a CPA') } });
    // Already set: kept, even at another rate.
    expect(await load({ lbpPerUnit: '1' })).toMatchObject({ status: 200, body: { set: false, minimumMonthlyWage: '312.8500' } });
    expect((await call(app, 'GET', path('rule-packs/lebanon'), { token: officer })).body.minimumWage.present).toBe(true);
    // Saving it (accepting it, or typing another) takes the source off.
    expect((await call(app, 'PUT', path('payroll-settings'), { token: chief, body: { minimumMonthlyWage: '312.85' } })).body)
      .toEqual({ minimumMonthlyWage: '312.8500', source: null });
  });
});
