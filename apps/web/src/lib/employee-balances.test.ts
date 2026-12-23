import { describe, expect, it, vi } from 'vitest';
import { employeeStatementCsv, loadEmployeeBalances, loadEmployeeStatement, netSide, type EmployeeStatement } from './employee-balances';

describe('employee balances', () => {
  it('reads a net balance as owing, owed or settled', () => {
    expect(netSide('40.0000')).toBe('owes');
    expect(netSide('-10.0000')).toBe('owed');
    expect(netSide('0.0000')).toBe('settled');
  });

  it('asks for the balances as at a day and a statement between two days', async () => {
    const fetcher = vi.fn(async () => new Response('{}', { status: 200 }));
    const f = fetcher as unknown as typeof fetch;
    await loadEmployeeBalances('tok', 'ent', '', f);
    await loadEmployeeBalances('tok', 'ent', '2026-12-01', f);
    await loadEmployeeStatement('tok', 'ent', 'e1', { from: '2026-01-01', to: '2026-12-31' }, f);
    expect((fetcher.mock.calls as unknown as Array<[string]>).map(([url]) => url)).toEqual([
      '/api/v1/entities/ent/employee-balances',
      '/api/v1/entities/ent/employee-balances?asOf=2026-12-01',
      '/api/v1/entities/ent/employee-balances/e1?from=2026-01-01&to=2026-12-31',
    ]);
  });

  it('writes the statement as CSV with the balance brought forward and the closing one', () => {
    const s: EmployeeStatement = {
      employee: { id: 'e1', number: 'E-1', name: 'Rana Haddad', nameAr: null }, from: '2026-12-02', to: null, broughtForward: '300.0000', closing: '400.0000',
      lines: [{ journalId: 'j', journalNumber: 'J-1', date: '2026-12-02', source: 'EMPLOYEE_ADVANCE', description: 'Advance EA-000002',
        account: { code: '1450', nameEn: 'Advances', nameAr: null, type: 'ASSET' }, debit: '100.0000', credit: '0.0000', balance: '400.0000' }],
    };
    const csv = employeeStatementCsv(s, ['Date', 'Journal', 'Description', 'Account', 'Debit', 'Credit', 'Balance'], { forward: 'Brought forward', closing: 'Closing' }, (a) => a.nameEn);
    const rows = csv.trim().split(/\r?\n/);
    expect(rows).toHaveLength(4);
    expect(rows[1]).toContain('Brought forward');
    expect(rows[2]).toContain('1450 Advances');
    expect(rows[2]).toContain('100.00');
    expect(rows[3]).toContain('Closing');
  });
});
