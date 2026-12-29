import { describe, expect, it } from 'vitest';
import { invoiceFunctional, settle, storedRate, type OpenInvoice } from './document-fx.js';

const invoice = (over: Partial<OpenInvoice> = {}): OpenInvoice => ({
  invoiceId: 'inv', amount: '1000', rate: '1.10000000', total: '1000', totalFunc: '1100.0000', paid: '0', settledFunc: '0', ...over,
});

describe('AR/AP functional amounts', () => {
  it('stores a rate with 8 to 16 decimals and refuses one at or below zero', () => {
    expect(storedRate(1.0821)).toEqual({ rate: '1.08210000' });
    expect(storedRate('89500')).toEqual({ rate: '89500.00000000' });
    expect(storedRate('0.0000111731843575')).toEqual({ rate: '0.0000111731843575' });
    expect(storedRate(0)).toEqual({ error: 'The exchange rate must be above zero', code: 'rate_not_positive' });
    expect(storedRate(0.000000001)).toEqual({ error: 'The exchange rate must be above zero', code: 'rate_not_positive' });
  });

  it('values invoice lines at the rate and gives the control line their sum', () => {
    // 3 x 0.3333 at 1.5 = 0.49995 -> 0.5000 each; the total is their sum, not 0.9999 x 1.5 = 1.49985 -> 1.4999.
    expect(invoiceFunctional([{ txn: '0.3333' }, { txn: '0.3333' }, { txn: '0.3333' }], '1.5')).toEqual({
      lines: ['0.5000', '0.5000', '0.5000'], total: '1.5000',
    });
  });

  it('realizes a gain on a receivable settled at a higher rate', () => {
    const s = settle('receivable', '1000', '1.12', [invoice()]);
    expect(s).toEqual({
      cashFunc: '1120.0000',
      allocations: [{ invoiceId: 'inv', amount: '1000', settledFunc: '1100.0000', documentFunc: '1120.0000', realizedFx: '20.0000' }],
      unapplied: null,
      realizedFx: '20.0000',
    });
  });

  it('realizes a loss on a payable paid at a higher rate', () => {
    const s = settle('payable', '1000', '1.12', [invoice()]);
    expect(s.realizedFx).toBe('-20.0000');
    expect(s.allocations[0]).toMatchObject({ settledFunc: '1100.0000', documentFunc: '1120.0000' });
  });

  it('leaves the unallocated part at the receipt rate, and relieves what is left of an invoice it closes', () => {
    // An invoice of 1000 at 1.10003 (1100.0300) already half paid, relieving 550.0150.
    const s = settle('receivable', '700', '1.1', [invoice({ amount: '500', rate: '1.10003', totalFunc: '1100.0300', paid: '500', settledFunc: '550.0150' })]);
    expect(s.cashFunc).toBe('770.0000');
    expect(s.allocations[0]).toEqual({ invoiceId: 'inv', amount: '500', settledFunc: '550.0150', documentFunc: '550.0000', realizedFx: '-0.0150' });
    expect(s.unapplied).toEqual({ txn: '200', func: '220.0000' });
    // Balanced: cash = relieved + realized + unapplied (550.0150 - 0.0150 + 220).
    expect(Number(s.allocations[0]!.settledFunc) + Number(s.realizedFx) + Number(s.unapplied!.func)).toBeCloseTo(Number(s.cashFunc), 4);
  });

  it('balances to the cash line exactly when rounding splits a receipt', () => {
    // 0.00005 x 3 portions: each rounds to 0.0001, but the whole is 0.0002 (0.00015 rounds up to 0.0002).
    const s = settle('receivable', '0.0003', '0.5', [
      invoice({ invoiceId: 'a', amount: '0.0001', rate: '0.5', total: '1', totalFunc: '0.5000' }),
      invoice({ invoiceId: 'b', amount: '0.0001', rate: '0.5', total: '1', totalFunc: '0.5000' }),
    ]);
    const relieved = s.allocations.reduce((sum, a) => sum + Number(a.settledFunc) + Number(a.realizedFx), 0) + Number(s.unapplied?.func ?? 0);
    expect(Number(s.cashFunc)).toBeCloseTo(relieved, 4);
  });

  it('realizes nothing in the entity currency', () => {
    const s = settle('receivable', '250', '1', [invoice({ amount: '250', rate: '1', total: '250', totalFunc: '250.0000' })]);
    expect(s.realizedFx).toBe('0.0000');
    expect(s.allocations[0]!.settledFunc).toBe('250.0000');
  });
});
