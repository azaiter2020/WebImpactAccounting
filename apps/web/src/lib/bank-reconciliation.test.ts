import { describe, expect, it, vi } from 'vitest';
import {
  bookLine, bookedFromLine, createStatement, expectedClosing, guessColumns, linesFromColumns, matchKind, matchLine, matchSuggested, matchesFor, negate, lineSpan, listKnownLines, listPastBookings, pastBookingFor, newStatementForm, openingGap, repeatedLines, parseSigned, parseStatementDate,
  reconciliationRows, sameBankAccount, splitRows, statementFromAddress, statementHref, statementProblem, statementRequest, unmatchLine, type BookEntry, type StatementDetail, type StatementForm, type StatementLine,
} from './bank-reconciliation';

const form = (over: Partial<StatementForm> = {}): StatementForm => ({
  ...newStatementForm('2026-12-15', '100'),
  closingBalance: '585',
  lines: [
    { date: '2026-12-03', description: 'Cedar Shop', reference: 'R-1', amount: '500' },
    { date: '2026-12-10', description: 'Charges', reference: '', amount: '(15)' },
  ],
  ...over,
});

describe('reading amounts and dates as banks write them', () => {
  it('reads signed amounts, brackets for money out', () => {
    expect(parseSigned('1,250.5')).toBe(BigInt(12505000));
    expect(parseSigned('-15')).toBe(BigInt(-150000));
    expect(parseSigned('(15.00)')).toBe(BigInt(-150000));
    expect(parseSigned('+7')).toBe(BigInt(70000));
    for (const bad of ['', '-', 'ten', '1.23456', '()']) expect(parseSigned(bad)).toBeNull();
  });

  it('reads ISO and day-first dates, and refuses impossible ones', () => {
    expect(parseStatementDate('2026-12-05')).toBe('2026-12-05');
    expect(parseStatementDate('5/12/2026')).toBe('2026-12-05');
    expect(parseStatementDate('05.12.2026')).toBe('2026-12-05');
    expect(parseStatementDate('31/02/2026')).toBeNull();
    expect(parseStatementDate('Dec 5')).toBeNull();
  });

  it('takes pasted rows, skipping a header and reporting rows that are not lines', () => {
    const rows = splitRows([
      'Date,Description,Reference,Amount',
      '2026-12-03,Cedar Shop,R-1,500',
      '04/12/2026;Olive Supply;CHQ 7;-120',
      '2026-12-05\tCash deposit\t\t200',
      'total,,,565',
      '2026-12-06,"Fee, monthly",(15)',
    ].join('\n'));
    const pasted = linesFromColumns(rows, guessColumns(rows));
    expect(pasted.lines).toEqual([
      { date: '2026-12-03', description: 'Cedar Shop', reference: 'R-1', amount: '500' },
      { date: '2026-12-04', description: 'Olive Supply', reference: 'CHQ 7', amount: '-120' },
      { date: '2026-12-05', description: 'Cash deposit', reference: '', amount: '200' },
      { date: '2026-12-06', description: 'Fee, monthly', reference: '', amount: '(15)' },
    ]);
    expect(pasted.bad).toEqual([5]);
  });
});

describe('the statement form', () => {
  it('checks the lines lead from the opening balance to the closing one', () => {
    expect(expectedClosing(form())).toBe(BigInt(5850000));
    expect(statementProblem(form())).toBeNull();
    expect(statementProblem(form({ closingBalance: '600' }))).toBe('balance');
    expect(statementProblem(form({ statementDate: '' }))).toBe('date');
    expect(statementProblem(form({ openingBalance: 'x' }))).toBe('opening');
    expect(statementProblem(form({ lines: [] }))).toBe('noLines');
    expect(statementProblem(form({ lines: [{ date: '', description: '', reference: '', amount: '1' }] }))).toBe('lineDate');
    expect(statementProblem(form({ lines: [{ date: '2026-12-01', description: '', reference: '', amount: '0' }] }))).toBe('lineAmount');
    expect(statementProblem(form({ lines: [{ date: '2026-12-16', description: '', reference: '', amount: '485' }] }))).toBe('lineAfter');
  });

  it('sends signed decimal strings and leaves out what was not typed', () => {
    expect(statementRequest(form({ reference: ' DEC ' }), 'acc', 'k', 'CSV')).toEqual({
      cashAccountId: 'acc', statementDate: '2026-12-15', openingBalance: '100', closingBalance: '585', reference: 'DEC',
      lines: [
        { date: '2026-12-03', amount: '500', description: 'Cedar Shop', reference: 'R-1' },
        { date: '2026-12-10', amount: '-15', description: 'Charges' },
      ],
      importFormat: 'CSV', idempotencyKey: 'k',
    });
  });
});

