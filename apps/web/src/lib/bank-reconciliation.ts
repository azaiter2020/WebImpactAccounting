/**
 * Bank statements entered for a cash or bank account, each line matched to
 * the receipt, payment or transfer it shows. Amounts are signed: money in
 * positive, money out negative, as the bank shows them.
 */
import { readApiError } from './api-error';
import { amountString, parseAmount } from './amounts';

type Fetch = typeof fetch;

export type BookEntry = {
  kind: 'receipt' | 'payment' | 'transfer_in' | 'transfer_out' | 'bank_in' | 'bank_out'; id: string; number: string; date: string;
  amount: string; partyName: string; reference: string | null;
};

export type StatementLine = {
  id: string; lineNumber: number; date: string; description: string | null; reference: string | null; amount: string;
  status: 'MATCHED' | 'UNMATCHED'; match: BookEntry | null; suggestion: BookEntry | null;
};

export type StatementSummary = {
  id: string; statementDate: string; openingBalance: string; closingBalance: string; reference: string | null;
  lineCount: number; matchedCount: number; cashAccount: { id: string; code: string; name: string; currency: string }; createdAt: string;
};

export type StatementDetail = {
  id: string; cashAccount: { id: string; code: string; name: string; currency: string }; statementDate: string;
  openingBalance: string; closingBalance: string; reference: string | null; lines: StatementLine[];
  /** The statement before this one on the account; this one should open where it closed. */
  previous: { id: string; statementDate: string; reference: string | null; closingBalance: string } | null;
  openingDiffers: boolean;
  unmatchedBook: BookEntry[]; totals: { unmatchedLines: string; unmatchedBook: string };
  /** The cash account's ledger account at the statement date, in the account's currency. */
  ledger: { accountCode: string; accountName: string; balance: string; sharedWith: number } | null;
  reconciliation: { adjustedBank: string; difference: string; reconciled: boolean } | null;
};

/** A decimal string with its sign turned; zero stays zero. */
export function negate(value: string): string {
  if (/^-?0*(\.0*)?$/.test(value)) return value.replace(/^-/, '');
  return value.startsWith('-') ? value.slice(1) : `-${value}`;
}

export type ReconciliationRow = { key: 'bank' | 'lines' | 'book' | 'adjusted' | 'ledger' | 'difference'; amount: string; total?: true };

/**
 * The reconciliation as the screen shows it: the bank's closing balance, then
 * each adjustment signed as it is applied (what only the statement shows is
 * taken out, what only the books hold is added), so the column adds up to the
 * balance the books should show, then the ledger and the difference.
 */
export function reconciliationRows(detail: StatementDetail): ReconciliationRow[] {
  if (!detail.ledger || !detail.reconciliation) return [];
  return [
    { key: 'bank', amount: detail.closingBalance },
    { key: 'lines', amount: negate(detail.totals.unmatchedLines) },
    { key: 'book', amount: detail.totals.unmatchedBook },
    { key: 'adjusted', amount: detail.reconciliation.adjustedBank, total: true },
    { key: 'ledger', amount: detail.ledger.balance },
    { key: 'difference', amount: detail.reconciliation.difference, total: true },
  ];
}

export type LineForm = { date: string; description: string; reference: string; amount: string };
export type StatementForm = { statementDate: string; reference: string; openingBalance: string; closingBalance: string; lines: LineForm[] };
export type StatementProblem = 'date' | 'opening' | 'closing' | 'noLines' | 'lineDate' | 'lineAmount' | 'lineAfter' | 'balance';

export const blankLine = (): LineForm => ({ date: '', description: '', reference: '', amount: '' });
export const newStatementForm = (today: string, opening = ''): StatementForm =>
  ({ statementDate: today, reference: '', openingBalance: opening, closingBalance: '', lines: [blankLine()] });

