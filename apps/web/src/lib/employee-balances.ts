/**
 * Employee balances (API: employee-balances): what each employee owes the company (advances not yet
 * used or handed back) and what is owed to them (claims approved and not paid back), from posted
 * journal lines tagged with the employee, and one employee's statement with a running balance.
 */
import { readApiError } from './api-error';
import { formatAmount } from './amounts';
import { toCsv } from './reports';

export type EmployeeBalance = {
  id: string; number: string; name: string; nameAr: string | null; active: boolean;
  owes: string; owed: string; other: string; net: string; lastDay: string | null;
};
export type EmployeeBalances = { asOf: string | null; employees: EmployeeBalance[]; totals: { owes: string; owed: string; net: string };
  /** Net pay was left out: the user has no access to payroll. */
  payHidden?: boolean;
};
export type EmployeeStatementLine = {
  journalId: string; journalNumber: string; date: string; source: string; description: string | null;
  account: { code: string; nameEn: string; nameAr: string | null; type: string }; debit: string; credit: string; balance: string;
};
export type EmployeeStatement = {
  employee: { id: string; number: string; name: string; nameAr: string | null };
  from: string | null; to: string | null; broughtForward: string; lines: EmployeeStatementLine[]; closing: string;
};

/** A net balance in words: positive, the employee owes the company; negative, the company owes them. */
export const netSide = (net: string): 'owes' | 'owed' | 'settled' => {
  const n = Number(net);
  return n > 0 ? 'owes' : n < 0 ? 'owed' : 'settled';
};

type Fetch = typeof fetch;
const headers = (token: string | null): Record<string, string> => (token ? { Authorization: `Bearer ${token}` } : {});
const base = (entityId: string) => `/api/v1/entities/${encodeURIComponent(entityId)}/employee-balances`;
async function get<T>(fetcher: Fetch, url: string, token: string | null, fallback: string): Promise<T> {
  const response = await fetcher(url, { cache: 'no-store', headers: headers(token) });
  if (!response.ok) throw await readApiError(response, fallback);
  return response.json() as Promise<T>;
}

export const loadEmployeeBalances = (token: string | null, entityId: string, asOf = '', fetcher: Fetch = fetch) =>
  get<EmployeeBalances>(fetcher, `${base(entityId)}${asOf ? `?asOf=${encodeURIComponent(asOf)}` : ''}`, token, 'Unable to load the employee balances');

export function loadEmployeeStatement(token: string | null, entityId: string, employeeId: string, range: { from?: string; to?: string } = {}, fetcher: Fetch = fetch) {
  const query = new globalThis.URLSearchParams();
  if (range.from) query.set('from', range.from);
  if (range.to) query.set('to', range.to);
  const qs = query.toString();
  return get<EmployeeStatement>(fetcher, `${base(entityId)}/${encodeURIComponent(employeeId)}${qs ? `?${qs}` : ''}`, token, 'Unable to load the statement');
}

/** The statement as CSV: brought forward, each line with its running balance, then the closing balance. */
export function employeeStatementCsv(s: EmployeeStatement, head: string[], words: { forward: string; closing: string }, accountName: (a: EmployeeStatementLine['account']) => string): string {
  return toCsv([
    head,
    ['', '', words.forward, '', '', '', formatAmount(s.broughtForward)],
    ...s.lines.map((l) => [l.date, l.journalNumber, l.description ?? '', `${l.account.code} ${accountName(l.account)}`, formatAmount(l.debit), formatAmount(l.credit), formatAmount(l.balance)]),
    ['', '', words.closing, '', '', '', formatAmount(s.closing)],
  ]);
}