describe('matching', () => {
  const entry = (kind: BookEntry['kind'], id: string, amount: string): BookEntry => ({ kind, id, number: id, date: '2026-12-01', amount, partyName: 'P', reference: null });
  const line: StatementLine = { id: 'l1', lineNumber: 1, date: '2026-12-02', description: null, reference: null, amount: '-120.0000', status: 'UNMATCHED', match: null, suggestion: null };

  it('offers only entries of exactly the line amount, and names transfers as transfers', () => {
    const book = [entry('payment', 'p1', '-120.0000'), entry('receipt', 'r1', '120.0000'), entry('transfer_out', 't1', '-120.0000')];
    expect(matchesFor(line, book).map((e) => e.id)).toEqual(['p1', 't1']);
    expect(matchKind(book[2]!)).toBe('transfer');
    expect(matchKind(book[0]!)).toBe('payment');
    expect(matchKind(entry('bank_out', 'b1', '-5'))).toBe('bank');
    expect(bookedFromLine(entry('bank_in', 'b2', '5'))).toBe(true);
    expect(bookedFromLine(book[2]!)).toBe(false);
  });

  it('calls the statement and match routes', async () => {
    const fetcher = vi.fn()
      .mockResolvedValueOnce(new Response(JSON.stringify({ id: 's1' }), { status: 201 }))
      .mockResolvedValueOnce(new Response(JSON.stringify({ id: 'l1', status: 'MATCHED' }), { status: 200 }))
      .mockResolvedValueOnce(new Response(JSON.stringify({ code: 'match_amount_differs', error: 'x', details: {} }), { status: 400 }));
    expect((await createStatement('t', 'e1', statementRequest(form(), 'acc', 'k'), fetcher)).id).toBe('s1');
    await matchLine('t', 'e1', 'l1', entry('transfer_in', 't9', '5'), fetcher);
    expect(fetcher.mock.calls[1]![0]).toBe('/api/v1/entities/e1/bank-statement-lines/l1/match');
    expect(JSON.parse(fetcher.mock.calls[1]![1].body)).toEqual({ kind: 'transfer', id: 't9' });
    await expect(unmatchLine('t', 'e1', 'l1', fetcher)).rejects.toMatchObject({ code: 'match_amount_differs' });
    expect(fetcher.mock.calls[2]![1].method).toBe('DELETE');
  });

  it('takes all suggestions with one call on the statement', async () => {
    const fetcher = vi.fn().mockResolvedValueOnce(new Response(JSON.stringify({ matched: 2, lines: [] }), { status: 200 }));
    expect((await matchSuggested('t', 'e1', 's 1', fetcher)).matched).toBe(2);
    expect(fetcher.mock.calls[0]![0]).toBe('/api/v1/entities/e1/bank-statements/s%201/match-suggested');
    expect(fetcher.mock.calls[0]![1].method).toBe('POST');
  });
});

describe('booking a line', () => {
  it('posts the account, and the rate only when one was stated', async () => {
    const fetcher = vi.fn().mockResolvedValue(new Response(JSON.stringify({ id: 'x', number: 'BNK-1', journalId: 'j' }), { status: 201 }));
    expect((await bookLine('t', 'e1', 'l 1', { accountId: 'a6100', description: 'Charges' }, fetcher)).number).toBe('BNK-1');
    expect(fetcher.mock.calls[0]![0]).toBe('/api/v1/entities/e1/bank-statement-lines/l%201/book');
    expect(JSON.parse(fetcher.mock.calls[0]![1].body)).toEqual({ accountId: 'a6100', description: 'Charges' });
  });
});

describe('the reconciliation', () => {
  const detail = (over: Partial<StatementDetail> = {}): StatementDetail => ({
    id: 's1', cashAccount: { id: 'c1', code: 'BANK', name: 'Bank', currency: 'USD' }, statementDate: '2026-12-15',
    openingBalance: '0.0000', closingBalance: '565.0000', reference: null, previous: null, openingDiffers: false, lines: [], unmatchedBook: [],
    totals: { unmatchedLines: '-15.0000', unmatchedBook: '80.0000' },
    ledger: { accountCode: '1120', accountName: 'Bank', balance: '660.0000', sharedWith: 0 },
    reconciliation: { adjustedBank: '660.0000', difference: '0.0000', reconciled: true },
    ...over,
  });

  it('turns the sign of what only the statement shows, so the column adds up', () => {
    expect(reconciliationRows(detail()).map((r) => [r.key, r.amount, r.total ?? false])).toEqual([
      ['bank', '565.0000', false], ['lines', '15.0000', false], ['book', '80.0000', false],
      ['adjusted', '660.0000', true], ['ledger', '660.0000', false], ['difference', '0.0000', true],
    ]);
    expect(reconciliationRows(detail({ ledger: null, reconciliation: null }))).toEqual([]);
  });

  it('turns signs without making a negative zero', () => {
    expect(negate('0.0000')).toBe('0.0000');
    expect(negate('-0.0000')).toBe('0.0000');
    expect(negate('12.5000')).toBe('-12.5000');
    expect(negate('-2500.0000')).toBe('2500.0000');
  });
});