/** A signed amount typed as the bank shows it: "-15", "(15.00)", "1,250.5". Null when it is not one. */
export function parseSigned(text: string): bigint | null {
  let value = text.trim().replace(/\s/g, '');
  let negative = false;
  if (/^\(.*\)$/.test(value)) { negative = true; value = value.slice(1, -1); }
  if (value.startsWith('-')) { negative = !negative; value = value.slice(1); } else if (value.startsWith('+')) value = value.slice(1);
  if (value === '') return null;
  const parsed = parseAmount(value);
  if (parsed === null) return null;
  return negative ? -parsed : parsed;
}

/** A date as banks write it, as YYYY-MM-DD: 2026-12-05, 05/12/2026 or 5.12.2026 (day first). Null when it is not one. */
export function parseStatementDate(text: string): string | null {
  const value = text.trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(value)) return value;
  const dmy = /^(\d{1,2})[/.-](\d{1,2})[/.-](\d{4})$/.exec(value);
  if (!dmy) return null;
  const [, d, m, y] = dmy;
  const iso = `${y}-${m!.padStart(2, '0')}-${d!.padStart(2, '0')}`;
  const check = new Date(`${iso}T00:00:00Z`);
  return Number.isNaN(check.getTime()) || check.toISOString().slice(0, 10) !== iso ? null : iso;
}

/**
 * Lines pasted from a bank's export, one per row: date, description, reference,
 * amount, separated by tabs, semicolons or commas. A first row that is not a
 * line (a header) is skipped; any other row that is not a line is reported.
 */
