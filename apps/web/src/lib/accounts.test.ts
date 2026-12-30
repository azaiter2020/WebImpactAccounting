import { describe, expect, it, vi } from 'vitest';
import {
  accountChanges, accountEdit, accountTree, classificationLabel, classificationOptions, createAccount, defaultNormalBalance,
  listAccounts, newAccountForm, newAccountInput, newAccountProblem, parentChoices, saveAccount, type Account,
} from './accounts';

const reply = (status: number, body?: unknown) =>
  new Response(body === undefined ? null : JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

const account = (id: string, code: string, over: Partial<Account> = {}): Account => ({
  id, code, nameEn: `Name ${code}`, nameAr: `اسم ${code}`, accountType: 'ASSET', normalBalance: 'DEBIT',
  isControlAccount: false, isActive: true, activeFrom: '2026-01-01', activeTo: null, parentId: null,
  blockedForPosting: false, reconciliationRequired: false, currencyRestriction: null, sortOrder: 0,
  balanceSheetClassification: null, plClassification: null, cashFlowClassification: null, ociClassification: null, ...over,
});

describe('chart of accounts', () => {
  const chart = [
    account('a', '1000', { nameEn: 'Current assets' }),
    account('b', '1100', { nameEn: 'Cash', parentId: 'a' }),
    account('c', '1110', { nameEn: 'Bank', parentId: 'b' }),
    account('d', '1200', { nameEn: 'Receivables', parentId: 'a' }),
    account('e', '2000', { nameEn: 'Payables', accountType: 'LIABILITY', normalBalance: 'CREDIT' }),
    account('f', '1500', { nameEn: 'Orphan', parentId: 'gone' }),
  ];

  it('nests accounts under their parents, siblings by code', () => {
    expect(accountTree(chart).map((r) => [r.account.code, r.depth, r.hasChildren])).toEqual([
      ['1000', 0, true], ['1100', 1, true], ['1110', 2, false], ['1200', 1, false], ['1500', 0, false], ['2000', 0, false],
    ]);
  });

  it('orders codes digit by digit, as a chart of accounts does', () => {
    const rows = accountTree([account('a', '2'), account('b', '41'), account('c', '409'), account('d', '10'), account('e', '40'), account('f', '101')]);
    expect(rows.map((r) => r.account.code)).toEqual(['10', '101', '2', '40', '409', '41']);
  });

  it('searches code and both names, keeping the parents of a match for context', () => {
    expect(accountTree(chart, 'bank').map((r) => [r.account.code, r.matches])).toEqual([['1000', false], ['1100', false], ['1110', true]]);
    expect(accountTree(chart, '2000').map((r) => r.account.code)).toEqual(['2000']);
    expect(accountTree(chart, 'اسم 1200').map((r) => r.account.code)).toEqual(['1000', '1200']);
    expect(accountTree(chart, 'nothing')).toEqual([]);
  });

  it('offers as parents only accounts of the same type outside its own branch', () => {
    expect(parentChoices(chart, 'ASSET').map((a) => a.code)).toEqual(['1000', '1100', '1110', '1200', '1500']);
    expect(parentChoices(chart, 'ASSET', 'b').map((a) => a.code)).toEqual(['1000', '1200', '1500']);
    expect(parentChoices(chart, 'LIABILITY').map((a) => a.code)).toEqual(['2000']);
  });

  it('offers the classifications each type takes', () => {
    expect(Object.keys(classificationOptions('ASSET'))).toEqual(['balanceSheetClassification', 'cashFlowClassification']);
    expect(classificationOptions('ASSET').cashFlowClassification?.[0]?.value).toBe('CASH');
    expect(classificationOptions('LIABILITY').cashFlowClassification?.some((o) => o.value === 'CASH')).toBe(false);
    expect(Object.keys(classificationOptions('EQUITY'))).toEqual(['cashFlowClassification', 'ociClassification']);
    expect(classificationOptions('REVENUE').plClassification?.map((o) => o.value)).toEqual(['REVENUE', 'OTHER_INCOME', 'FINANCE_INCOME']);
    expect(classificationOptions('EXPENSE').plClassification?.map((o) => o.value)).toContain('COST_OF_SALES');
    expect(classificationLabel('NON_CURRENT')).toBe('Non-current');
    expect(classificationLabel(null)).toBeNull();
  });

  it('defaults the normal balance from the type', () => {
    expect(defaultNormalBalance('ASSET')).toBe('DEBIT');
    expect(defaultNormalBalance('EXPENSE')).toBe('DEBIT');
    expect(defaultNormalBalance('LIABILITY')).toBe('CREDIT');
    expect(newAccountForm('2026-12-09', 'REVENUE')).toMatchObject({ normalBalance: 'CREDIT', activeFrom: '2026-12-09' });
  });

  it('says what stops a new account before sending it', () => {
    const form = { ...newAccountForm('2026-12-09'), code: '1300', name: 'Prepayments' };
    expect(newAccountProblem(form, chart)).toBeNull();
    expect(newAccountProblem({ ...form, code: ' ' }, chart)?.text).toMatch(/code/);
    expect(newAccountProblem({ ...form, code: '1100' }, chart)?.text).toBe('Account 1100 already exists.');
    expect(newAccountProblem({ ...form, name: '' }, chart)?.text).toMatch(/name/);
    expect(newAccountProblem({ ...form, activeFrom: '' }, chart)?.text).toMatch(/first day/);
    expect(newAccountProblem({ ...form, parentId: 'e' }, chart)?.text).toBe('The parent must be another asset account.');
    expect(newAccountProblem({ ...form, parentId: 'a' }, chart)).toBeNull();
  });

  it('sends a new account without blank options, the Arabic name falling back to the English one', () => {
    const form = { ...newAccountForm('2026-12-09', 'EXPENSE'), code: ' 6100 ', name: ' Rent ', plClassification: 'ADMINISTRATIVE', balanceSheetClassification: 'CURRENT' };
    expect(newAccountInput(form)).toEqual({
      code: '6100', name: 'Rent', nameAr: 'Rent', accountType: 'EXPENSE', normalBalance: 'DEBIT', activeFrom: '2026-12-09',
      isControlAccount: false, reconciliationRequired: false, plClassification: 'ADMINISTRATIVE',
    });
    expect(newAccountInput({ ...form, nameAr: 'إيجار', parentId: 'p', currencyRestriction: 'EUR' })).toMatchObject({ nameAr: 'إيجار', parentId: 'p', currencyRestriction: 'EUR' });
  });

  it('sends only what an edit changed, split into fields and classifications', () => {
    const cash = account('b', '1100', { parentId: 'a', balanceSheetClassification: 'CURRENT' });
    expect(accountChanges(cash, accountEdit(cash))).toEqual({ fields: {}, classifications: {} });
    const edit = { ...accountEdit(cash), name: ' Cash on hand ', parentId: '', isActive: false, activeTo: '2026-12-31', balanceSheetClassification: '', cashFlowClassification: 'CASH' };
    expect(accountChanges(cash, edit)).toEqual({
      fields: { name: 'Cash on hand', parentId: null, isActive: false, activeTo: '2026-12-31' },
      classifications: { balanceSheetClassification: null, cashFlowClassification: 'CASH' },
    });
  });

  it('loads every page of the chart, inactive accounts included', async () => {
    const fetcher = vi.fn()
      .mockResolvedValueOnce(reply(200, { accounts: [account('b', '1100'), account('a', '1000')], nextCursor: 'b' }))
      .mockResolvedValueOnce(reply(200, { accounts: [account('c', '900', { isActive: false })], nextCursor: null }));
    expect((await listAccounts('tok', 'ent', fetcher)).map((a) => a.code)).toEqual(['1000', '1100', '900']);
    expect(fetcher.mock.calls.map((c) => c[0])).toEqual([
      '/api/v1/entities/ent/accounts?limit=100',
      '/api/v1/entities/ent/accounts?limit=100&cursor=b',
    ]);
  });

  it('creates an account and passes the server reason on', async () => {
    const ok = vi.fn().mockResolvedValueOnce(reply(201, { id: 'new' }));
    expect(await createAccount('tok', 'ent', { code: '1' }, ok)).toEqual({ id: 'new' });
    expect(ok.mock.calls[0]![1]).toMatchObject({ method: 'POST', body: JSON.stringify({ code: '1' }) });
    const refused = vi.fn().mockResolvedValueOnce(reply(400, { error: 'Not a currency this company uses: CHF' }));
    await expect(createAccount('tok', 'ent', {}, refused)).rejects.toThrow('Not a currency this company uses: CHF');
  });

  it('saves the fields and the classifications as two requests, only when they changed', async () => {
    const cash = account('b', '1100');
    const fetcher = vi.fn().mockResolvedValue(reply(200, {}));
    await saveAccount('tok', 'ent', cash, accountEdit(cash), fetcher);
    expect(fetcher).not.toHaveBeenCalled();

    await saveAccount('tok', 'ent', cash, { ...accountEdit(cash), blockedForPosting: true, balanceSheetClassification: 'CURRENT' }, fetcher);
    expect(fetcher.mock.calls.map((c) => [c[0], c[1].method, c[1].body])).toEqual([
      ['/api/v1/entities/ent/accounts/b', 'PATCH', JSON.stringify({ blockedForPosting: true })],
      ['/api/v1/entities/ent/accounts/b/classification', 'PATCH', JSON.stringify({ balanceSheetClassification: 'CURRENT' })],
    ]);

    const refused = vi.fn().mockResolvedValueOnce(reply(409, { error: "This account can't be made inactive: it has a posted balance of 10" }));
    await expect(saveAccount('tok', 'ent', cash, { ...accountEdit(cash), isActive: false }, refused)).rejects.toThrow(/posted balance/);
  });
});

describe('in Arabic', () => {
  it('names types, classifications and their choices, and explains problems in Arabic', async () => {
    const lib = await import('./accounts');
    expect(lib.typeLabel('LIABILITY', 'ar')).toBe('التزام');
    expect(lib.typePlural('EXPENSE', 'ar')).toBe('المصاريف');
    expect(lib.classificationTitle('plClassification', 'ar')).toBe('بند الأرباح والخسائر');
    expect(lib.classificationOptions('ASSET', 'ar').cashFlowClassification?.[0]).toEqual({ value: 'CASH', label: 'النقد وما يعادله' });
    expect(lib.classificationLabel('ADMINISTRATIVE', 'ar')).toBe('المصاريف الإدارية');
    expect(lib.classificationLabel('SOMETHING_NEW', 'ar')).toBe('SOMETHING_NEW');
    expect(lib.newAccountProblem(lib.newAccountForm('2026-12-10', 'ASSET'), [], 'ar')?.text).toBe('أدخل رمز الحساب.');
    // English stays as it was.
    expect(lib.classificationOptions('ASSET').cashFlowClassification?.[0]).toEqual({ value: 'CASH', label: 'Cash and cash equivalents' });
  });
});
