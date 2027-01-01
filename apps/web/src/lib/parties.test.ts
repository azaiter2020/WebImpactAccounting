import { describe, expect, it, vi } from 'vitest';
import {
  accountLockReason, assignControlAccount, bankDetailsChanged, createPartyRequest, partiesWithoutAccount, newPartyForm, partyForm, partyFormProblem, holdOf, setPartyHold, updateParty, updatePartyRequest, type PartyRecord,
} from './parties';

describe('customer and supplier holds', () => {
  it('sends the reason only when putting on hold, and reads the refusal', async () => {
    const fetcher = vi.fn()
      .mockResolvedValueOnce(new Response(JSON.stringify({ id: 's1', payment_hold: true }), { status: 200 }))
      .mockResolvedValueOnce(new Response(JSON.stringify({ id: 's1', payment_hold: false }), { status: 200 }))
      .mockResolvedValueOnce(new Response(JSON.stringify({ error: 'Say why', code: 'payment_hold_reason_needed' }), { status: 400 }));
    expect((await setPartyHold('tok', 'e 1', 'ap', 's1', true, 'Disputed', fetcher)).payment_hold).toBe(true);
    expect(fetcher.mock.calls[0]![0]).toBe('/api/v1/entities/e%201/suppliers/s1/payment-hold');
    expect(JSON.parse(String(fetcher.mock.calls[0]![1].body))).toEqual({ hold: true, reason: 'Disputed' });
    await setPartyHold('tok', 'e 1', 'ar', 's1', false, 'ignored', fetcher);
    expect(fetcher.mock.calls[1]![0]).toBe('/api/v1/entities/e%201/customers/s1/sales-hold');
    expect(JSON.parse(String(fetcher.mock.calls[1]![1].body))).toEqual({ hold: false });
    await expect(setPartyHold('tok', 'e 1', 'ap', 's1', true, '', fetcher)).rejects.toMatchObject({ code: 'payment_hold_reason_needed' });
  });

  it('reads the hold of either kind', () => {
    const record = customer({ sales_hold: true, sales_hold_reason: 'Dispute', sales_hold_at: '2026-12-25T10:00:00Z', sales_hold_by_name: 'Rana' });
    expect(holdOf(record, 'ar')).toEqual({ held: true, reason: 'Dispute', at: '2026-12-25T10:00:00Z', by: 'Rana' });
    expect(holdOf(record, 'ap')).toEqual({ held: false, reason: null, at: null, by: null });
  });
});

const customer = (over: Partial<PartyRecord> = {}): PartyRecord => ({
  id: 'c1', code: 'C1', name: 'Acme', name_ar: null, tax_id: 'T-1', email: 'a@acme.test', phone: null, currency: 'EUR',
  payment_term_days: 30, credit_limit: '1000.0000', account_id: 'recv', is_active: true, account_locked: false, ...over,
});

