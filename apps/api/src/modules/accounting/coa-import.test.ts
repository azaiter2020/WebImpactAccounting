import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { TestData, call, integrationEnabled, login, startApp, type TestTenant } from '../../test/fixtures.js';
import { chartFromCsv } from './coa-transfer.js';

describe.skipIf(!integrationEnabled)('chart of accounts: templates, import and export', () => {
  let app: FastifyInstance;
  let data: TestData;
  let T: TestTenant;
  let other: TestTenant;
  let token: string;
  let accountantToken: string;
  let outsiderToken: string;

  beforeAll(async () => {
    app = await startApp();
    data = new TestData();
    T = await data.tenant('coa-import');
    other = await data.tenant('coa-import-other');
    token = (await login(app, (await data.user('ci-admin', { tenant: T, role: 'tenant_admin' })).email)).accessToken;
    accountantToken = (await login(app, (await data.user('ci-acct', { tenant: T, role: 'general_accountant' })).email)).accessToken;
    outsiderToken = (await login(app, (await data.user('ci-out', { tenant: other, role: 'tenant_admin' })).email)).accessToken;
  });

  afterAll(async () => {
    await data?.cleanup();
    await app?.close();
  });

  const importChart = (body: object, as = token, entityId = T.entityId) =>
    call(app, 'POST', `/entities/${entityId}/accounts/import`, { token: as, body });
  const accounts = async () => (await data.owner.query(
    `SELECT a.code, p.code AS parent, a.blocked_for_posting, a.is_control_account, a.pl_classification, a.active_from::text, a.created_by
     FROM account a JOIN chart_of_accounts c ON c.id = a.chart_of_accounts_id LEFT JOIN account p ON p.id = a.parent_id
     WHERE c.legal_entity_id = $1 ORDER BY a.code`,
    [T.entityId]
  )).rows;

  it('lists the templates to anyone who reads the chart, and shows one', async () => {
    const list = await call(app, 'GET', '/coa-templates', { token: accountantToken });
    expect(list.status).toBe(200);
    expect(list.body.templates.map((t: { code: string; draft: boolean }) => [t.code, t.draft])).toEqual([['IFRS', false], ['GENERIC', false], ['LEBANON', true]]);
    const ifrs = await call(app, 'GET', '/coa-templates/ifrs', { token: accountantToken });
    expect(ifrs.body).toMatchObject({ code: 'IFRS', nameAr: 'المعايير الدولية – حسب الوظيفة', draft: false, accountCount: 42 });
    expect(ifrs.body.accounts[0]).toEqual({ code: '1000', parentCode: null, accountType: 'ASSET', nameEn: 'Assets', nameAr: 'الأصول', heading: true });
    expect((await call(app, 'GET', '/coa-templates/NOPE', { token })).status).toBe(404);
  });

  it('checks a template without adding anything on a dry run', async () => {
    const res = await importChart({ template: 'IFRS', dryRun: true });
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ dryRun: true, created: 0, problems: [], activeFrom: '2026-01-01' });
    expect(res.body.accounts).toHaveLength(42);
    expect(await accounts()).toEqual([]);
    const lebanese = await importChart({ template: 'lebanon', dryRun: true });
    expect(lebanese.status).toBe(200);
    expect(lebanese.body).toMatchObject({ dryRun: true, created: 0, problems: [] });
    expect(await accounts()).toEqual([]);
  });

  it('gives an empty chart a template, parents first, from the start of the first fiscal year', async () => {
    const res = await importChart({ template: 'IFRS' });
    expect(res.status).toBe(200);
    expect(res.body.created).toBe(42);
    const rows = await accounts();
    expect(rows).toHaveLength(42);
    const byCode = new Map(rows.map((r) => [r.code, r]));
    expect(byCode.get('1110')).toMatchObject({ parent: '1100', blocked_for_posting: false, active_from: '2026-01-01' });
    expect(byCode.get('1000')).toMatchObject({ parent: null, blocked_for_posting: true });
    expect(byCode.get('1200')!.is_control_account).toBe(true);
    expect(byCode.get('5100')!.pl_classification).toBe('COST_OF_SALES');
    const entity = await data.owner.query('SELECT coa_template FROM legal_entity WHERE id = $1', [T.entityId]);
    expect(entity.rows[0].coa_template).toBe('IFRS');
    // Each account's creation is on the audit trail.
    const audited = await data.owner.query(
      `SELECT count(*)::int AS n FROM audit_event WHERE action = 'account.insert' AND subject_id IN
         (SELECT a.id FROM account a JOIN chart_of_accounts c ON c.id = a.chart_of_accounts_id WHERE c.legal_entity_id = $1)`,
      [T.entityId]
    );
    expect(audited.rows[0].n).toBe(42);
  });

  it('refuses a template whose codes are taken, adding nothing', async () => {
    const res = await importChart({ template: 'IFRS' });
    expect(res.status).toBe(400);
    expect(res.body.error).toBe('42 problems: nothing was added');
    expect(res.body.problems[0]).toEqual({ line: 1, code: '1000', message: 'Account 1000 already exists' });
    expect(await accounts()).toHaveLength(42);
  });

  it('imports CSV rows under accounts already in the chart', async () => {
    const csv = 'code,parent_code,type,name_en,name_ar,reconcile\r\n1130,1100,ASSET,Second bank account,حساب مصرفي ثان,yes\r\n6800,6000,EXPENSE,Travel,,\r\n';
    const res = await importChart({ csv });
    expect(res.status).toBe(200);
    expect(res.body.created).toBe(2);
    const byCode = new Map((await accounts()).map((r) => [r.code, r]));
    expect(byCode.get('1130')!.parent).toBe('1100');
    expect(byCode.get('6800')!.parent).toBe('6000');
  });

  it('reports every problem of a CSV by its line, and adds none of its rows', async () => {
    const csv = [
      'code,parent_code,type,name_en,currency',
      '1140,1100,ASSET,Fine on its own,',
      '1150,2000,ASSET,Under a liability,',
      '7950,7000,EXPENSE,Wrong currency,XYZ',
      '1160,1100,THING,Bad type,',
    ].join('\n');
    const dry = await importChart({ csv, dryRun: true });
    expect(dry.status).toBe(200);
    expect(dry.body.problems).toEqual([
      { line: 3, code: '1150', message: 'Parent 2000 is liability, not asset: an account sits under an account of the same type' },
      { line: 4, code: '7950', message: 'XYZ is not a currency this company uses' },
      { line: 5, code: '1160', message: 'Type "THING" is not one of ASSET, LIABILITY, EQUITY, REVENUE, EXPENSE' },
    ]);
    const res = await importChart({ csv });
    expect(res.status).toBe(400);
    expect(res.body.problems).toHaveLength(3);
    expect((await accounts()).some((r) => r.code === '1140')).toBe(false);
  });

  it('exports the chart as CSV that reads back to the same accounts', async () => {
    const res = await call(app, 'GET', `/entities/${T.entityId}/accounts/export`, { token: accountantToken });
    expect(res.status).toBe(200);
    expect(res.body.count).toBe(44);
    const back = chartFromCsv(res.body.csv);
    expect(back.problems).toEqual([]);
    expect(back.rows.map((r) => r.code).sort()).toEqual((await accounts()).map((r) => r.code).sort());
    // Parents come before their sub-accounts, so the file imports into an empty chart as it is.
    const seen = new Set<string>();
    for (const r of back.rows) {
      if (r.parentCode) expect(seen.has(r.parentCode)).toBe(true);
      seen.add(r.code);
    }
  });

  it('lets only those who manage the chart import, and only into their own entities', async () => {
    expect((await importChart({ template: 'GENERIC', dryRun: true }, accountantToken)).status).toBe(403);
    expect([403, 404]).toContain((await importChart({ template: 'GENERIC', dryRun: true }, outsiderToken)).status);
    expect([403, 404]).toContain((await call(app, 'GET', `/entities/${T.entityId}/accounts/export`, { token: outsiderToken })).status);
    expect((await importChart({ template: 'IFRS', csv: 'code' })).status).toBe(400);
  });
});
