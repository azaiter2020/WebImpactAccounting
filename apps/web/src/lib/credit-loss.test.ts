import { describe, expect, it, vi } from 'vitest';
import {
  allowanceAccounts, createWriteOff, creditLossForm, creditLossRequest, expenseAccounts, listCreditLossRuns, runCreditLoss, writeOffAccounts, writeOffForm, writeOffRequest, type CreditLossRun,
} from './credit-loss';

const run: CreditLossRun = {
  id: 'r1', asOfDate: '2026-11-30',
  allowanceAccount: { id: 'a-1190', code: '1190', name: 'Allowance', nameAr: null },
  expenseAccount: { id: 'a-6500', code: '6500', name: 'Credit losses', nameAr: null },
  rates: { current: '1.0000', days1to30: '2.5000', days31to60: '10.0000', days61to90: '20.0000', over90: '50.0000' },
  open: { current: '0', days1to30: '0', days31to60: '0', days61to90: '0', over90: '0' },
  allowance: { current: '0', days1to30: '0', days31to60: '0', days61to90: '0', over90: '0' },
  requiredAllowance: '0.0000', previousAllowance: '0.0000', adjustment: '0.0000',
  note: null, journalId: null, journalNumber: null, createdAt: null, createdBy: null,
};

describe('credit loss allowance form', () => {
  it('starts empty the first time, and from the last run after that', () => {
    expect(creditLossForm('2026-12-31', null)).toEqual({
      asOfDate: '2026-12-31', rates: { current: '', days1to30: '', days31to60: '', days61to90: '', over90: '' },
      allowanceAccountId: '', expenseAccountId: '', note: '',
    });
    expect(creditLossForm('2026-12-31', run)).toMatchObject({
      rates: { current: '1', days1to30: '2.5', days31to60: '10', days61to90: '20', over90: '50' },
      allowanceAccountId: 'a-1190', expenseAccountId: 'a-6500',
    });
  });

  it('needs every rate from 0 to 100 and two different accounts', () => {
    const form = { ...creditLossForm('2026-12-31', run), note: '  history ' };
    expect(creditLossRequest({ ...form, asOfDate: '' }, 'k', true)).toEqual({ problem: 'date' });
    expect(creditLossRequest({ ...form, rates: { ...form.rates, over90: '' } }, 'k', true)).toEqual({ problem: 'rate' });
    expect(creditLossRequest({ ...form, rates: { ...form.rates, over90: '100.5' } }, 'k', true)).toEqual({ problem: 'rate' });
    expect(creditLossRequest({ ...form, allowanceAccountId: '' }, 'k', true)).toEqual({ problem: 'allowance' });
    expect(creditLossRequest({ ...form, expenseAccountId: '' }, 'k', true)).toEqual({ problem: 'expense' });
    expect(creditLossRequest({ ...form, expenseAccountId: 'a-1190' }, 'k', true)).toEqual({ problem: 'same' });
    expect(creditLossRequest(form, 'k', true)).toEqual({ body: {
      asOfDate: '2026-12-31', rates: { current: '1', days1to30: '2.5', days31to60: '10', days61to90: '20', over90: '50' },
      allowanceAccountId: 'a-1190', expenseAccountId: 'a-6500', note: 'history', idempotencyKey: 'k', dryRun: true,
    } });
    expect(creditLossRequest(form, 'k', false)).not.toHaveProperty('body.dryRun');
  });

  it('offers asset accounts that are not control accounts for the allowance, and expense accounts for the loss', () => {
    const accounts = [
      { id: '1', code: '1100', nameEn: 'Receivables', accountType: 'ASSET', isActive: true, isControlAccount: true },
      { id: '2', code: '1190', nameEn: 'Allowance', accountType: 'ASSET', isActive: true, isControlAccount: false },
      { id: '3', code: '1195', nameEn: 'Blocked', accountType: 'ASSET', isActive: true, blockedForPosting: true },
      { id: '4', code: '6500', nameEn: 'Credit losses', accountType: 'EXPENSE', isActive: true },
      { id: '5', code: '4000', nameEn: 'Sales', accountType: 'REVENUE', isActive: true },
    ];
    expect(allowanceAccounts(accounts, '2026-12-31').map((a) => a.code)).toEqual(['1190']);
    expect(allowanceAccounts(accounts, '2026-12-31', '3').map((a) => a.code)).toEqual(['1190', '1195']);
    expect(expenseAccounts(accounts, '2026-12-31').map((a) => a.code)).toEqual(['6500']);
  });

  it('lists runs and posts one', async () => {
    const list = vi.fn(async () => new Response(JSON.stringify({ runs: [run] }), { status: 200 }));
    expect(await listCreditLossRuns('tok', 'e1', list)).toEqual([run]);
    expect(list).toHaveBeenCalledWith('/api/v1/entities/e1/credit-loss-runs', expect.anything());
    const refused = vi.fn(async () => new Response(JSON.stringify({ error: 'x', code: 'credit_loss_run_out_of_order', details: { day: '2026-12-31' } }), { status: 409 }));
    await expect(runCreditLoss('tok', 'e1', { asOfDate: '2026-12-30' }, refused)).rejects.toMatchObject({ code: 'credit_loss_run_out_of_order' });
  });
});