export function parsePastedLines(text: string): { lines: LineForm[]; bad: number[] } {
  const rows = text.split(/\r?\n/).map((r) => r.trim()).filter((r) => r !== '');
  const lines: LineForm[] = [];
  const bad: number[] = [];
  rows.forEach((row, index) => {
    const cells = (row.includes('\t') ? row.split('\t') : row.includes(';') ? row.split(';') : row.split(/,(?=(?:[^"]*"[^"]*")*[^"]*$)/))
      .map((c) => c.trim().replace(/^"(.*)"$/, '$1'));
    const date = parseStatementDate(cells[0] ?? '');
    const amountText = cells[cells.length - 1] ?? '';
    if (!date || cells.length < 2 || parseSigned(amountText) === null || parseSigned(amountText) === BigInt(0)) {
      if (index > 0 || lines.length > 0 || date) bad.push(index + 1);
      return;
    }
    const middle = cells.slice(1, -1);
    lines.push({ date, description: middle[0] ?? '', reference: middle.length > 1 ? middle.slice(1).join(' ') : '', amount: amountText });
  });
  return { lines, bad };
}

/** Opening balance plus the lines typed so far (null while one is not a number). */
export function expectedClosing(form: StatementForm): bigint | null {
  const opening = parseSigned(form.openingBalance || '0');
  if (opening === null) return null;
  let total = opening;
  for (const line of form.lines) {
    const value = parseSigned(line.amount);
    if (value === null) return null;
    total += value;
  }
  return total;
}

export function statementProblem(form: StatementForm): StatementProblem | null {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(form.statementDate)) return 'date';
  if (parseSigned(form.openingBalance) === null) return 'opening';
  if (parseSigned(form.closingBalance) === null) return 'closing';
  if (form.lines.length === 0) return 'noLines';
  for (const line of form.lines) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(line.date)) return 'lineDate';
    const value = parseSigned(line.amount);
    if (value === null || value === BigInt(0)) return 'lineAmount';
    if (line.date > form.statementDate) return 'lineAfter';
  }
  return expectedClosing(form) === parseSigned(form.closingBalance) ? null : 'balance';
}

const signed = (text: string) => Number(amountString(parseSigned(text)!));

export function statementRequest(form: StatementForm, cashAccountId: string, idempotencyKey: string, importFormat: 'MANUAL' | 'CSV' = 'MANUAL') {
  const reference = form.reference.trim();
  return {
    cashAccountId,
    statementDate: form.statementDate,
    openingBalance: signed(form.openingBalance),
    closingBalance: signed(form.closingBalance),
    ...(reference ? { reference } : {}),
    lines: form.lines.map((l) => ({
      date: l.date, amount: signed(l.amount),
      ...(l.description.trim() ? { description: l.description.trim() } : {}),
      ...(l.reference.trim() ? { reference: l.reference.trim() } : {}),
    })),
    importFormat,
    idempotencyKey,
  };
}

/** The book entries a line can be matched to: unmatched, of exactly its amount. */
export const matchesFor = (line: StatementLine, book: BookEntry[]) =>
  book.filter((m) => parseSigned(m.amount) === parseSigned(line.amount));

/** What a match request names: transfers in and out are both "transfer", bank entries "bank". */
export const matchKind = (entry: BookEntry) => (entry.kind === 'transfer_in' || entry.kind === 'transfer_out' ? 'transfer'
  : entry.kind === 'bank_in' || entry.kind === 'bank_out' ? 'bank' : entry.kind);

/** A bank charge or interest booked from its statement line: it stays matched to that line. */
export const bookedFromLine = (entry: BookEntry) => entry.kind === 'bank_in' || entry.kind === 'bank_out';

const base = (entityId: string) => `/api/v1/entities/${encodeURIComponent(entityId)}`;
const headers = (token: string, json = false): Record<string, string> =>
  ({ ...(json ? { 'Content-Type': 'application/json' } : {}), Authorization: `Bearer ${token}` });

async function call<T>(fetcher: Fetch, url: string, token: string, fallback: string, init: { method?: string; body?: unknown } = {}): Promise<T> {
  const response = await fetcher(url, {
    method: init.method ?? 'GET', headers: headers(token, init.body !== undefined), cache: 'no-store',
    ...(init.body !== undefined ? { body: JSON.stringify(init.body) } : {}),
  });
  if (!response.ok) throw await readApiError(response, fallback);
  return (response.status === 204 ? null : await response.json()) as T;
}

export const listStatements = async (token: string, entityId: string, cashAccountId: string, fetcher: Fetch = fetch) =>
  (await call<{ statements: StatementSummary[] }>(fetcher, `${base(entityId)}/bank-statements?cashAccountId=${encodeURIComponent(cashAccountId)}`, token,
    'Unable to load the bank statements')).statements;

export const getStatement = (token: string, entityId: string, id: string, fetcher: Fetch = fetch) =>
  call<StatementDetail>(fetcher, `${base(entityId)}/bank-statements/${encodeURIComponent(id)}`, token, 'Unable to load the bank statement');

export const createStatement = (token: string, entityId: string, body: ReturnType<typeof statementRequest>, fetcher: Fetch = fetch) =>
  call<{ id: string }>(fetcher, `${base(entityId)}/bank-statements`, token, 'Unable to save the bank statement', { method: 'POST', body });

export const deleteStatement = (token: string, entityId: string, id: string, fetcher: Fetch = fetch) =>
  call<null>(fetcher, `${base(entityId)}/bank-statements/${encodeURIComponent(id)}`, token, 'Unable to remove the bank statement', { method: 'DELETE' });

export const matchLine = (token: string, entityId: string, lineId: string, entry: BookEntry, fetcher: Fetch = fetch) =>
  call<{ id: string; status: string }>(fetcher, `${base(entityId)}/bank-statement-lines/${encodeURIComponent(lineId)}/match`, token, 'Unable to match the line',
    { method: 'POST', body: { kind: matchKind(entry), id: entry.id } });

/** Book a line the books did not have (bank charges, interest) against an income or expense account. */
export const bookLine = (
  token: string, entityId: string, lineId: string, body: { accountId: string; description?: string; exchangeRate?: number; exchangeRateId?: string },
  fetcher: Fetch = fetch,
) => call<{ id: string; number: string; journalId: string }>(fetcher, `${base(entityId)}/bank-statement-lines/${encodeURIComponent(lineId)}/book`, token,
  'Unable to book the line', { method: 'POST', body });

export const unmatchLine = (token: string, entityId: string, lineId: string, fetcher: Fetch = fetch) =>
  call<{ id: string; status: string }>(fetcher, `${base(entityId)}/bank-statement-lines/${encodeURIComponent(lineId)}/match`, token, 'Unable to undo the match',
    { method: 'DELETE' });
