import { describe, expect, it } from 'vitest';
import { conflictRefusal, databaseRefusal, valueTooLargeRefusal } from './database-refusal.js';

describe('conflictRefusal', () => {
  it('tells a duplicate, a record in use and one that does not exist apart', () => {
    const of = (code: string, message: string) => { const r = conflictRefusal({ code, message }); return r && [r.status, r.body.code]; };
    expect(of('23505', 'duplicate key value violates unique constraint "account_code_key"')).toEqual([409, 'already_exists']);
    expect(of('23503', 'update or delete on table "role" violates foreign key constraint "x" on table "role_assignment"')).toEqual([409, 'still_in_use']);
    expect(of('23503', 'insert or update on table "account" violates foreign key constraint "x"')).toEqual([400, 'named_record_missing']);
    expect(of('23502', 'null value in column "x"')).toBeUndefined();
    expect(conflictRefusal(new Error('other'))).toBeUndefined();
  });
});

describe('database refusals', () => {
  it.each([
    ['JAP01', 'Journal line 1: account 6000 is inactive', 'line_account_inactive', { line: '1', account: '6000' }],
    ['JAP01', 'Journal line 2: account 6000 is blocked for posting', 'line_account_blocked', { line: '2', account: '6000' }],
    ['JAP01', 'Journal line 1: account 6000 is open for posting from 2026-01-01, not on 2025-12-31', 'line_account_dates',
      { line: '1', account: '6000', from: '2026-01-01', day: '2025-12-31' }],
    ['JAP01', 'Journal line 3: account 1000 is open for posting from 2026-01-01 to 2026-06-30, not on 2026-07-01', 'line_account_dates_to',
      { line: '3', account: '1000', from: '2026-01-01', to: '2026-06-30', day: '2026-07-01' }],
    ['JAP01', 'Journal line 1: account 1000 takes only LBP, not USD', 'line_account_currency', { line: '1', account: '1000', allowed: 'LBP', currency: 'USD' }],
    ['JPC01', 'The period 2026-11-01 to 2026-11-30 is CLOSED: nothing can be posted to it', 'period_dates_not_open',
      { from: '2026-11-01', to: '2026-11-30', state: 'CLOSED' }],
    ['JPC01', 'The period <NULL> to <NULL> is missing: nothing can be posted to it', 'period_missing', undefined],
    ['JEI01', 'The company Cedar Trading SAL is inactive: reactivate it to change its journals', 'entity_inactive', { company: 'Cedar Trading SAL' }],
    ['JLC01', 'Journal line 2: the cost center is not one of this company\'s', 'line_other_company', { line: '2', record: 'cost_center' }],
    ['JLC01', 'Journal line 1: the account is not one of this company\'s', 'line_other_company', { line: '1', record: 'account' }],
    ['JDI01', 'Journal line 1: profit centre Retail East is inactive', 'line_dimension_inactive', { line: '1', record: 'profit_center', name: 'Retail East' }],
    ['JST01', 'A journal cannot go from POSTED to DRAFT', 'journal_transition', { fromStatus: 'POSTED', toStatus: 'DRAFT' }],
    ['JIM01', 'Journal 0b6c1f0e-1c1a-4a8e-9f00-000000000001 is POSTED: its lines cannot be changed; reverse it instead', 'journal_posted_lines', undefined],
    ['JIM01', 'Journal 0b6c1f0e-1c1a-4a8e-9f00-000000000001 is REVERSED: its date, period, currency, rate and company cannot be changed; reverse it instead', 'journal_posted_figures', undefined],
    ['JIM02', 'Invoice INV-0007 is posted: it cannot be changed or deleted; issue a credit note instead', 'invoice_posted', { invoice: 'INV-0007' }],
    ['JIM03', 'Receipt R-0012 is posted: it cannot be changed', 'receipt_posted', { receipt: 'R-0012' }],
    ['JIM03', 'Payment P-0003 is posted: it cannot be changed', 'payment_posted', { payment: 'P-0003' }],
    ['JIM04', 'Credit note CN-0004 is posted: it cannot be changed', 'credit_note_posted_fixed', { number: 'CN-0004' }],
    ['JIM04', 'Cash transaction TR-0009 is posted: it cannot be changed', 'cash_transaction_posted', { number: 'TR-0009' }],
    ['JIM04', 'Stock movement SM-002 is posted: it cannot be changed', 'stock_movement_posted', { number: 'SM-002' }],
    ['JIM04', 'Depreciation run 2026-11-30 is posted: it cannot be changed', 'depreciation_run_posted', { date: '2026-11-30' }],
    ['JIM04', 'Payroll run PR-12 is posted: it cannot be changed', 'payroll_run_posted', { number: 'PR-12' }],
    ['JIM04', 'Expense claim EC-00003 is posted: it cannot be changed', 'expense_claim_posted', { number: 'EC-00003' }],
    ['JIM04', 'Production order MO-00001 is posted: it cannot be changed', 'production_order_posted', { number: 'MO-00001' }],
    ['JIM04', 'Fixed asset FA-0007 is posted: it cannot be changed', 'fixed_asset_posted', { number: 'FA-0007' }],
    ['JIM04', 'Recurring journal occurrence 2026-11-30 is posted: it cannot be changed', 'recurring_occurrence_posted', { date: '2026-11-30' }],
    ['JBL01', 'Journal JE-0042 does not balance: debits 110.0000 and credits 100.0000 in the functional currency', 'journal_posted_unbalanced',
      { journal: 'JE-0042', debits: '110.0000', credits: '100.0000' }],
    ['SOD01', 'Segregation of duties: a journal cannot be approved by the user who created or submitted it', 'sod_own_journal', undefined],
    ['SOD01', 'Segregation of duties: a journal cannot be approved by the user who last edited it', 'sod_edited_journal', undefined],
    ['SOD01', 'Segregation of duties: a journal approval must name the approver', 'sod_approver_missing', undefined],
    ['SOD01', 'Segregation of duties: an invoice cannot be approved by the user who created it', 'sod_own_invoice', undefined],
    ['SOD01', 'Segregation of duties: an invoice cannot be approved by the user who last edited it', 'sod_edited_invoice', undefined],
    ['SOD01', 'Segregation of duties: a reopen request cannot be approved by the user who made it', 'sod_own_reopen', undefined],
  ] as const)('%s: %s', (sqlState, message, code, details) => {
    expect(databaseRefusal(sqlState, message)).toEqual({ error: message, code, ...(details ? { details } : {}) });
  });

  it('passes on a message it does not know, or one under another SQLSTATE, as it is', () => {
    expect(databaseRefusal('JAP01', 'Something new')).toEqual({ error: 'Something new' });
    expect(databaseRefusal('JPC01', 'Journal line 1: account 6000 is inactive')).toEqual({ error: 'Journal line 1: account 6000 is inactive' });
  });
});

describe('values too large for their column', () => {
  const pg = (code: string, message: string) => Object.assign(new Error(message), { code });

  it('words text too long for a varchar with its limit', () => {
    expect(valueTooLargeRefusal(pg('22001', 'value too long for type character varying(255)'))).toEqual({
      error: 'A text is longer than its field allows (at most 255 characters)', code: 'text_too_long', details: { maximum: 255 },
    });
    expect(valueTooLargeRefusal(pg('22001', 'value too long'))).toMatchObject({ code: 'text_too_long' });
  });

  it('words a number out of range', () => {
    expect(valueTooLargeRefusal(pg('22003', 'numeric field overflow'))).toMatchObject({ code: 'number_out_of_range' });
    expect(valueTooLargeRefusal(pg('22003', 'integer out of range'))).toMatchObject({ code: 'number_out_of_range' });
  });

  it('leaves other errors alone', () => {
    expect(valueTooLargeRefusal(pg('23505', 'duplicate key'))).toBeUndefined();
    expect(valueTooLargeRefusal(new Error('boom'))).toBeUndefined();
    expect(valueTooLargeRefusal(null)).toBeUndefined();
  });
});
