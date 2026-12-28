import { describe, expect, it, vi } from 'vitest';
import { createTransfer, listTransfers, newTransferForm, transferCurrency, transferProblem, transferRequest, type TransferForm } from './cash-transfers';
import type { CashAccount } from './ar-ap';

const account = (id: string, currency: string): CashAccount => ({ id, code: id.toUpperCase(), name: id, accountType: 'BANK', currency, isActive: true });
const accounts = [account('till', 'USD'), account('bank', 'USD'), account('eur', 'EUR'), account('eur2', 'EUR')];
const filled = (over: Partial<TransferForm> = {}): TransferForm => ({
  ...newTransferForm('2026-12-19'), fromAccountId: 'till', toAccountId: 'bank', transferNumber: ' TR-1 ', amount: '1,250.50', ...over,
});

describe('cash transfer form', () => {
  it('names the first thing missing or wrong, in the order the fields appear', () => {
    expect(transferProblem(newTransferForm('2026-12-19'), accounts, 'USD')).toBe('from');
    expect(transferProblem(filled({ toAccountId: '' }), accounts, 'USD')).toBe('to');
    expect(transferProblem(filled({ toAccountId: 'till' }), accounts, 'USD')).toBe('same');
    expect(transferProblem(filled({ toAccountId: 'eur' }), accounts, 'USD')).toBe('currency');
    expect(transferProblem(filled({ transferNumber: '  ' }), accounts, 'USD')).toBe('number');
    expect(transferProblem(filled({ transferNumber: '' }), accounts, 'USD', true)).toBeNull();
    expect(transferProblem(filled({ transferDate: '' }), accounts, 'USD')).toBe('date');
    for (const amount of ['', '0', '-5', '1.23456', 'ten']) expect(transferProblem(filled({ amount }), accounts, 'USD')).toBe('amount');
    expect(transferProblem(filled(), accounts, 'USD')).toBeNull();
  });

  it('asks a foreign-currency transfer for its rate and sends it as stated', () => {
    const eur = filled({ fromAccountId: 'eur', toAccountId: 'eur2' });
    expect(transferCurrency(eur, accounts)).toBe('EUR');
    expect(transferProblem(eur, accounts, 'USD')).toBe('rate');
    const stated = { ...eur, rate: { rate: '1.1', rateId: null, recordedRate: null } };
    expect(transferProblem(stated, accounts, 'USD')).toBeNull();
    expect(transferRequest(stated, accounts, 'USD', 'k1')).toEqual({
      fromAccountId: 'eur', toAccountId: 'eur2', transferNumber: 'TR-1', transferDate: '2026-12-19', amount: '1250.5', exchangeRate: '1.1', idempotencyKey: 'k1',
    });
    expect(transferRequest(filled({ reference: ' DEP-7 ' }), accounts, 'USD', 'k2')).toMatchObject({ reference: 'DEP-7', amount: '1250.5' });
    expect(transferRequest(filled(), accounts, 'USD', 'k3')).not.toHaveProperty('exchangeRate');
  });

  it('posts to and reads from the company transfers', async () => {
    const fetcher = vi.fn()
      .mockResolvedValueOnce(new Response(JSON.stringify({ id: 'x', journalId: 'j', exchangeRate: '1.00000000' }), { status: 201 }))
      .mockResolvedValueOnce(new Response(JSON.stringify({ transfers: [] }), { status: 200 }))
      .mockResolvedValueOnce(new Response(JSON.stringify({ code: 'transfer_number_used', error: 'used', details: { number: 'TR-1' } }), { status: 409 }));
    const body = transferRequest(filled(), accounts, 'USD', 'k');
    expect((await createTransfer('tok', 'e 1', body, fetcher)).journalId).toBe('j');
    expect(await listTransfers('tok', 'e 1', fetcher)).toEqual([]);
    expect(fetcher.mock.calls.map((c) => c[0])).toEqual(['/api/v1/entities/e%201/cash-transfers', '/api/v1/entities/e%201/cash-transfers?limit=20']);
    await expect(createTransfer('tok', 'e 1', body, fetcher)).rejects.toMatchObject({ code: 'transfer_number_used' });
  });
});
