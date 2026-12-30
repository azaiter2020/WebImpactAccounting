import { describe, expect, it, vi } from 'vitest';
import { canOpen } from './access';
import { OTHER_APPROVALS, approvesOtherWork, batchSummary, isOwnWork, loadWaitingApprovals, reviewQueue, runBatch, waitingFor, waitingHref, waitingReference } from './approvals';
import type { JournalSummary } from './journals';
import { translate, type Translate } from './i18n';

const journal = (journalNumber: string, status: string, over: Partial<JournalSummary> = {}): JournalSummary => ({
  id: journalNumber, journalNumber, accountingDate: '2026-12-01', documentDate: '2026-12-01', status, source: 'MANUAL', description: '',
  transactionCurrency: 'LBP', exchangeRate: '1.00000000', totalDebitFunc: '1.0000', totalCreditFunc: '1.0000', createdAt: '', createdBy: 'prep', submittedBy: 'prep',
  lastEditedBy: null, submittedAt: '2026-12-09T10:00:00Z', version: 2, ...over,
});
const reviewer = { roles: ['chief_accountant'], permissions: ['accounting.journal.approve', 'accounting.journal.post'] };

describe('reviewQueue', () => {
  it("puts others' submitted journals to approve, approved ones to post, and the user's own aside, oldest first", () => {
    const q = reviewQueue(
      [journal('J3', 'SUBMITTED', { submittedAt: '2026-12-09T12:00:00Z' }), journal('J1', 'SUBMITTED', { submittedAt: '2026-12-08T09:00:00Z' }),
        journal('J2', 'SUBMITTED', { createdBy: 'me' }), journal('J4', 'SUBMITTED', { lastEditedBy: 'prep', editedByIds: ['me', 'prep'] })],
      [journal('J5', 'APPROVED'), journal('J6', 'POSTED')],
      reviewer, 'me',
    );
    expect(q.toApprove.map((j) => j.journalNumber)).toEqual(['J1', 'J3']);
    expect(q.toPost.map((j) => j.journalNumber)).toEqual(['J5']);
    expect(q.mine.map((j) => j.journalNumber)).toEqual(['J2', 'J4']);
  });

  it('leaves out what the user may not do', () => {
    const preparer = { roles: ['general_accountant'], permissions: ['accounting.journal.submit'] };
    const q = reviewQueue([journal('J1', 'SUBMITTED'), journal('J2', 'SUBMITTED', { submittedBy: 'me' })], [journal('J5', 'APPROVED')], preparer, 'me');
    expect(q).toMatchObject({ toApprove: [], toPost: [] });
    expect(q.mine.map((j) => j.journalNumber)).toEqual(['J2']);
  });

  it('knows own work only when the user is known', () => {
    expect(isOwnWork(journal('J1', 'SUBMITTED'), null)).toBe(false);
    expect(isOwnWork(journal('J1', 'SUBMITTED'), 'prep')).toBe(true);
  });
});

describe('waitingFor', () => {
  const now = Date.parse('2026-12-10T12:00:00Z');
  it('says how long in the largest whole unit', () => {
    expect(waitingFor('2026-12-10T11:59:30Z', now)).toBe('just now');
    expect(waitingFor('2026-12-10T11:35:00Z', now)).toBe('25 minutes');
    expect(waitingFor('2026-12-10T09:00:00Z', now)).toBe('3 hours');
    expect(waitingFor('2026-12-08T11:00:00Z', now)).toBe('2 days');
    expect(waitingFor(null, now)).toBe('—');
  });

  it('counts in Arabic with its plural forms', () => {
    expect(waitingFor('2026-12-10T11:59:30Z', now, 'ar')).toBe('الآن');
    expect(waitingFor('2026-12-10T11:00:00Z', now, 'ar')).toBe('ساعة واحدة');
    expect(waitingFor('2026-12-10T10:00:00Z', now, 'ar')).toBe('ساعتان');
    expect(waitingFor('2026-12-10T07:00:00Z', now, 'ar')).toBe('5 ساعات');
    expect(waitingFor('2026-12-09T12:00:00Z', now, 'ar')).toBe('يوم واحد');
    expect(waitingFor('2026-11-25T12:00:00Z', now, 'ar')).toBe('15 يوماً');
    expect(waitingFor('2026-12-10T11:35:00Z', now, 'ar')).toBe('25 دقيقة');
  });
});

