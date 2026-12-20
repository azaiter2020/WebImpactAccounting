import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { TestData, call, integrationEnabled, login, startApp, type TestTenant } from '../../test/fixtures.js';
import { partiesFromCsv, samplePartyCsv } from './party-import.js';

describe('reading customers and suppliers from CSV', () => {
  it('reads rows, with Arabic column names and spreadsheet numbers', () => {
    const { rows, problems } = partiesFromCsv('customer', 'الرمز,الاسم,الاسم_بالعربية,مدة_الدفع,حد_الائتمان,العملة\nC1,Acme,أكمي,30,"10,000.50",usd\n');
    expect(problems).toEqual([]);
    expect(rows[0]).toMatchObject({ line: 2, code: 'C1', name: 'Acme', nameAr: 'أكمي', paymentTermDays: 30, creditLimit: '10000.50', currency: 'USD', account: null });
  });

  it('says which line is wrong and why', () => {
    const { rows, problems } = partiesFromCsv('supplier', [
      'code,name,email,payment_terms,withholding_tax_rate',
      'S1,One,bad-email,,',
      'S2,,,,',
      's1,Again,,,',
      'S3,Three,,ninety,',
      'S4,Four,,,150',
      'S5,Five,,,7.5%',
    ].join('\n'));
    expect(problems.map((p) => [p.line, p.code])).toEqual([
      [2, 'party_import_email'], [3, 'party_import_required'], [4, 'party_import_repeated'], [5, 'party_import_terms'], [6, 'party_import_percent'],
    ]);
    expect(rows.map((r) => [r.code, r.withholdingTaxRate])).toEqual([['S5', '7.5']]);
    expect(partiesFromCsv('customer', 'code,name,withholding_tax_rate\nC,N,1\n').problems[0]).toMatchObject({ code: 'party_import_header', details: { unknown: 'withholding_tax_rate' } });
    expect(partiesFromCsv('customer', 'code,name\nA,x\na,y\n').problems[0]).toMatchObject({ line: 3, code: 'party_import_repeated', details: { other: 2 } });
  });

  it('reads a supplier\'s bank details, checking the IBAN and SWIFT code', () => {
    const { rows, problems } = partiesFromCsv('supplier', [
      'الرمز,الاسم,المصرف,صاحب_الحساب,iban,swift',
      'S1,One,Test Bank,One SAL,lb62 0999 0000 0001 0019 0122 9114,bltd lb bb',
      'S2,Two,,,,',
      'S3,Three,,,GB82 WEST 1234 5698 7654 33,',
      'S4,Four,,,,BLTD',
    ].join('\n'));
    expect(problems.map((p) => [p.line, p.code, p.details])).toEqual([[4, 'iban_checksum', { iban: 'GB82WEST12345698765433' }], [5, 'swift_invalid', { swift: 'BLTD' }]]);
    expect(rows.map((r) => [r.code, r.bank])).toEqual([
      ['S1', { bankName: 'Test Bank', bankAccountName: 'One SAL', bankAccountNumber: null, iban: 'LB62099900000001001901229114', swiftBic: 'BLTDLBBB' }],
      ['S2', null],
    ]);
    // Customers have no bank columns.
    expect(partiesFromCsv('customer', 'code,name,iban\nC,N,x\n').problems[0]).toMatchObject({ code: 'party_import_header' });
  });

  it('offers samples that read back cleanly', () => {
    expect(partiesFromCsv('customer', samplePartyCsv('customer')).problems).toEqual([]);
    expect(partiesFromCsv('supplier', samplePartyCsv('supplier')).problems).toEqual([]);
  });
});

