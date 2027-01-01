import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { TestData, call, integrationEnabled, login, startApp, type TestTenant } from '../test/fixtures.js';
import { FIELD_GROUPS, fieldRefusal, hideAudited, hideFields } from './field-access.js';
import { grantable } from '../modules/identity/roles.js';

const reader = (permissions: string[], url = '') => ({ user: { permissions }, routeOptions: { url } }) as unknown as FastifyRequest;

describe('hideFields', () => {
  const url = '/api/v1/entities/:entityId/customers';
  it('empties the fields at any depth, and only for someone without the permission', () => {
    const answer = { customers: [{ name: 'A', credit_limit: '5', at: new Date(0) }] };
    expect(hideFields(reader([], url), answer)).toEqual({ customers: [{ name: 'A', credit_limit: null, at: new Date(0) }] });
    expect(hideFields(reader(['ar.customer.credit_read'], url), answer)).toBe(answer);
  });
  it('leaves other routes alone', () => {
    const answer = { amount: '5' };
    expect(hideFields(reader([], '/api/v1/entities/:entityId/expense-claims'), answer)).toBe(answer);
    expect(hideFields(reader([], '/api/v1/entities/:entityId/payroll-employees/:employeeId/clearance'), answer)).toEqual(answer);
    expect(hideFields(reader([], '/api/v1/entities/:entityId/payroll-employees/:employeeId'), answer)).toEqual({ amount: null });
  });
});

it('hides the same fields in the audit trail', () => {
  expect(hideAudited(reader([]), 'payroll_line', { net_pay: '9', employee_id: 'e' })).toEqual({ net_pay: null, employee_id: 'e' });
  expect(hideAudited(reader([]), 'supplier', { iban: 'X', name: 'S' })).toEqual({ iban: null, name: 'S' });
  expect(hideAudited(reader(['ap.supplier.bank_read']), 'supplier', { iban: 'X' })).toEqual({ iban: 'X' });
  expect(hideAudited(reader([]), 'journal_line', { amount: '9' })).toEqual({ amount: '9' });
  expect(hideAudited(reader([]), 'supplier', null)).toBeNull();
});

it('refuses a change without the permission, naming the field', () => {
  expect(fieldRefusal(reader([]), 'pay')).toMatchObject({ code: 'field_not_allowed', details: { field: 'pay' } });
  expect(fieldRefusal(reader(['payroll.employee.pay_update']), 'pay')).toBeNull();
});

/**
 * Values found nowhere else are put in the sensitive fields, then every reading route there is answers two
 * people: one with every permission a company can hand out, and one with all of them but those on sensitive
 * fields. The second must never see one of the values, on a route of today or one added later.
 */