describe('runBatch and batchSummary', () => {
  it('runs every journal in turn, keeping going after a failure', async () => {
    const order: string[] = [];
    const results = await runBatch([journal('J1', 'SUBMITTED'), journal('J2', 'SUBMITTED'), journal('J3', 'SUBMITTED')], async (j) => {
      order.push(j.journalNumber);
      if (j.journalNumber === 'J2') throw new Error('Journal changed since you loaded it');
    });
    expect(order).toEqual(['J1', 'J2', 'J3']);
    const en: Translate = (key, vars) => translate('en', key, vars);
    const ar: Translate = (key, vars) => translate('ar', key, vars);
    expect(batchSummary(results, 'approved', en)).toBe('2 journals approved; 1 could not be: J2 (Journal changed since you loaded it).');
    expect(batchSummary(results.slice(0, 1), 'posted', en)).toBe('1 journal posted.');
    expect(batchSummary([results[1]!], 'posted', en)).toBe('No journal posted; 1 could not be: J2 (Journal changed since you loaded it).');
    expect(batchSummary(results, 'approvedPosted', ar)).toBe('الموافقة والترحيل: 2 من القيود؛ وتعذّر ذلك على 1: J2 (Journal changed since you loaded it).');
    expect(batchSummary(results.slice(0, 1), 'rejected', ar)).toBe('الإعادة إلى المُعِدّ: قيد واحد.');
  });

  it('says why each journal failed in the words given', async () => {
    const results = await runBatch([journal('J1', 'SUBMITTED')], async () => { throw new Error('raw'); }, () => 'translated');
    expect(results[0]).toMatchObject({ ok: false, error: 'translated' });
  });
});

describe('other work waiting', () => {
  it('is for those who approve budgets, payroll runs or supplier payment runs, and links each to where it is approved', async () => {
    expect(approvesOtherWork({ roles: [], permissions: ['ap.payment.release'] })).toBe(true);
    expect(approvesOtherWork({ roles: [], permissions: ['accounting.journal.approve'] })).toBe(true); // opening balances
    expect(approvesOtherWork({ roles: [], permissions: ['accounting.journal.post'] })).toBe(false);
    expect(approvesOtherWork({ roles: [], permissions: ['organization.period.reopen_approve_cfo'] })).toBe(true);
    expect(approvesOtherWork(null)).toBe(false);
    // Whoever approves any of it finds the inbox in the menu.
    for (const permission of Object.values(OTHER_APPROVALS).flat()) expect(canOpen('/approvals', { roles: [], permissions: [permission] }), permission).toBe(true);
    expect(canOpen('/approvals', { roles: [], permissions: ['ar.invoice.create'] })).toBe(false);
    expect(waitingHref({ kind: 'budget', id: 'b 1' })).toBe('/phase4?section=budgets&budget=b%201');
    expect(waitingHref({ kind: 'payroll_run', id: 'r1' })).toBe('/phase4?section=payroll&run=r1');
    expect(waitingHref({ kind: 'payment_run', id: 'p1' })).toBe('/ap/payment-runs?id=p1');
    expect(waitingHref({ kind: 'amortization_schedule', id: 's1' })).toBe('/journals/prepayments?id=s1');
    expect(waitingHref({ kind: 'opening_balance', id: 'o1' })).toBe('/journals/opening-balances?id=o1');
    expect(waitingHref({ kind: 'expense_claim', id: 's1' })).toBe('/ap/expense-claims?id=s1');
    expect(waitingHref({ kind: 'employee_advance', id: 's1' })).toBe('/ap/employee-advances?id=s1');
    expect(waitingHref({ kind: 'stock_count', id: 's1' })).toBe('/inventory?count=s1');
    expect(waitingHref({ kind: 'asset_verification', id: 's1' })).toBe('/phase4?section=assets&count=s1');
    expect(waitingHref({ kind: 'employee_leave', id: 'l1' })).toBe('/phase4?section=payroll&leave=l1');
    expect(waitingHref({ kind: 'project_time', id: 'p1', date: '2026-06-01' })).toBe('/phase4?section=projects&time=p1&from=2026-06-01');
    expect(waitingHref({ kind: 'project_time', id: 'p1' })).toBe('/phase4?section=projects&time=p1');
    expect(waitingHref({ kind: 'ap_invoice', id: 'i1' })).toBe('/ap/invoices?id=i1');
    expect(waitingHref({ kind: 'ar_credit_note', id: 'c1', parentId: 'i1' })).toBe('/ar/invoices?id=i1');
    expect(waitingHref({ kind: 'period_reopen', id: 'r1', parentId: 'p1' })).toBe('/periods#period-p1');
    expect(waitingHref({ kind: 'period_reopen', id: 'r1' })).toBe('/periods');
    const en: Translate = (key, vars) => translate('en', key, vars);
    expect(waitingReference({ kind: 'period_reopen', reference: 'November', detail: 'CLOSED > OPEN' }, en)).toBe('November: Closed → Open');
    expect(waitingReference({ kind: 'budget', reference: 'Plan', detail: '2' }, en)).toBe(en('approvals.budgetRef', { name: 'Plan', version: '2' }));
    expect(waitingReference({ kind: 'ar_invoice', reference: 'INV-1', detail: 'Cedar' }, en)).toBe('INV-1');
    const fetcher = vi.fn(async () => new Response(JSON.stringify({ kinds: ['budget'], items: [] }), { status: 200 }));
    expect((await loadWaitingApprovals('tok', 'e1', fetcher)).kinds).toEqual(['budget']);
    expect(fetcher).toHaveBeenCalledWith('/api/v1/entities/e1/approvals/waiting', { headers: { Authorization: 'Bearer tok' }, cache: 'no-store' });
  });
});