describe('reading a bank\'s CSV file', () => {
  it('reads money out and money in from two columns and leaves the running balance alone', () => {
    const rows = splitRows([
      '\uFEFFTransaction Date,Value Date,Details,Cheque No,Debit,Credit,Balance',
      '01/12/2026,01/12/2026,Opening,,,,1000.00',
      '03/12/2026,03/12/2026,Cedar Shop transfer,,,"1,500.00",2500.00',
      '04/12/2026,05/12/2026,Cheque paid,000123,750.00,,1750.00',
      '05/12/2026,05/12/2026,Charges,,(2.50),,1747.50',
    ].join('\r\n'));
    const map = guessColumns(rows);
    expect(map).toEqual({ header: true, date: 0, description: 2, reference: 3, amount: null, debit: 4, credit: 5 });
    expect(linesFromColumns(rows, map)).toEqual({
      lines: [
        { date: '2026-12-03', description: 'Cedar Shop transfer', reference: '', amount: '1500' },
        { date: '2026-12-04', description: 'Cheque paid', reference: '000123', amount: '-750' },
        { date: '2026-12-05', description: 'Charges', reference: '', amount: '-2.5' },
      ],
      // The opening row moves no money.
      bad: [2],
    });
  });

  it('knows Arabic headers, and an amount column that is not the last', () => {
    const rows = splitRows(['التاريخ;المبلغ;البيان;المرجع;الرصيد', '2026-12-03;500;تحويل;TRF-1;500', '2026-12-04;-120;شيك;CHQ 7;380'].join('\n'));
    const map = guessColumns(rows);
    expect(map).toMatchObject({ header: true, date: 0, amount: 1, description: 2, reference: 3, debit: null, credit: null });
    expect(linesFromColumns(rows, map).lines).toEqual([
      { date: '2026-12-03', description: 'تحويل', reference: 'TRF-1', amount: '500' },
      { date: '2026-12-04', description: 'شيك', reference: 'CHQ 7', amount: '-120' },
    ]);
  });

  it('falls back to date first and the amount last when the header names nothing it knows', () => {
    const rows = splitRows('When,What,How much\n2026-12-03,Fee,-5');
    expect(guessColumns(rows)).toEqual({ header: true, date: 0, description: 1, reference: null, amount: 'last', debit: null, credit: null });
    expect(linesFromColumns(rows, guessColumns(rows)).lines).toEqual([{ date: '2026-12-03', description: 'Fee', reference: '', amount: '-5' }]);
    // The user can choose the columns: here the amount from the second column.
    expect(linesFromColumns(splitRows('2026-12-03,7,x'), { header: false, date: 0, description: 2, reference: null, amount: 1, debit: null, credit: null }).lines)
      .toEqual([{ date: '2026-12-03', description: 'x', reference: '', amount: '7' }]);
  });
});

describe('statement addresses', () => {
  const account = '11111111-1111-4111-8111-111111111111';
  const statement = '22222222-2222-4222-8222-222222222222';
  it('opens one statement of one account and reads it back', () => {
    const href = statementHref(account, statement);
    expect(href).toBe(`/cash/bank?account=${account}&statement=${statement}`);
    expect(statementFromAddress(href.slice(href.indexOf('?')))).toEqual({ accountId: account, statementId: statement });
  });
  it('ignores an address without both ids', () => {
    expect(statementFromAddress('')).toBeNull();
    expect(statementFromAddress(`?account=${account}`)).toBeNull();
    expect(statementFromAddress(`?account=${account}&statement=x'1`)).toBeNull();
  });
});

describe('openingGap', () => {
  const summary = (id: string, statementDate: string, closingBalance: string) => ({
    id, statementDate, openingBalance: '0', closingBalance, reference: null, lineCount: 0, matchedCount: 0,
    cashAccount: { id: 'a', code: 'BANK', name: 'Bank', currency: 'USD' }, createdAt: '2026-12-01T00:00:00Z',
  });
  const list = [summary('nov', '2026-11-30', '1500.00'), summary('oct', '2026-10-31', '900')];

  it('names the statement before the date when the opening balance differs from its closing', () => {
    expect(openingGap(list, '2026-12-31', '1400')?.id).toBe('nov');
    expect(openingGap(list, '2026-11-15', '1000')?.id).toBe('oct');
    expect(openingGap(list, '2026-11-30', '1')?.id).toBe('nov');
  });

  it('is quiet when the balances agree, nothing came before, or the amount is not a number yet', () => {
    expect(openingGap(list, '2026-12-31', '1,500')).toBeNull();
    expect(openingGap(list, '2026-12-31', '1500.00')).toBeNull();
    expect(openingGap(list, '2026-09-30', '5')).toBeNull();
    expect(openingGap(list, '2026-12-31', '')).toBeNull();
    expect(openingGap(null, '2026-12-31', '5')).toBeNull();
  });
});

