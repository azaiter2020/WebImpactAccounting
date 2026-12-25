import { describe, expect, it } from 'vitest';
import { filtersFromQuery,
  AUDIT_SUBJECTS, actionKind, actionText, actorText, auditQuery, changedFields, dayEnd, dayStart, listAuditEvents, subjectLabel, valueText,
} from './audit';
import { hasMessage } from './api-error';
import { translate, type Translate } from './i18n';

const en: Translate = (key, vars) => translate('en', key, vars);
const ar: Translate = (key, vars) => translate('ar', key, vars);

describe('audit trail', () => {
  it('turns local dates into the instants that bound them', () => {
    expect(new Date(dayStart('2026-12-16')!).getTime()).toBe(new Date('2026-12-16T00:00:00').getTime());
    expect(new Date(dayEnd('2026-12-16')!).getTime()).toBe(new Date('2026-12-16T23:59:59.999').getTime());
    expect(dayStart('16/12/2026')).toBeNull();
    expect(dayEnd('')).toBeNull();
  });

  it('asks only for the filters given', () => {
    expect(auditQuery({ actionKind: '', subjectType: '', result: '', from: '', to: '' })).toBe('limit=50');
    const q = new globalThis.URLSearchParams(auditQuery({ actionKind: 'update', subjectType: 'account', result: 'DENIED', from: '2026-12-01', to: '2026-12-31' }, 'c1'));
    expect(Object.fromEntries(q)).toMatchObject({ limit: '50', actionKind: 'update', subjectType: 'account', result: 'DENIED', cursor: 'c1' });
    expect(q.get('fromDate')).toBe(dayStart('2026-12-01'));
    expect(q.get('toDate')).toBe(dayEnd('2026-12-31'));
    expect(auditQuery({ subjectType: 'journal_header', subjectId: 'j 1' })).toBe('limit=50&subjectType=journal_header&subjectId=j+1');
  });

  it('says what happened in the user language', () => {
    expect(actionKind('account.insert')).toBe('insert');
    expect(actionKind('auth.login')).toBe('auth');
    expect(actionKind('journal.approve')).toBe('other');
    expect(actionText({ action: 'account.insert', subjectType: 'account' }, en)).toBe('Added: Account');
    expect(actionText({ action: 'journal_header.update', subjectType: 'journal_header' }, ar)).toBe('تعديل: قيد');
    expect(actionText({ action: 'attachment.insert', subjectType: 'attachment', fileName: 'bill.pdf' }, en)).toBe('File attached: bill.pdf');
    expect(actionText({ action: 'attachment.delete', subjectType: 'attachment', fileName: 'bill.pdf' }, ar)).toBe('أُزيل ملف: bill.pdf');
    expect(auditQuery({ subjectType: 'journal_header', subjectId: 'j1', withFiles: true })).toContain('subjectId=j1&withFiles=true');
    expect(auditQuery({ withFiles: true })).not.toContain('withFiles');
    expect(actionText({ action: 'auth.login', subjectType: 'user' }, en)).toBe('Signed in');
    expect(actionText({ action: 'auth.something_new', subjectType: 'user' }, en)).toBe('auth.something_new');
    expect(actionText({ action: 'gadget.frobnicate', subjectType: 'gadget_part' }, en)).toBe('frobnicate: gadget part');
    expect(subjectLabel('mystery_table', en)).toBe('mystery table');
  });

  it('names every record type the filter offers', () => {
    expect(AUDIT_SUBJECTS.filter((s) => !hasMessage(`aud.subj.${s}`))).toEqual([]);
  });

  it('names who acted', () => {
    const base = { actorName: null, actorEmail: null, actorType: 'USER', actorId: 'u1' };
    expect(actorText({ ...base, actorName: 'Maya Khoury', actorEmail: 'm@x' }, en)).toBe('Maya Khoury');
    expect(actorText({ ...base, actorEmail: 'm@x' }, en)).toBe('m@x');
    expect(actorText({ ...base, actorType: 'SYSTEM', actorId: null }, ar)).toBe('النظام');
    expect(actorText(base, en)).toBe('Someone outside this tenant');
  });

  it('shows only what changed, and every field of an addition or removal', () => {
    expect(changedFields({
      beforeState: { name: 'Cash', code: '1000', updated_at: 'a', tags: [1] },
      afterState: { name: 'Cash at bank', code: '1000', updated_at: 'b', tags: [1], is_active: false },
    })).toEqual([{ field: 'is_active', before: undefined, after: false }, { field: 'name', before: 'Cash', after: 'Cash at bank' }]);
    expect(changedFields({ beforeState: null, afterState: { b: 2, a: 1 } }).map((f) => f.field)).toEqual(['a', 'b']);
    expect(changedFields({ beforeState: { a: 1 }, afterState: null })).toEqual([{ field: 'a', before: 1, after: undefined }]);
    expect(valueText(null)).toBe('—');
    expect(valueText({ x: 1 })).toBe('{"x":1}');
    expect(valueText(false)).toBe('false');
  });

  it('loads a page with the query', async () => {
    const calls: string[] = [];
    const fetcher = (async (url: string) => {
      calls.push(url);
      return new Response(JSON.stringify({ events: [], nextCursor: null }), { status: 200 });
    }) as unknown as typeof fetch;
    await listAuditEvents('tok', { actionKind: 'auth' }, null, fetcher);
    expect(calls).toEqual(['/api/v1/audit?limit=50&actionKind=auth']);
  });
});

describe('filtersFromQuery', () => {
  const id = '0b6c2f0e-6a8e-4f7e-9a51-2f1d1c3b4a5d';
  it('takes a person from the link', () => {
    expect(filtersFromQuery(`?actorId=${id}`)).toMatchObject({ actorId: id, subjectType: '' });
  });
  it('takes one record from the link', () => {
    expect(filtersFromQuery(`?subjectType=journal_header&subjectId=${id}`)).toMatchObject({ subjectType: 'journal_header', subjectId: id });
  });
  it('ignores anything that is not an id or a table name', () => {
    const filters = filtersFromQuery('?actorId=x%27%20or&subjectType=DROP%20TABLE&subjectId=1');
    expect(filters.actorId).toBeUndefined();
    expect(filters.subjectId).toBeUndefined();
    expect(filters.subjectType).toBe('');
  });
});