describe('customer and supplier forms', () => {
  it('fills the edit form from the record, without trailing zeros', () => {
    expect(partyForm(customer(), 'ar')).toEqual({
      code: 'C1', name: 'Acme', nameAr: '', taxId: 'T-1', email: 'a@acme.test', phone: '', currency: 'EUR',
      paymentTermDays: '30', extra: '1000', accountId: 'recv', isActive: true,
      bankName: '', bankAccountName: '', bankAccountNumber: '', iban: '', swiftBic: '',
    });
    const { credit_limit: _limit, ...supplier } = customer();
    expect(partyForm({ ...supplier, withholding_tax_rate: '2.5000' }, 'ap').extra).toBe('2.5');
  });

  it('says what stops the form', () => {
    const form = { ...newPartyForm('USD'), code: 'C9', name: 'New', accountId: 'recv' };
    expect(partyFormProblem(form, 'ar', true)).toBeNull();
    expect(partyFormProblem({ ...form, code: ' ' }, 'ar', true)?.text).toBe('Enter the customer code');
    expect(partyFormProblem({ ...form, code: '' }, 'ar', false)).toBeNull();
    expect(partyFormProblem({ ...form, code: ' ' }, 'ar', true, 'en', true)).toBeNull();
    expect(partyFormProblem({ ...form, name: '' }, 'ap', true)?.text).toBe("Enter the supplier's name");
    expect(partyFormProblem({ ...form, email: 'nope' }, 'ar', true)?.text).toBe('Enter a valid email address, or leave it empty');
    expect(partyFormProblem({ ...form, paymentTermDays: '1.5' }, 'ar', true)?.text).toBe('Payment terms are whole days, from 0 to 3650');
    expect(partyFormProblem({ ...form, extra: '-1' }, 'ar', true)?.text).toBe('Credit limit must be a number of at most 4 decimals, zero or more');
    expect(partyFormProblem({ ...form, extra: '100.0001' }, 'ap', true)?.text).toBe('Withholding tax is at most 100%');
    expect(partyFormProblem({ ...form, extra: '100' }, 'ap', true)).toBeNull();
    expect(partyFormProblem({ ...form, accountId: '' }, 'ap', true)?.text).toBe('Choose the payable account');
  });

  it('creates with trimmed fields and the right extra field', () => {
    const form = { ...newPartyForm('USD'), code: ' S1 ', name: ' Parts ', email: ' ', extra: '5', accountId: 'pay' };
    expect(createPartyRequest(form, 'ap')).toEqual({
      code: 'S1', name: 'Parts', nameAr: undefined, taxId: undefined, email: undefined, phone: undefined, currency: 'USD',
      paymentTermDays: 30, withholdingTaxRate: 5, accountId: 'pay',
      bankName: undefined, bankAccountName: undefined, bankAccountNumber: undefined, iban: undefined, swiftBic: undefined,
    });
    // Without the right to set them, neither the credit limit nor the bank details are sent.
    expect(createPartyRequest({ ...form, iban: 'LB62' }, 'ap', false)).not.toHaveProperty('iban');
    expect(createPartyRequest(form, 'ap', false)).toMatchObject({ withholdingTaxRate: 5 });
    expect(createPartyRequest(form, 'ar', false)).not.toHaveProperty('creditLimit');
    expect(createPartyRequest(form, 'ar')).toHaveProperty('creditLimit', 5);
    // Customers have no bank details; a supplier's IBAN and SWIFT go as the API keeps them.
    expect(createPartyRequest({ ...form, iban: 'lb62 0999 0000 0001 0019 0122 9114' }, 'ar')).not.toHaveProperty('iban');
    expect(createPartyRequest({ ...form, iban: 'lb62 0999 0000 0001 0019 0122 9114', swiftBic: 'bltd lb bb', bankName: ' Bank ' }, 'ap'))
      .toMatchObject({ iban: 'LB62099900000001001901229114', swiftBic: 'BLTDLBBB', bankName: 'Bank' });
  });

  it('checks a supplier\'s bank details and sends only those that changed', () => {
    const form = { ...newPartyForm('USD'), code: 'S1', name: 'Parts', accountId: 'pay' };
    expect(partyFormProblem({ ...form, iban: 'GB82 WEST 1234 5698 7654 33' }, 'ap', true)?.text).toBe('The IBAN GB82WEST12345698765433 is mistyped: its check digits do not match');
    expect(partyFormProblem({ ...form, iban: 'LB62 0999' }, 'ap', true)?.text).toBe('The IBAN LB620999 has the wrong length for its country');
    expect(partyFormProblem({ ...form, swiftBic: 'BLTD' }, 'ap', true)?.text).toMatch(/^The SWIFT\/BIC code BLTD must be 8 or 11/);
    expect(partyFormProblem({ ...form, iban: 'GB82 WEST 1234 5698 7654 33' }, 'ar', true)).toBeNull();
    expect(partyFormProblem({ ...form, iban: 'gb82 west 1234 5698 7654 32', swiftBic: 'deutdeff' }, 'ap', true)).toBeNull();

    const { credit_limit: _limit, ...base } = customer();
    const record: PartyRecord = { ...base, withholding_tax_rate: '0.0000', iban: 'GB82WEST12345698765432', bank_name: 'West' };
    const same = { ...partyForm(record, 'ap'), iban: 'gb82 west 1234 5698 7654 32' };
    expect(updatePartyRequest(same, record, 'ap')).toEqual({});
    expect(bankDetailsChanged(same, record)).toBe(false);
    const changed = { ...same, iban: '', bankName: 'East', swiftBic: 'deutdeff' };
    expect(updatePartyRequest(changed, record, 'ap')).toEqual({ iban: null, bankName: 'East', swiftBic: 'DEUTDEFF' });
    expect(bankDetailsChanged(changed, record)).toBe(true);
    expect(bankDetailsChanged(newPartyForm('USD'), null)).toBe(false);
    expect(partyFormProblem({ ...form, iban: 'GB82 WEST 1234 5698 7654 33' }, 'ap', true, 'ar')?.text).toContain('GB82WEST12345698765433');
  });

  it('sends only what changed, clearing emptied fields', () => {
    const record = customer();
    expect(updatePartyRequest(partyForm(record, 'ar'), record, 'ar')).toEqual({});
    const form = { ...partyForm(record, 'ar'), name: ' Acme Ltd ', taxId: '', currency: '', extra: '1000.00', paymentTermDays: '45', isActive: false };
    expect(updatePartyRequest(form, record, 'ar')).toEqual({
      name: 'Acme Ltd', taxId: null, currency: null, paymentTermDays: 45, isActive: false,
    });
    expect(updatePartyRequest({ ...partyForm(record, 'ar'), extra: '1500', accountId: 'other' }, record, 'ar'))
      .toEqual({ creditLimit: 1500, accountId: 'other' });
  });

  it('explains a locked control account', () => {
    expect(accountLockReason(customer(), 'ar')).toBeNull();
    expect(accountLockReason(null, 'ar')).toBeNull();
    expect(accountLockReason(customer({ account_locked: true }), 'ar'))
      .toBe('Acme has posted documents, so their balance is on this receivable account, which stays.');
  });

  it('patches the party and reports the API error', async () => {
    const fetcher = vi.fn().mockResolvedValueOnce(new Response(JSON.stringify(customer({ name: 'Acme Ltd' })), { status: 200 }));
    expect((await updateParty('tok', 'e1', 'ar', 'c1', { name: 'Acme Ltd' }, fetcher)).name).toBe('Acme Ltd');
    expect(fetcher).toHaveBeenCalledWith('/api/v1/entities/e1/customers/c1', expect.objectContaining({
      method: 'PATCH', body: JSON.stringify({ name: 'Acme Ltd' }),
    }));
    fetcher.mockResolvedValueOnce(new Response(JSON.stringify({ error: 'Acme has posted documents' }), { status: 409 }));
    await expect(updateParty('tok', 'e1', 'ar', 'c1', { accountId: 'x' }, fetcher)).rejects.toThrow('Acme has posted documents');
  });

  it('finds the parties without a control account and sets one on them', async () => {
    expect(partiesWithoutAccount([customer(), customer({ id: 'c2', account_id: null })]).map((r) => r.id)).toEqual(['c2']);
    const fetcher = vi.fn()
      .mockResolvedValueOnce(new Response(JSON.stringify({ updated: 2, codes: ['S1', 'S2'], remaining: 0 }), { status: 200 }))
      .mockResolvedValueOnce(new Response(JSON.stringify({ error: 'The payable account 1100 must be a liability account' }), { status: 400 }));
    expect(await assignControlAccount('tok', 'e1', 'ap', 'pay', undefined, fetcher)).toEqual({ updated: 2, codes: ['S1', 'S2'], remaining: 0 });
    expect(fetcher).toHaveBeenLastCalledWith('/api/v1/entities/e1/suppliers/assign-account', expect.objectContaining({
      method: 'POST', body: JSON.stringify({ accountId: 'pay' }),
    }));
    await expect(assignControlAccount('tok', 'e1', 'ap', 'recv', ['s1'], fetcher)).rejects.toThrow('must be a liability account');
  });
});

describe('in Arabic', () => {
  it('explains problems for customers and suppliers in Arabic, and English stays as it was', async () => {
    const lib = await import('./parties');
    const form = { ...lib.newPartyForm('LBP'), code: 'C1', name: 'Acme', accountId: '', paymentTermDays: '30', extra: '0' };
    expect(lib.partyFormProblem(form, 'ar', true, 'ar')?.text).toBe('اختر حساب الذمم المدينة');
    expect(lib.partyFormProblem(form, 'ap', true, 'ar')?.text).toBe('اختر حساب الذمم الدائنة');
    expect(lib.partyFormProblem({ ...form, extra: 'x' }, 'ap', true, 'ar')?.text).toBe('الضريبة المقتطعة (%): رقم صفر أو أكثر بأربع خانات عشرية على الأكثر');
    expect(lib.partyFormProblem(form, 'ar', true)?.text).toBe('Choose the receivable account');
  });
});