describe.skipIf(!integrationEnabled)('sensitive fields on every route', () => {
  let app: FastifyInstance;
  let data: TestData;
  let T: TestTenant;
  let admin: string;
  let full: string;
  let limited: string;
  const ids: Record<string, string> = {};
  const SENTINELS: Record<string, string> = {
    credit: '7654321.12', bank: 'SENT-ACCT-77123', pay: '8765432.19', element: '345678.91', social: 'SENT-SSN-551', account: 'SENT-REF-992', cost: '1234.5678', value: '12345.678',
  };
  /** Stock and production post to the ledger: the same totals are there for whoever reads the books. */
  const LEDGER = /\/(journals|accounts|reports|general-ledger|trial-balance|cash-flow|financial|kpis|overview|analytics|audit-pack|audit\/export)|\?journals|ledger|balance-sheet|income-statement|statement/;

  const post = async (path: string, body: object, method = 'POST') => {
    const res = await call(app, method, `/entities/${T.entityId}/${path}`, { token: admin, body });
    if (res.status >= 300) throw new Error(`${method} ${path}: ${res.status} ${JSON.stringify(res.body)}`);
    return res.body;
  };
  const personWith = async (name: string, permissions: string[]) => {
    const role = await call(app, 'POST', '/roles', { token: admin, body: { name, permissions } });
    expect(role.status).toBe(201);
    const user = await data.user(`fields-${name}`, { tenant: T });
    await data.owner.query("INSERT INTO role_assignment (user_id, role_id, tenant_id, scope_type, granted_by) VALUES ($1, $2, $3, 'TENANT', $1)", [user.id, role.body.id, T.tenantId]);
    return (await login(app, user.email)).accessToken as string;
  };

  beforeAll(async () => {
    app = await startApp();
    data = new TestData();
    T = await data.tenant('fields');
    admin = (await login(app, (await data.user('fields-admin', { tenant: T, role: 'tenant_admin' })).email)).accessToken;
    const all = ((await call(app, 'GET', '/permissions', { token: admin })).body.permissions as Array<{ module: string; action: string }>)
      .map((p) => `${p.module}.${p.action}`).filter(grantable);
    const changes = ['ar.customer.credit_update', 'ap.supplier.bank_update', 'payroll.employee.pay_update', 'payroll.employee.personal_update'];
    full = await personWith('full', all);
    limited = await personWith('limited', all.filter((p) => !changes.includes(p) && !FIELD_GROUPS.some((g) => g.permission === p)));

    const coa = (await data.owner.query(`INSERT INTO chart_of_accounts (legal_entity_id, name) VALUES ($1, 'Fields') RETURNING id`, [T.entityId])).rows[0].id;
    const acc: Record<string, string> = {};
    for (const [key, code, type, normal] of [
      ['stock', '1300', 'ASSET', 'DEBIT'], ['grni', '2150', 'LIABILITY', 'CREDIT'], ['cogs', '5000', 'EXPENSE', 'DEBIT'], ['adjustment', '5900', 'EXPENSE', 'DEBIT'],
    ] as const) {
      acc[key] = (await data.owner.query(
        `INSERT INTO account (chart_of_accounts_id, code, name_en, name_ar, account_type, normal_balance, active_from)
         VALUES ($1, $2, $2, $2, $3, $4, '2026-01-01') RETURNING id`, [coa, code, type, normal])).rows[0].id;
    }
    await post('inventory-accounts', { grniAccountId: acc['grni'], adjustmentAccountId: acc['adjustment'] }, 'PUT');
    ids['warehouses'] = (await post('warehouses', { code: 'MAIN', name: 'Main' })).id;
    ids['items'] = (await post('items', { code: 'BOLT', name: 'Bolt', baseUomCode: 'EA', inventoryAccountId: acc['stock'], cogsAccountId: acc['cogs'], standardCost: SENTINELS['cost'] })).id;
    ids['inventory-movements'] = (await post('inventory-movements', {
      movementType: 'RECEIPT', movementDate: '2026-12-01', quantity: 10, unitCost: SENTINELS['cost'], movementNumber: 'R1', idempotencyKey: randomUUID(), warehouseId: ids['warehouses'], itemId: ids['items'],
    })).id;
    const count = await post('stock-counts', { idempotencyKey: randomUUID(), warehouseId: ids['warehouses'], countDate: '2026-12-20' });
    ids['stock-counts'] = count.id;
    await post(`stock-counts/${count.id}/lines`, { lines: [{ itemId: ids['items'], countedQuantity: 12, unitCost: SENTINELS['cost'] }] }, 'PUT');
    ids['customers'] = (await post('customers', { code: 'C1', name: 'Customer', creditLimit: Number(SENTINELS['credit']) })).id;
    ids['suppliers'] = (await post('suppliers', { code: 'S1', name: 'Supplier', bankName: 'Bank', bankAccountNumber: SENTINELS['bank'] })).id;
    ids['payroll-employees'] = (await post('payroll-employees', {
      employeeNumber: 'E1', firstName: 'A', lastName: 'B', contractStartDate: '2026-01-01', grossSalary: SENTINELS['pay'], socialSecurityNumber: SENTINELS['social'], bankAccountRef: SENTINELS['account'],
    })).id;
    const element = await post('payroll-elements', { code: 'CAR', name: 'Car', kind: 'EARNING', calculation: 'FIXED', amount: '1' });
    ids['payroll-elements'] = element.id;
    await post(`payroll-employees/${ids['payroll-employees']}/elements/${element.id}`, { amount: SENTINELS['element'] }, 'PUT');
  });
  afterAll(async () => {
    await data?.cleanup();
    await app?.close();
  });

  it('never gives one to someone without the permission', async () => {
    const spec = (app as unknown as { swagger(): { paths: Record<string, Record<string, unknown>> } }).swagger();
    const query = `fromDate=2026-01-01&toDate=2026-12-31&from=2026-01-01&to=2026-12-31&asOfDate=2026-12-31&asOf=2026-12-31&date=2026-12-31&year=2026&limit=50&days=30&itemId=${ids['items']}&warehouseId=${ids['warehouses']}&customerId=${ids['customers']}&supplierId=${ids['suppliers']}&employeeId=${ids['payroll-employees']}&format=json`;
    const exact = `${query.replace(/(fromDate|toDate)=([\d-]+)/g, '$1=$2T00:00:00Z').replace('toDate=2026-12-31', 'toDate=2100-01-01')}`;
    const urls = Object.entries(spec.paths).filter(([, item]) => 'get' in item).map(([path]) => {
      const url = path.replace(/\/([a-z-]+)\/\{(\w+)\}/g, (_, segment: string) => `/${segment}/${segment === 'entities' ? T.entityId : ids[segment] ?? '00000000-0000-4000-8000-000000000001'}`)
        .replace(/\{\w+\}/g, '00000000-0000-4000-8000-000000000001');
      return `${url}?${path.includes('/audit/') ? exact : query}`;
    }).filter((url) => url.startsWith('/api/v1/') && !/\/(stream|events)\b/.test(url));
    const events = (await data.owner.query('SELECT id, subject_type FROM audit_event WHERE tenant_id = $1', [T.tenantId])).rows
      .map((r) => `/api/v1/audit/${r.id}${r.subject_type.startsWith('journal') ? '?journals' : ''}`);

    const seen = { full: new Map<string, string[]>(), limited: new Map<string, string[]>() };
    let answered = 0;
    const check = async (url: string) => {
      for (const [who, token] of [['full', full], ['limited', limited]] as const) {
        const res = await app.inject({ method: 'GET', url, headers: { authorization: `Bearer ${token}` } });
        expect([url, res.statusCode < 500]).toEqual([url, true]);
        if (who === 'limited' && res.statusCode === 200) answered += 1;
        for (const [what, sentinel] of Object.entries(SENTINELS)) {
          if (!res.body.includes(sentinel) || (what === 'value' && LEDGER.test(url))) continue;
          seen[who].set(what, [...(seen[who].get(what) ?? []), url.split('?')[0]!]);
        }
      }
    };
    const waiting = [...urls, ...events];
    await Promise.all(Array.from({ length: 6 }, async () => { for (let url = waiting.shift(); url; url = waiting.shift()) await check(url); }));
    // The test looks where the values are: each one is seen by the person who may.
    expect([...seen.full.keys()].sort()).toEqual(Object.keys(SENTINELS).sort());
    expect(answered).toBeGreaterThan(100);
    expect(Object.fromEntries(seen.limited)).toEqual({});
  }, 240_000);

  it('opens the records themselves, with the fields empty', async () => {
    const get = async (path: string) => (await call(app, 'GET', `/entities/${T.entityId}/${path}`, { token: limited })).body;
    expect((await get('customers')).customers[0]).toMatchObject({ code: 'C1', credit_limit: null });
    expect((await get('suppliers')).suppliers[0]).toMatchObject({ code: 'S1', bank_account_number: null });
    expect((await get(`payroll-employees/${ids['payroll-employees']}`))).toMatchObject({ employee_number: 'E1', gross_salary: null, social_security_number: null, assignments: [{ code: 'CAR', amount: null }] });
    expect((await get('inventory-stock')).stock[0]).toMatchObject({ quantity: '10.000000', value: null });
    for (const path of ['payroll-runs', 'stock-valuation?fromDate=2026-12-01&toDate=2026-12-31', `customers/${ids['customers']}/credit`]) {
      expect([path, (await call(app, 'GET', `/entities/${T.entityId}/${path}`, { token: limited })).status]).toEqual([path, 403]);
    }
  });

  it('refuses changing them, and still saves the rest', async () => {
    const send = async (method: string, path: string, body: object) => {
      const res = await call(app, method, `/entities/${T.entityId}/${path}`, { token: limited, body });
      return [res.status, res.body?.code ?? null];
    };
    const employee = `payroll-employees/${ids['payroll-employees']}`;
    const no = [403, 'field_not_allowed'];
    expect(await send('PATCH', `customers/${ids['customers']}`, { creditLimit: 5 })).toEqual(no);
    expect(await send('POST', 'customers', { code: 'C2', name: 'Two', creditLimit: 5 })).toEqual(no);
    expect(await send('PATCH', `suppliers/${ids['suppliers']}`, { bankName: 'Other' })).toEqual(no);
    expect(await send('POST', 'suppliers', { code: 'S2', name: 'Two', bankName: 'Other' })).toEqual(no);
    expect(await send('PATCH', employee, { grossSalary: '5' })).toEqual(no);
    expect(await send('PATCH', employee, { bankAccountRef: 'x' })).toEqual(no);
    expect((await send('PUT', `${employee}/elements/${ids['payroll-elements']}`, { amount: '5' }))[0]).toBe(403);
    const file = await call(app, 'POST', `/entities/${T.entityId}/suppliers/import`, {
      token: limited, body: { fileName: 's.csv', csv: 'code,name,bank_name\nS3,Three,Bank\n', dryRun: true, idempotencyKey: randomUUID() },
    });
    expect(file.body.problems).toMatchObject([{ line: 2, code: 'field_not_allowed', details: { field: 'bank' } }]);

    expect((await send('PATCH', `customers/${ids['customers']}`, { phone: '01 234' }))[0]).toBe(200);
    expect((await send('PATCH', `suppliers/${ids['suppliers']}`, { phone: '01 234' }))[0]).toBe(200);
    expect((await send('PATCH', employee, { jobTitle: 'Driver' }))[0]).toBe(200);
    // A count saved without seeing costs keeps the cost already on the sheet.
    expect((await send('PUT', `stock-counts/${ids['stock-counts']}/lines`, { lines: [{ itemId: ids['items'], countedQuantity: 11 }] }))[0]).toBe(200);
    const kept = await data.owner.query(
      `SELECT (SELECT credit_limit FROM customer WHERE id = $1)::text AS credit, (SELECT bank_account_number FROM supplier WHERE id = $2) AS bank,
              (SELECT gross_salary FROM payroll_employee WHERE id = $3)::text AS pay, (SELECT unit_cost FROM stock_count_line WHERE count_id = $4)::text AS cost`,
      [ids['customers'], ids['suppliers'], ids['payroll-employees'], ids['stock-counts']]
    );
    expect(kept.rows[0]).toEqual({ credit: '7654321.1200', bank: SENTINELS['bank'], pay: '8765432.1900', cost: '1234.5678' });
  });
});