describe('writing off a bad debt', () => {
  const invoice = { invoiceDate: '2026-08-01', open: '500.0000' };

  it('starts at what is open, against the last run\'s allowance', () => {
    expect(writeOffForm('2026-12-31', '500.0000', run)).toEqual({ writeOffDate: '2026-12-31', amount: '500.0000', accountId: 'a-1190', reason: '' });
    expect(writeOffForm('2026-12-31', '500.0000', null).accountId).toBe('');
  });

  it('takes no more than is open, not before the invoice, with an account and a reason', () => {
    const form = { ...writeOffForm('2026-12-31', '500.0000', run), reason: ' insolvent ' };
    expect(writeOffRequest({ ...form, writeOffDate: '2026-07-31' }, invoice, 'k')).toEqual({ problem: 'date' });
    expect(writeOffRequest({ ...form, amount: '0' }, invoice, 'k')).toEqual({ problem: 'amount' });
    expect(writeOffRequest({ ...form, amount: '1,000' }, invoice, 'k')).toEqual({ problem: 'amount' });
    expect(writeOffRequest({ ...form, amount: '500.0001' }, invoice, 'k')).toEqual({ problem: 'tooMuch' });
    expect(writeOffRequest({ ...form, accountId: '' }, invoice, 'k')).toEqual({ problem: 'account' });
    expect(writeOffRequest({ ...form, reason: ' ' }, invoice, 'k')).toEqual({ problem: 'reason' });
    expect(writeOffRequest({ ...form, amount: '120.5' }, invoice, 'k')).toEqual({ body: {
      writeOffDate: '2026-12-31', amount: '120.5', accountId: 'a-1190', reason: 'insolvent', idempotencyKey: 'k',
    } });
  });

  it('offers the allowance and expense accounts, and drafts the write-off', async () => {
    const accounts = [
      { id: '1', code: '1100', nameEn: 'Receivables', accountType: 'ASSET', isActive: true, isControlAccount: true },
      { id: '2', code: '1190', nameEn: 'Allowance', accountType: 'ASSET', isActive: true },
      { id: '4', code: '6500', nameEn: 'Credit losses', accountType: 'EXPENSE', isActive: true },
      { id: '5', code: '4000', nameEn: 'Sales', accountType: 'REVENUE', isActive: true },
    ];
    expect(writeOffAccounts(accounts, '2026-12-31').map((a) => a.code)).toEqual(['1190', '6500']);
    const fetcher = vi.fn(async () => new Response(JSON.stringify({ id: 'c1', creditNumber: 'WO-INV-1', status: 'DRAFT' }), { status: 201 }));
    expect(await createWriteOff('tok', 'e1', 'i1', { amount: '1' }, fetcher)).toMatchObject({ creditNumber: 'WO-INV-1' });
    expect(fetcher).toHaveBeenCalledWith('/api/v1/entities/e1/ar-invoices/i1/write-off', expect.objectContaining({ method: 'POST' }));
  });
});
