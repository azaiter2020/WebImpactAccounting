import { describe, expect, it, vi } from 'vitest';
import {
  applicationProblem, applicationRequest, applyCredit, listAvailableCredits, newApplicationForm, type AvailableCredit,
} from './applications';

const receipt: AvailableCredit = { type: 'RECEIPT', id: 'r1', number: 'R-1', date: '2026-12-05', currency: 'USD', rate: '1', available: '50.0000' };
const note: AvailableCredit = { ...receipt, type: 'CREDIT_NOTE', id: 'c1', number: 'CN-1' };
const invoice = { open: '30.0000', invoiceDate: '2026-12-08' };

describe('applying a credit to an invoice', () => {
  it('starts with as much as both allow, not before either document', () => {
    expect(newApplicationForm(receipt, invoice, '2026-12-10')).toEqual({ creditId: 'r1', amount: '30', date: '2026-12-10' });
    expect(newApplicationForm(receipt, { open: '80.0000', invoiceDate: '2026-12-01' }, '2026-12-01')).toEqual({ creditId: 'r1', amount: '50', date: '2026-12-05' });
  });

  it('says what stops it being sent', () => {
    const form = { creditId: 'r1', amount: '20', date: '2026-12-10' };
    expect(applicationProblem(form, receipt, invoice)).toBeNull();
    expect(applicationProblem(form, undefined, invoice)?.key).toBe('apl.needCredit');
    expect(applicationProblem({ ...form, amount: '0' }, receipt, invoice)?.key).toBe('apl.needAmount');
    expect(applicationProblem({ ...form, amount: '51' }, { ...receipt, available: '50.0000' }, { ...invoice, open: '80.0000' }))
      .toEqual({ key: 'err.application_exceeds_available', params: { number: 'R-1', available: '50.00' } });
    expect(applicationProblem({ ...form, amount: '31' }, receipt, invoice)).toEqual({ key: 'apl.overOpen', params: { open: '30.00' } });
    expect(applicationProblem({ ...form, date: '2026-12-07' }, receipt, invoice)).toEqual({ key: 'err.application_too_early', params: { date: '2026-12-08' } });
  });

  it('names the source as the API wants it', () => {
    expect(applicationRequest({ creditId: 'r1', amount: '20.5', date: '2026-12-10' }, receipt, 'i1', 'k')).toEqual({
      sourceType: 'SETTLEMENT', sourceId: 'r1', invoiceId: 'i1', amount: '20.5', date: '2026-12-10', idempotencyKey: 'k',
    });
    expect(applicationRequest({ creditId: 'c1', amount: '1', date: '2026-12-10' }, note, 'i1', 'k').sourceType).toBe('CREDIT_NOTE');
  });

  it('reads the credits and turns a refusal into its code', async () => {
    const ok = vi.fn(async () => new Response(JSON.stringify({ credits: [receipt] }), { status: 200 }));
    expect(await listAvailableCredits('t', 'e', 'ar', 'i 1', ok as unknown as typeof fetch)).toEqual([receipt]);
    expect(ok).toHaveBeenCalledWith('/api/v1/entities/e/ar-applications/available?invoiceId=i%201', expect.anything());
    const refused = vi.fn(async () => new Response(JSON.stringify({ error: 'x', code: 'application_other_currency', details: { currency: 'USD' } }), { status: 400 }));
    await expect(applyCredit('t', 'e', 'ap', applicationRequest({ creditId: 'r1', amount: '1', date: '2026-12-10' }, receipt, 'i', 'k'), refused as unknown as typeof fetch))
      .rejects.toMatchObject({ code: 'application_other_currency', details: { currency: 'USD' } });
  });
});