describe.skipIf(!integrationEnabled)('customer and supplier import', () => {
  let app: FastifyInstance;
  let data: TestData;
  let T: TestTenant;
  let admin: string;
  let auditor: string;
  const accounts: Record<string, string> = {};

  beforeAll(async () => {
    app = await startApp();
    data = new TestData();
    T = await data.tenant('party-import');
    await data.currencies(T, 'EUR');
    admin = (await login(app, (await data.user('pi-admin', { tenant: T, role: 'tenant_admin' })).email)).accessToken;
    auditor = (await login(app, (await data.user('pi-auditor', { tenant: T, role: 'auditor' })).email)).accessToken;
    const coa = (await data.owner.query(`INSERT INTO chart_of_accounts (legal_entity_id, name) VALUES ($1, 'Import') RETURNING id`, [T.entityId])).rows[0].id;
    for (const [code, type, active, blocked] of [
      ['1100', 'ASSET', true, false], ['1110', 'ASSET', true, false], ['1190', 'ASSET', false, false], ['1', 'ASSET', true, true], ['2100', 'LIABILITY', true, false],
    ] as const) {
      accounts[code] = (await data.owner.query(
        `INSERT INTO account (chart_of_accounts_id, code, name_en, name_ar, account_type, normal_balance, active_from, is_active, blocked_for_posting)
         VALUES ($1, $2, $2, $2, $3, 'DEBIT', '2026-01-01', $4, $5) RETURNING id`, [coa, code, type, active, blocked]
      )).rows[0].id;
    }
    await call(app, 'POST', `/entities/${T.entityId}/customers`, { token: admin, body: { code: 'OLD', name: 'Existing', accountId: accounts['1100'] } });
  });

  afterAll(async () => {
    await data?.cleanup();
    await app?.close();
  });

  const send = (kind: string, csv: string, extra: object = {}, token = admin) =>
    call(app, 'POST', `/entities/${T.entityId}/${kind}/import`, { token, body: { fileName: 'parties.csv', csv, idempotencyKey: randomUUID(), ...extra } });

  it('checks codes, currencies and accounts against the company, adding nothing while any row is wrong', async () => {
    const csv = [
      'code,name,currency,account',
      'C1,Fine,,1110',
      'old,Taken,,',
      'C2,Pound,GBP,',
      'C3,Unknown,,9999',
      'C4,Wrong type,,2100',
      'C5,Inactive,,1190',
      'C6,Heading,,1',
      'C7,No account,,',
    ].join('\n');
    const refused = await send('customers', csv);
    expect(refused.status).toBe(400);
    expect(refused.body.code).toBe('party_import_problems');
    expect(refused.body.problems.map((p: { party: string; code: string }) => [p.party, p.code])).toEqual([
      ['old', 'customer_code_used'], ['C2', 'currency_not_used'], ['C3', 'party_import_account'], ['C4', 'control_account_not_asset'],
      ['C5', 'control_account_inactive'], ['C6', 'account_blocked'], ['C7', 'party_import_no_account'],
    ]);
    const none = await data.owner.query(`SELECT count(*)::int AS n FROM customer WHERE legal_entity_id = $1 AND code = 'C1'`, [T.entityId]);
    expect(none.rows[0].n).toBe(0);

    const wrongDefault = await send('customers', 'code,name\nC9,X\n', { accountId: accounts['2100'] });
    expect(wrongDefault.status).toBe(400);
    expect(wrongDefault.body.code).toBe('control_account_not_asset');
  });

  it('previews, then adds every row with its account or the one chosen for the file, once', async () => {
    const csv = 'code,name,name_ar,email,currency,payment_terms,credit_limit,account\nC1,Acme,أكمي,a@acme.test,EUR,30,5000,1110\nC2,Beta,,,,,,\n';
    const checked = await send('customers', csv, { dryRun: true, accountId: accounts['1100'] });
    expect(checked.status).toBe(200);
    expect(checked.body).toMatchObject({ dryRun: true, problems: [], parties: [{ code: 'C1', account: '1110' }, { code: 'C2', account: '1100' }] });

    const key = randomUUID();
    const added = await send('customers', csv, { accountId: accounts['1100'], idempotencyKey: key });
    expect(added.status).toBe(201);
    const rows = await data.owner.query(
      `SELECT code, name_ar, email, trim(currency) AS currency, payment_term_days, credit_limit::text, account_id FROM customer
       WHERE legal_entity_id = $1 AND code IN ('C1', 'C2') ORDER BY code`, [T.entityId]
    );
    expect(rows.rows).toEqual([
      { code: 'C1', name_ar: 'أكمي', email: 'a@acme.test', currency: 'EUR', payment_term_days: 30, credit_limit: '5000.0000', account_id: accounts['1110'] },
      { code: 'C2', name_ar: null, email: null, currency: null, payment_term_days: 0, credit_limit: '0.0000', account_id: accounts['1100'] },
    ]);
    const again = await send('customers', csv, { accountId: accounts['1100'], idempotencyKey: key });
    expect(again.status).toBe(200);
    expect(again.body).toMatchObject({ existed: true, importId: added.body.importId });

    const supplier = await send('suppliers', 'code,name,withholding_tax_rate,account\nS1,Supply Co,5,2100\n');
    expect(supplier.status).toBe(201);
    const s = await data.owner.query(`SELECT withholding_tax_rate::float AS rate FROM supplier WHERE legal_entity_id = $1 AND code = 'S1'`, [T.entityId]);
    expect(s.rows[0].rate).toBe(5);
  });

  it('exports the list in the import columns, so a file can be edited and imported again', async () => {
    await call(app, 'PATCH', `/entities/${T.entityId}/customers/${(await data.owner.query(`SELECT id FROM customer WHERE legal_entity_id = $1 AND code = 'C2'`, [T.entityId])).rows[0].id}`,
      { token: admin, body: { phone: '+961 1 222333' } });
    const exported = await call(app, 'GET', `/entities/${T.entityId}/customers/export`, { token: auditor });
    expect(exported.status).toBe(200);
    expect(exported.body.count).toBe(3);
    expect(exported.body.csv.split('\r\n').slice(0, 2)).toEqual([
      'code,name,name_ar,tax_id,email,phone,currency,payment_terms,account,credit_limit',
      'C1,Acme,أكمي,,a@acme.test,,EUR,30,1110,5000',
    ]);
    expect(exported.body.csv).toContain("'+961 1 222333");
    const back = partiesFromCsv('customer', exported.body.csv);
    expect(back.problems).toEqual([]);
    expect(back.rows.find((r) => r.code === 'C2')).toMatchObject({ phone: '+961 1 222333', account: '1100', creditLimit: '0' });
    const refused = await send('customers', exported.body.csv);
    expect(refused.body.problems.map((p: { code: string }) => p.code)).toEqual(['customer_code_used', 'customer_code_used', 'customer_code_used']);
  });

  it('adds suppliers with their bank details, stamped as changed by the importer, and exports them again', async () => {
    const added = await send('suppliers', 'code,name,account,bank_name,iban,swift_bic\nSB1,Banked,2100,Test Bank,LB62 0999 0000 0001 0019 0122 9114,BLTDLBBB\nSB2,Plain,2100,,,\n');
    expect(added.status, JSON.stringify(added.body)).toBe(201);
    const rows = await data.owner.query(
      `SELECT code, bank_name, iban, swift_bic, bank_details_changed_by IS NOT NULL AS stamped FROM supplier
       WHERE legal_entity_id = $1 AND code IN ('SB1', 'SB2') ORDER BY code`, [T.entityId]
    );
    expect(rows.rows).toEqual([
      { code: 'SB1', bank_name: 'Test Bank', iban: 'LB62099900000001001901229114', swift_bic: 'BLTDLBBB', stamped: true },
      { code: 'SB2', bank_name: null, iban: null, swift_bic: null, stamped: false },
    ]);
    const exported = (await call(app, 'GET', `/entities/${T.entityId}/suppliers/export`, { token: auditor })).body.csv as string;
    expect(exported.split('\r\n')[0]).toBe('code,name,name_ar,tax_id,email,phone,currency,payment_terms,account,withholding_tax_rate,bank_name,bank_account_name,bank_account_number,iban,swift_bic');
    const back = partiesFromCsv('supplier', exported);
    expect(back.problems).toEqual([]);
    expect(back.rows.find((r) => r.code === 'SB1')?.bank).toMatchObject({ iban: 'LB62099900000001001901229114', swiftBic: 'BLTDLBBB' });
  });

  it('lets only those who add parties import them', async () => {
    expect((await send('customers', 'code,name\nC8,X\n', { dryRun: true, accountId: accounts['1100'] }, auditor)).status).toBe(403);
    const sample = await call(app, 'GET', `/entities/${T.entityId}/suppliers/import/sample`, { token: auditor });
    expect(sample.status).toBe(200);
    expect(sample.body.csv).toContain('withholding_tax_rate');
  });
});
