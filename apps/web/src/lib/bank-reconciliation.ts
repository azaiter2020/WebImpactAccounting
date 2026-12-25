/**
 * Bank statements entered for a cash or bank account, each line matched to
 * the receipt, payment or transfer it shows. Amounts are signed: money in
 * positive, money out negative, as the bank shows them.
 */
import { readApiError } from './api-error';
import { amountString, parseAmount } from './amounts';

type Fetch = typeof fetch;

export type BookEntry = {
  kind: 'receipt' | 'payment' | 'transfer_in' | 'transfer_out' | 'bank_in' | 'bank_out' | 'refund_in' | 'refund_out' | 'bounce' | 'void_in' | 'claim_out' | 'advance_out' | 'advance_in'; id: string; number: string; date: string;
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

/**
 * The statement a new one dated `date` follows, when the new one does not open
 * where that one closed: a statement may be missing, or a balance mistyped.
 * `statements` is the account's list, newest first. Null when they agree, when
 * there is no earlier statement, or when the opening balance is not a number yet.
 */
export function openingGap(statements: readonly StatementSummary[] | null | undefined, date: string, opening: string): StatementSummary | null {
  const previous = (statements ?? []).find((s) => s.statementDate <= date);
  if (!previous) return null;
  const ours = parseSigned(opening);
  const theirs = parseSigned(previous.closingBalance);
  if (ours === null || theirs === null) return null;
  return ours === theirs ? null : previous;
}

/** How a statement line was booked before: its own words and the account it went to. */
export type PastBooking = { description: string; direction: 'IN' | 'OUT'; accountId: string; date: string };

/** A line's words without numbers or marks: "Cheque 000123 / fee" -> "cheque fee". */
const bookingWords = (text: string | null | undefined) =>
  (text ?? '').toLocaleLowerCase().split(/[^\p{L}\p{N}]+/u).filter((w) => w && !/\p{N}/u.test(w)).join(' ');

/**
 * The latest booking of a line with the same words (numbers aside) and the same
 * direction of money, for a new line to be offered the same account. Null when
 * the line has no words or none was booked like it.
 */
export function pastBookingFor(line: { description: string | null; amount: string }, bookings: readonly PastBooking[]): PastBooking | null {
  const words = bookingWords(line.description);
  if (!words) return null;
  const direction = line.amount.trim().startsWith('-') ? 'OUT' : 'IN';
  return bookings.find((b) => b.direction === direction && bookingWords(b.description) === words) ?? null;
}

/** A line already entered on one of the account's statements. */
export type KnownLine = {
  date: string; description: string | null; reference: string | null; amount: string;
  statement: { id: string; statementDate: string; reference: string | null };
};

/** The first and last day the lines being entered fall on, or null when none has a date yet. */
export function lineSpan(lines: readonly LineForm[]): { from: string; to: string } | null {
  const days = lines.map((l) => l.date).filter((d) => /^\d{4}-\d{2}-\d{2}$/.test(d)).sort();
  return days.length ? { from: days[0]!, to: days[days.length - 1]! } : null;
}

/**
 * The lines being entered that an earlier statement already holds: the same day,
 * the same amount, and the same reference (or, when neither has one, the same
 * description). Each comes with the first statement that holds it.
 */
export function repeatedLines(lines: readonly LineForm[], known: readonly KnownLine[]): { line: number; statement: KnownLine['statement'] }[] {
  const text = (v: string | null | undefined) => (v ?? '').trim().replace(/\s+/g, ' ').toUpperCase();
  const found: { line: number; statement: KnownLine['statement'] }[] = [];
  lines.forEach((line, index) => {
    const value = parseSigned(line.amount);
    if (value === null || !line.date) return;
    const hit = known.find((k) => {
      if (k.date !== line.date || parseSigned(k.amount) !== value) return false;
      const ours = text(line.reference);
      const theirs = text(k.reference);
      if (ours || theirs) return ours === theirs;
      return text(line.description) === text(k.description);
    });
    if (hit) found.push({ line: index + 1, statement: hit.statement });
  });
  return found;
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
export function parsePastedLines(text: string, map?: ColumnMap): { lines: LineForm[]; bad: number[] } {
  const rows = splitRows(text);
  return linesFromColumns(rows, map ?? guessColumns(rows));
}

/**
 * Which column holds what. amount 'last' is the last cell of each row (rows
 * may be ragged when pasted by hand). A statement with money out and money in
 * in two columns names debit and credit instead of amount; a running balance
 * column is simply not chosen. header: the first row names the columns.
 */
export type ColumnMap = {
  header: boolean; date: number; description: number | null; reference: number | null;
  amount: number | 'last' | null; debit: number | null; credit: number | null;
};

/** The rows of a pasted or loaded statement, split into cells (tab, semicolon or comma, quotes kept together). */
export function splitRows(text: string): string[][] {
  return text.replace(/^\uFEFF/, '').split(/\r?\n/).map((r) => r.trim()).filter((r) => r !== '')
    .map((row) => (row.includes('\t') ? row.split('\t') : row.includes(';') ? row.split(';') : row.split(/,(?=(?:[^"]*"[^"]*")*[^"]*$)/))
      .map((c) => c.trim().replace(/^"(.*)"$/, '$1').replace(/""/g, '"')));
}

/** Header words banks use, in English and Arabic, in the order they are tried (debit before amount: "Debit amount"). */
const HEADER_WORDS: Array<[keyof Omit<ColumnMap, 'header'> | 'balance', string[]]> = [
  ['date', ['date', 'تاريخ']],
  ['balance', ['balance', 'رصيد']],
  ['debit', ['debit', 'withdrawal', 'money out', 'paid out', 'مدين', 'سحب', 'مسحوبات']],
  ['credit', ['credit', 'deposit', 'money in', 'paid in', 'دائن', 'إيداع', 'ايداع']],
  ['reference', ['reference', 'ref', 'cheque', 'check no', 'مرجع', 'المرجع', 'شيك']],
  ['description', ['description', 'details', 'narrative', 'particulars', 'memo', 'البيان', 'بيان', 'الوصف', 'التفاصيل']],
  ['amount', ['amount', 'المبلغ', 'مبلغ']],
];

/**
 * The columns as the first row names them, if it is a header; otherwise the
 * plain rule: date first, then description and reference, the amount last.
 */
export function guessColumns(rows: string[][]): ColumnMap {
  const widest = rows.reduce((n, r) => Math.max(n, r.length), 0);
  const plain: ColumnMap = { header: false, date: 0, description: widest > 2 ? 1 : null, reference: widest > 3 ? 2 : null, amount: 'last', debit: null, credit: null };
  const first = rows[0];
  if (!first || parseStatementDate(first[0] ?? '') !== null) return plain;
  const found: Partial<Record<keyof Omit<ColumnMap, 'header'> | 'balance', number>> = {};
  first.forEach((cell, index) => {
    const name = cell.toLowerCase();
    const hit = HEADER_WORDS.find(([, words]) => words.some((w) => name.includes(w)));
    if (hit && found[hit[0]] === undefined) found[hit[0]] = index;
  });
  if (found.date === undefined || (found.amount === undefined && found.debit === undefined && found.credit === undefined)) return { ...plain, header: true };
  const twoColumns = found.debit !== undefined || found.credit !== undefined;
  return {
    header: true, date: found.date, description: found.description ?? null, reference: found.reference ?? null,
    // The amount last in the header is read as the last cell, as rows typed by hand may leave cells out.
    amount: twoColumns ? null : found.amount === first.length - 1 ? 'last' : found.amount ?? null,
    debit: found.debit ?? null, credit: found.credit ?? null,
  };
}

/** The statement lines the rows give under a column map, and the row numbers (1-based) that are not lines. */
export function linesFromColumns(rows: string[][], map: ColumnMap): { lines: LineForm[]; bad: number[] } {
  const lines: LineForm[] = [];
  const bad: number[] = [];
  const zero = BigInt(0);
  const magnitude = (text: string) => { const v = parseSigned(text); return v === null ? null : v < zero ? -v : v; };
  rows.forEach((cells, index) => {
    if (map.header && index === 0) return;
    const date = parseStatementDate(cells[map.date] ?? '');
    const lastIndex = cells.length - 1;
    const cell = (i: number | null) => (i === null || (map.amount === 'last' && i >= lastIndex) ? '' : cells[i] ?? '');
    let amount: string | null = null;
    if (map.debit !== null || map.credit !== null) {
      const out = cell(map.debit) ? magnitude(cell(map.debit)) : zero;
      const into = cell(map.credit) ? magnitude(cell(map.credit)) : zero;
      if (out !== null && into !== null && into - out !== zero) amount = amountString(into - out);
    } else if (map.amount !== null) {
      const text = map.amount === 'last' ? cells[lastIndex] ?? '' : cells[map.amount] ?? '';
      const value = parseSigned(text);
      if (value !== null && value !== zero && (map.amount !== 'last' || cells.length >= 2)) amount = text;
    }
    if (!date || amount === null) {
      if (index > 0 || lines.length > 0 || date) bad.push(index + 1);
      return;
    }
    lines.push({ date, description: cell(map.description), reference: cell(map.reference), amount });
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

// A decimal string, exact (gap G-14).
const signed = (text: string) => amountString(parseSigned(text)!);

export function statementRequest(form: StatementForm, cashAccountId: string, idempotencyKey: string, importFormat: 'MANUAL' | 'CSV' | 'MT940' | 'CAMT053' | 'OFX' = 'MANUAL') {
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
/**
 * Whether the account a bank's export names (an IBAN, an account number, or
 * "BANKCODE/ACCOUNT") is the account's IBAN: true when one ends with the other
 * (at least 6 characters), false when both are known and differ, null when
 * either is missing.
 */
export function sameBankAccount(fileAccount: string, iban: string | null | undefined): boolean | null {
  const norm = (v: string) => v.toUpperCase().replace(/[^A-Z0-9]/g, '');
  const ours = norm(iban ?? '');
  const parts = fileAccount.split('/').map(norm).filter(Boolean);
  if (!ours || parts.length === 0) return null;
  return parts.some((theirs) => theirs === ours || (theirs.length >= 6 && ours.endsWith(theirs)) || (ours.length >= 6 && theirs.endsWith(ours)));
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** The bank screen opened on one statement of one account. */
export const statementHref = (accountId: string, statementId: string) =>
  `/cash/bank?account=${encodeURIComponent(accountId)}&statement=${encodeURIComponent(statementId)}`;

/** The statement a bank screen address asks for, or null when it names none (or not as ids). */
export function statementFromAddress(search: string): { accountId: string; statementId: string } | null {
  const params = new globalThis.URLSearchParams(search);
  const accountId = params.get('account') ?? '';
  const statementId = params.get('statement') ?? '';
  return UUID.test(accountId) && UUID.test(statementId) ? { accountId, statementId } : null;
}

export const matchesFor = (line: StatementLine, book: BookEntry[]) =>
  book.filter((m) => parseSigned(m.amount) === parseSigned(line.amount));

/** What a match request names: transfers in and out are both "transfer", bank entries "bank", refunds "refund". */
export const matchKind = (entry: BookEntry) => (entry.kind === 'transfer_in' || entry.kind === 'transfer_out' ? 'transfer'
  : entry.kind === 'bank_in' || entry.kind === 'bank_out' ? 'bank'
  : entry.kind === 'refund_in' || entry.kind === 'refund_out' ? 'refund' : entry.kind);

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

export const listPastBookings = async (token: string, entityId: string, fetcher: Fetch = fetch) =>
  (await call<{ bookings: PastBooking[] }>(fetcher, `${base(entityId)}/bank-bookings`, token, 'Unable to load the past bank bookings')).bookings;

export const listKnownLines = async (token: string, entityId: string, cashAccountId: string, from: string, to: string, fetcher: Fetch = fetch) =>
  (await call<{ lines: KnownLine[] }>(fetcher, `${base(entityId)}/bank-statement-lines?${new globalThis.URLSearchParams({ cashAccountId, from, to })}`, token,
    'Unable to load the statement lines')).lines;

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

/** Take every match the statement suggests, in one go; the server works the suggestions out again. */
export const matchSuggested = (token: string, entityId: string, statementId: string, fetcher: Fetch = fetch) =>
  call<{ matched: number; lines: Array<{ line: number; number: string }> }>(fetcher, `${base(entityId)}/bank-statements/${encodeURIComponent(statementId)}/match-suggested`, token,
    'Unable to match the suggestions', { method: 'POST' });

/** Book a line the books did not have (bank charges, interest) against an income or expense account. */
export const bookLine = (
  token: string, entityId: string, lineId: string, body: { accountId: string; description?: string; exchangeRate?: string; exchangeRateId?: string },
  fetcher: Fetch = fetch,
) => call<{ id: string; number: string; journalId: string }>(fetcher, `${base(entityId)}/bank-statement-lines/${encodeURIComponent(lineId)}/book`, token,
  'Unable to book the line', { method: 'POST', body });

export const unmatchLine = (token: string, entityId: string, lineId: string, fetcher: Fetch = fetch) =>
  call<{ id: string; status: string }>(fetcher, `${base(entityId)}/bank-statement-lines/${encodeURIComponent(lineId)}/match`, token, 'Unable to undo the match',
    { method: 'DELETE' });
