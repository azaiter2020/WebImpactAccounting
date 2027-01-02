import { describe, expect, it, vi } from 'vitest';
import type { CashAccount } from './ar-ap';
import { movementIn, movementParty } from './ar-ap';
import { matchKind, type BookEntry } from './bank-reconciliation';
import { translate } from './i18n';
import { addedTotal } from './statements';
import { createRefund, listRefunds, newRefundForm, refundAccounts, refundProblem, refundRequest, type RefundSource } from './refunds';

const receipt: RefundSource = { type: 'SETTLEMENT', id: 'r1', number: 'R-1', date: '2026-12-05', currency: 'EUR', available: '50.0000' };
const account = (id: string, currency: string, isActive = true): CashAccount => ({ id, code: id.toUpperCase(), name: id, accountType: 'BANK', currency, isActive });
const accounts = [account('eur', 'EUR'), account('usd', 'USD'), account('old', 'EUR', false)];

describe('refunding what is left on an account', () => {
  it('offers only active accounts in the credit\'s currency, picked when only one fits', () => {
    expect(refundAccounts(receipt, accounts).map((a) => a.id)).toEqual(['eur']);
    expect(newRefundForm(receipt, accounts, '2026-12-10')).toEqual({
      cashAccountId: 'eur', refundNumber: '', date: '2026-12-10', amount: '50', rate: { rate: '', rateId: null, recordedRate: null }, reference: '',
    });
    // Not before the credit's own date; no account chosen when two fit.
    expect(newRefundForm(receipt, [...accounts, account('eur2', 'EUR')], '2026-12-01')).toMatchObject({ cashAccountId: '', date: '2026-12-05' });
  });

  it('says what stops it being sent, in either language', () => {
    const form = { ...newRefundForm(receipt, accounts, '2026-12-10'), refundNumber: 'RF-1', rate: { rate: '1.1', rateId: null, recordedRate: null } };
    expect(refundProblem(form, receipt, accounts, 'USD')).toBeNull();
    expect(refundProblem({ ...form, cashAccountId: 'usd' }, receipt, accounts, 'USD')?.text).toBe('Choose a EUR cash or bank account');
    expect(refundProblem({ ...form, refundNumber: ' ' }, receipt, accounts, 'USD')?.text).toBe('Give the refund a number');
    expect(refundProblem({ ...form, refundNumber: ' ' }, receipt, accounts, 'USD', 'en', true)).toBeNull();
    expect(refundProblem({ ...form, date: '2026-12-04' }, receipt, accounts, 'USD')?.text).toBe('R-1 is dated 2026-12-05: it can be refunded from then on');
    expect(refundProblem({ ...form, amount: '0' }, receipt, accounts, 'USD')?.text).toBe('Give an amount above zero');
    expect(refundProblem({ ...form, amount: '50.01' }, receipt, accounts, 'USD')?.text).toBe('R-1 has 50.00 left on the account');
    expect(refundProblem({ ...form, rate: { rate: '', rateId: null, recordedRate: null } }, receipt, accounts, 'USD')?.text).toMatch(/rate/i);
    // In the company's own currency no rate is asked for.
    expect(refundProblem({ ...form, rate: { rate: '', rateId: null, recordedRate: null } }, receipt, accounts, 'EUR')).toBeNull();
    expect(refundProblem({ ...form, refundNumber: '' }, receipt, accounts, 'USD', 'ar')?.text).toBe(translate('ar', 'refund.needNumber'));
  });

  it('sends the source, the account and the stated rate', () => {
    const form = { ...newRefundForm(receipt, accounts, '2026-12-10'), refundNumber: ' RF-1 ', amount: '20.5', rate: { rate: '1.1', rateId: 'x1', recordedRate: '1.1' }, reference: '' };
    expect(refundRequest(form, receipt, 'USD', 'k')).toEqual({
      sourceType: 'SETTLEMENT', sourceId: 'r1', cashAccountId: 'eur', refundNumber: 'RF-1', date: '2026-12-10', amount: '20.5',
      exchangeRate: '1.1', exchangeRateId: 'x1', idempotencyKey: 'k',
    });
    expect(refundRequest({ ...form, reference: 'Cheque 12' }, { ...receipt, type: 'CREDIT_NOTE' }, 'EUR', 'k')).toEqual({
      sourceType: 'CREDIT_NOTE', sourceId: 'r1', cashAccountId: 'eur', refundNumber: 'RF-1', date: '2026-12-10', amount: '20.5', reference: 'Cheque 12', idempotencyKey: 'k',
    });
  });

  it('calls the customer or supplier refunds API and passes its refusals on', async () => {
    const fetcher = vi.fn(async () => new Response(JSON.stringify({ refunds: [{ id: 'f1' }] }), { status: 200 }));
    expect(await listRefunds('t', 'e1', 'ap', 'p1', fetcher as unknown as typeof fetch)).toEqual([{ id: 'f1' }]);
    expect(fetcher).toHaveBeenCalledWith('/api/v1/entities/e1/ap-refunds?sourceId=p1', expect.objectContaining({ headers: { Authorization: 'Bearer t' } }));
    const refusing = vi.fn(async () => new Response(JSON.stringify({ error: 'R-1 has 5.00 left on the account', code: 'refund_exceeds_available', details: { number: 'R-1', available: '5.00' } }), { status: 400 }));
    const body = refundRequest({ ...newRefundForm(receipt, accounts, '2026-12-10'), refundNumber: 'RF-1' }, receipt, 'EUR', 'k');
    await expect(createRefund('t', 'e1', 'ar', body, refusing as unknown as typeof fetch)).rejects.toMatchObject({ code: 'refund_exceeds_available' });
    expect(refusing).toHaveBeenCalledWith('/api/v1/entities/e1/ar-refunds', expect.objectContaining({ method: 'POST' }));
  });
});

