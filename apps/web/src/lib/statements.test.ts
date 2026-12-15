import { describe, expect, it, vi } from 'vitest';
import { defaultRange, getCustomerStatement, isZeroAmount, rangeProblem, readStatementQuery, statementHref } from './statements';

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
    const href = statementHref('c 1', { from: '2026-11-01', to: '2026-11-30', currency: 'USD' });
    expect(href).toBe('/ar/statement?customer=c+1&from=2026-11-01&to=2026-11-30&currency=USD');
    expect(readStatementQuery(href.slice(href.indexOf('?')), '2026-12-15'))
      .toEqual({ customerId: 'c 1', range: { from: '2026-11-01', to: '2026-11-30', currency: 'USD' } });
    expect(readStatementQuery(statementHref('c1').slice(13), '2026-12-15'))
      .toEqual({ customerId: 'c1', range: { from: '2026-12-01', to: '2026-12-15', currency: undefined } });
    expect(readStatementQuery('', '2026-12-15').customerId).toBeNull();
  });

  it('knows a zero amount whatever its decimals', () => {
    expect(['0', '0.0000', '-0.00', '.0'].every(isZeroAmount)).toBe(true);
    expect(['0.0001', '10', '-5.00'].some(isZeroAmount)).toBe(false);
  });
});

describe('getCustomerStatement', () => {
  it('asks for the range and currency, and passes on the refusal', async () => {
    const fetcher = vi.fn()
      .mockResolvedValueOnce(new Response(JSON.stringify({ closingBalance: '1.0000' }), { status: 200 }))
      .mockResolvedValueOnce(new Response(JSON.stringify({ error: 'The statement must start on or before its last day' }), { status: 400 }));
    const body = await getCustomerStatement('tok', 'e1', 'c1', { from: '2026-12-01', to: '2026-12-31', currency: 'EUR' }, fetcher);
    expect(body.closingBalance).toBe('1.0000');
    expect(fetcher.mock.calls[0]![0]).toBe('/api/v1/entities/e1/customers/c1/statement?from=2026-12-01&to=2026-12-31&currency=EUR');
    expect(fetcher.mock.calls[0]![1].headers).toEqual({ Authorization: 'Bearer tok' });
    await expect(getCustomerStatement('tok', 'e1', 'c1', { from: '2026-12-31', to: '2026-12-01' }, fetcher))
      .rejects.toThrow('The statement must start on or before its last day');
  });
});
