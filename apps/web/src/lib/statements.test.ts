import { describe, expect, it, vi } from 'vitest';
import { defaultRange, downloadStatementPdf, emailStatement, getPartyStatement, listStatementEmails, statementEmailState, type StatementEmail, isZeroAmount, rangeProblem, readStatementQuery, statementHref } from './statements';

describe('statement range', () => {
  it('defaults to the month so far', () => {
    expect(defaultRange('2026-12-15')).toEqual({ from: '2026-12-01', to: '2026-12-15' });
  });

  it('wants two real dates, the first not after the last', () => {
    expect(rangeProblem({ from: '2026-12-01', to: '2026-12-31' })).toBeNull();
    expect(rangeProblem({ from: '2026-12-31', to: '2026-12-31' })).toBeNull();
    expect(rangeProblem({ from: '', to: '2026-12-31' })).toBe('stmt.badDates');
    expect(rangeProblem({ from: '2026-12-31', to: '2026-12-01' })).toBe('stmt.backwards');
  });

  it('round-trips through the page address', () => {
    const href = statementHref('ar', 'c 1', { from: '2026-11-01', to: '2026-11-30', currency: 'USD' });
    expect(href).toBe('/ar/statement?party=c+1&from=2026-11-01&to=2026-11-30&currency=USD');
    expect(readStatementQuery(href.slice(href.indexOf('?')), '2026-12-15'))
      .toEqual({ partyId: 'c 1', range: { from: '2026-11-01', to: '2026-11-30', currency: 'USD' } });
    expect(readStatementQuery(statementHref('ap', 'c1').slice(13), '2026-12-15'))
      .toEqual({ partyId: 'c1', range: { from: '2026-12-01', to: '2026-12-15', currency: undefined } });
    expect(readStatementQuery('', '2026-12-15').partyId).toBeNull();
  });

  it('knows a zero amount whatever its decimals', () => {
    expect(['0', '0.0000', '-0.00', '.0'].every(isZeroAmount)).toBe(true);
    expect(['0.0001', '10', '-5.00'].some(isZeroAmount)).toBe(false);
  });
});

describe('getPartyStatement', () => {
  it('asks for the range and currency, and passes on the refusal', async () => {
    const fetcher = vi.fn()
      .mockResolvedValueOnce(new Response(JSON.stringify({ closingBalance: '1.0000' }), { status: 200 }))
      .mockResolvedValueOnce(new Response(JSON.stringify({ error: 'The statement must start on or before its last day' }), { status: 400 }));
    const body = await getPartyStatement('tok', 'e1', 'ar', 'c1', { from: '2026-12-01', to: '2026-12-31', currency: 'EUR' }, fetcher);
    expect(body.closingBalance).toBe('1.0000');
    expect(fetcher.mock.calls[0]![0]).toBe('/api/v1/entities/e1/customers/c1/statement?from=2026-12-01&to=2026-12-31&currency=EUR');
    expect(fetcher.mock.calls[0]![1].headers).toEqual({ Authorization: 'Bearer tok' });
    await expect(getPartyStatement('tok', 'e1', 'ap', 'c1', { from: '2026-12-31', to: '2026-12-01' }, fetcher))
      .rejects.toThrow('The statement must start on or before its last day');
    expect(fetcher.mock.calls[1]![0]).toBe('/api/v1/entities/e1/suppliers/c1/statement?from=2026-12-31&to=2026-12-01');
  });
});

describe('emailing a statement', () => {
  const shown = { from: '2026-12-01', to: '2026-12-31', currency: 'USD', party: { id: 'c', code: 'C1', name: 'Acme', nameAr: null, taxId: null, email: 'a@example.test', phone: null } };
  const sent = (over: Partial<StatementEmail>): StatementEmail => ({
    id: 'e', from: '2026-12-01', to: '2026-12-31', currency: 'USD', closingBalance: '10.0000', language: 'en', emailedTo: 'a@example.test',
    emailedAt: '2026-12-20T09:00:00Z', emailedBy: { id: 'u', name: 'Clerk' }, status: 'PENDING', ...over,
  });

  it('can be sent to a customer with an address, unless the same statement is waiting to go', () => {
    expect(statementEmailState(shown, [])).toBe('ready');
    expect(statementEmailState({ ...shown, party: { ...shown.party, email: ' ' } }, [])).toBe('noAddress');
    expect(statementEmailState(shown, [sent({})])).toBe('pending');
    expect(statementEmailState(shown, [sent({ status: 'SENT' }), sent({ from: '2026-11-01' }), sent({ currency: 'EUR' })])).toBe('ready');
  });

  it('posts the period and currency shown, and lists what was sent', async () => {
    const fetcher = vi.fn(async (_url: string, init?: { method?: string }) =>
      new Response(JSON.stringify(init?.method === 'POST' ? sent({}) : { emails: [sent({ status: 'SENT' })] }), { status: init?.method === 'POST' ? 201 : 200 }));
    const email = await emailStatement('tok', 'e 1', 'c/1', shown, 'ar', fetcher as unknown as typeof fetch);
    expect(email.status).toBe('PENDING');
    const [url, init] = fetcher.mock.calls[0] as unknown as [string, { method: string; body: string }];
    expect(url).toBe('/api/v1/entities/e%201/customers/c%2F1/statement/emails');
    expect(JSON.parse(init.body)).toEqual({ from: '2026-12-01', to: '2026-12-31', currency: 'USD', language: 'ar' });
    expect((await listStatementEmails('tok', 'e 1', 'c/1', fetcher as unknown as typeof fetch))[0]?.status).toBe('SENT');
  });

  it('fetches the statement PDF the API prints for the period and currency shown', async () => {
    const fetcher = vi.fn(async () => new Response('%PDF-1.4', { status: 200 }));
    const pdf = await downloadStatementPdf('tok', 'e 1', 'c/1', { from: '2026-12-01', to: '2026-12-31', currency: 'USD' }, 'ar', fetcher as unknown as typeof fetch);
    expect(await pdf.text()).toBe('%PDF-1.4');
    expect((fetcher.mock.calls[0] as unknown as [string])[0]).toBe('/api/v1/entities/e%201/customers/c%2F1/statement/pdf?from=2026-12-01&to=2026-12-31&currency=USD&language=ar');
    const refused = vi.fn(async () => new Response(JSON.stringify({ error: 'no browser', code: 'pdf_unavailable' }), { status: 503 }));
    await expect(downloadStatementPdf('tok', 'e', 'c', { from: '2026-12-01', to: '2026-12-31', currency: 'USD' }, 'en', refused as unknown as typeof fetch)).rejects.toMatchObject({ code: 'pdf_unavailable' });
    const supplier = vi.fn(async () => new Response('%PDF-1.4', { status: 200 }));
    await downloadStatementPdf('tok', 'e', 's/1', { from: '2026-12-01', to: '2026-12-31', currency: 'USD' }, 'en', supplier as unknown as typeof fetch, 'ap');
    expect((supplier.mock.calls[0] as unknown as [string])[0]).toBe('/api/v1/entities/e/suppliers/s%2F1/statement/pdf?from=2026-12-01&to=2026-12-31&currency=USD&language=en');
  });
});