describe('repeatedLines', () => {
  const statement = { id: 's1', statementDate: '2026-11-30', reference: 'NOV' };
  const known = [
    { date: '2026-11-28', description: 'Card fee', reference: null, amount: '-7.0000', statement },
    { date: '2026-11-29', description: 'Transfer', reference: 'TRF-9', amount: '500.0000', statement },
  ];
  const line = (date: string, amount: string, reference = '', description = '') => ({ date, amount, reference, description });

  it('flags lines an earlier statement holds: same day and amount, and same reference or (with none) description', () => {
    expect(repeatedLines([
      line('2026-11-28', '-7', '', ' card  FEE'),
      line('2026-11-29', '500', 'trf-9', 'other words'),
      line('2026-11-29', '500', 'TRF-10'),
      line('2026-11-28', '-7', 'X1', 'Card fee'),
      line('2026-11-28', '7', '', 'Card fee'),
      line('2026-11-30', '-7', '', 'Card fee'),
      line('', '', ''),
    ], known)).toEqual([{ line: 1, statement }, { line: 2, statement }]);
    expect(repeatedLines([line('2026-11-28', '-7', '', 'Card fee')], [])).toEqual([]);
  });

  it('spans the dated lines, and asks the server for the lines in that span', async () => {
    expect(lineSpan([line('2026-11-29', '1'), line('', '2'), line('2026-11-02', '3')])).toEqual({ from: '2026-11-02', to: '2026-11-29' });
    expect(lineSpan([line('', '1')])).toBeNull();
    const fetcher = vi.fn(async (..._args: Parameters<typeof fetch>) => new Response(JSON.stringify({ lines: known }), { status: 200 }));
    expect(await listKnownLines('tok', 'e1', 'a1', '2026-11-02', '2026-11-29', fetcher)).toEqual(known);
    expect(fetcher.mock.calls[0]![0]).toBe('/api/v1/entities/e1/bank-statement-lines?cashAccountId=a1&from=2026-11-02&to=2026-11-29');
  });
});

describe('pastBookingFor', () => {
  const bookings = [
    { description: 'Bank charges 11/2026', direction: 'OUT' as const, accountId: 'fees-new', date: '2026-11-30' },
    { description: 'BANK CHARGES', direction: 'OUT' as const, accountId: 'fees-old', date: '2026-10-31' },
    { description: 'Bank charges', direction: 'IN' as const, accountId: 'refund', date: '2026-10-15' },
    { description: 'Cheque 000123', direction: 'OUT' as const, accountId: 'cheques', date: '2026-10-01' },
  ];

  it('offers the latest account a line with the same words, and money going the same way, went to', () => {
    expect(pastBookingFor({ description: 'Bank charges 12/2026', amount: '-2500.0000' }, bookings)?.accountId).toBe('fees-new');
    expect(pastBookingFor({ description: 'bank  charges', amount: '3' }, bookings)?.accountId).toBe('refund');
    expect(pastBookingFor({ description: 'Cheque 000999', amount: '-1' }, bookings)?.accountId).toBe('cheques');
  });

  it('offers nothing for other words, a line of numbers only, or no description', async () => {
    expect(pastBookingFor({ description: 'Card fee', amount: '-1' }, bookings)).toBeNull();
    expect(pastBookingFor({ description: '000123', amount: '-1' }, bookings)).toBeNull();
    expect(pastBookingFor({ description: null, amount: '-1' }, bookings)).toBeNull();
    const fetcher = vi.fn(async (..._args: Parameters<typeof fetch>) => new Response(JSON.stringify({ bookings }), { status: 200 }));
    expect(await listPastBookings('tok', 'e1', fetcher)).toEqual(bookings);
    expect(fetcher.mock.calls[0]![0]).toBe('/api/v1/entities/e1/bank-bookings');
  });
});

describe('sameBankAccount', () => {
  const iban = 'LB62 0999 0000 0001 0019 0122 9114';
  it('matches the IBAN however the bank writes the account', () => {
    expect(sameBankAccount('LB62099900000001001901229114', iban)).toBe(true);
    expect(sameBankAccount('0001001901229114', iban)).toBe(true);
    expect(sameBankAccount('BANKLBBE/0001001901229114', iban)).toBe(true);
  });
  it('says when the file is for another account, and nothing when either is unknown', () => {
    expect(sameBankAccount('LB62099900000001001901229999', iban)).toBe(false);
    expect(sameBankAccount('', iban)).toBeNull();
    expect(sameBankAccount('0001001901229114', null)).toBeNull();
  });
});