describe('refunds through a cash account', () => {
  const t = (key: Parameters<typeof translate>[1], vars?: Record<string, string | number>) => translate('en', key, vars);
  it('counts a supplier\'s refund as money in and a customer\'s as money out, naming who it was with', () => {
    expect([movementIn('refund_in'), movementIn('refund_out'), movementIn('receipt'), movementIn('bank_in'), movementIn('payment')]).toEqual([true, false, true, true, false]);
    expect(movementParty({ kind: 'refund_out', partyName: 'Cedar Shop' }, t)).toBe('Refund to Cedar Shop');
    expect(movementParty({ kind: 'refund_in', partyName: 'Olive Supply' }, t)).toBe('Refund from Olive Supply');
    expect(movementParty({ kind: 'transfer_in', partyName: 'TILL' }, t)).toBe('From TILL');
    expect(movementParty({ kind: 'receipt', partyName: 'Cedar Shop' }, t)).toBe('Cedar Shop');
    expect(movementParty({ kind: 'payroll_out', partyName: 'PAY-1' }, t)).toBe('Salaries paid');
    expect(movementParty({ kind: 'remittance_out', partyName: 'DEDUCTIONS' }, t)).toBe('Payroll deductions paid over');
    expect(movementParty({ kind: 'remittance_out', partyName: 'CONTRIBUTIONS' }, t)).toBe('Employer contributions paid over');
    expect(movementParty({ kind: 'asset_out', partyName: 'Van' }, t)).toBe('Asset bought: Van');
    expect([movementIn('asset_in'), movementIn('asset_out'), movementIn('payroll_out')]).toEqual([true, false, false]);
  });

  it('matches a statement line to a refund as a refund', () => {
    const entry = { kind: 'refund_out', id: 'f1', number: 'RF-1', date: '2026-12-05', amount: '-30.0000', partyName: 'C', reference: null } as BookEntry;
    expect(matchKind(entry)).toBe('refund');
    expect(matchKind({ ...entry, kind: 'refund_in' })).toBe('refund');
    expect(matchKind({ ...entry, kind: 'payroll_out' })).toBe('payroll_out');
  });

  it('adds refunds to the statement\'s invoiced column', () => {
    expect(addedTotal({ invoiced: '100.0000', refunded: '30.0000' })).toBe('130');
    expect(addedTotal({ invoiced: '100.0000' })).toBe('100');
    expect(addedTotal({ invoiced: '100.0000', refunded: '30.0000', bounced: '150.0000' })).toBe('280');
  });
});
