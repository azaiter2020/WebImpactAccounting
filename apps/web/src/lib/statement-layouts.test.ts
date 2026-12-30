import { describe, expect, it, vi } from 'vitest';
import {
  LAYOUT_STATEMENTS, adoptTemplate, exampleLayout, saveTemplate, templateBlockers, formatFormula, kindLabel, localized, statementLabel, formatRanges, layoutForm, layoutFormProblem, layoutRequest, parseFormula, parseRanges, runParameters, STATEMENT_NAMES_AR,
  type Layout,
} from './statement-layouts';
import { MESSAGES } from './i18n';

describe('ranges', () => {
  it('reads ranges and single codes, separated by commas or spaces, and writes them back', () => {
    expect(parseRanges('1100-1199, 1500 ; 2100 – 2499')).toEqual([{ from: '1100', to: '1199' }, { from: '1500', to: '1500' }, { from: '2100', to: '2499' }]);
    expect(parseRanges('')).toEqual([]);
    expect(parseRanges('1-2-3')).toBeNull();
    expect(formatRanges([{ from: '1100', to: '1199' }, { from: '1500', to: '1500' }])).toBe('1100-1199, 1500');
  });
});

describe('formula', () => {
  it('reads signed terms, a first term without a sign adding, and writes them back', () => {
    expect(parseFormula('GP + OI - OPEX')).toEqual([{ line: 'GP', sign: 1 }, { line: 'OI', sign: 1 }, { line: 'OPEX', sign: -1 }]);
    expect(parseFormula('-COS+REV')).toEqual([{ line: 'COS', sign: -1 }, { line: 'REV', sign: 1 }]);
    expect(parseFormula('GP + - OPEX')).toBeNull();
    expect(parseFormula('GP -')).toBeNull();
    expect(parseFormula('GP * 2')).toBeNull();
    expect(formatFormula([{ line: 'GP', sign: 1 }, { line: 'OPEX', sign: -1 }])).toBe('GP - OPEX');
  });
});

describe('examples', () => {
  it.each(LAYOUT_STATEMENTS.map((s) => [s]))('%s is complete and round-trips through the form', (statement) => {
    const form = exampleLayout(statement);
    expect(layoutFormProblem(form)).toBeNull();
    const request = layoutRequest(form) as { lines: Record<string, unknown>[]; statement: string };
    expect(request.statement).toBe(statement);
    // Totals refer only to lines of the layout.
    const codes = new Set(request.lines.map((l) => l['code']));
    for (const l of request.lines) for (const t of (l['formula'] as { line: string }[] | undefined) ?? []) expect(codes.has(t.line)).toBe(true);
  });

  it('gives balance sheet and P&L account lines a side, and the others none', () => {
    const bs = layoutRequest(exampleLayout('BALANCE_SHEET')) as { lines: Record<string, unknown>[] };
    expect(bs.lines.find((l) => l['code'] === 'CA')).toMatchObject({ balance: 'DEBIT', accountRanges: [{ from: '1100', to: '1499' }] });
    const cf = layoutRequest(exampleLayout('CASH_FLOW')) as { lines: Record<string, unknown>[] };
    expect(cf.lines.find((l) => l['code'] === 'OPS')).not.toHaveProperty('balance');
    expect(cf.lines.find((l) => l['code'] === 'OPEN')).toMatchObject({ kind: 'CASH_BALANCE', cash: 'OPENING' });
  });
});

describe('layoutFormProblem', () => {
  it('asks for codes, unique line codes, labels and readable ranges and formulas', () => {
    const form = exampleLayout('PROFIT_AND_LOSS');
    expect(layoutFormProblem({ ...form, code: 'P L' })?.text).toMatch(/layout code/);
    expect(layoutFormProblem({ ...form, lines: [form.lines[0]!, { ...form.lines[1]!, code: 'REV' }] })?.text).toBe('Line 2 (REV): code REV is used twice.');
    expect(layoutFormProblem({ ...form, lines: [{ ...form.lines[0]!, label: ' ' }] })?.text).toBe('Line 1 (REV): give it a label.');
    expect(layoutFormProblem({ ...form, lines: [{ ...form.lines[2]!, formula: 'REV -' }] })?.text).toMatch(/formula/);
  });
});

describe('editing a saved layout', () => {
  it('keeps the account ids a line picks', () => {
    const layout: Layout = {
      id: 'l1', scope: 'ENTITY', code: 'PL', version: 2, statement: 'PROFIT_AND_LOSS', name: 'P&L', nameAr: null, framework: 'IFRS',
      effectiveFrom: null, effectiveTo: null, copiedFromTemplateId: null, createdBy: 'u', createdAt: '',
      lines: [{ code: 'REV', label: 'Revenue', kind: 'ACCOUNTS', balance: 'CREDIT', accountIds: ['a1'], accountRanges: [{ from: '4000', to: '4099' }] }],
    };
    const request = layoutRequest(layoutForm(layout)) as { lines: Record<string, unknown>[] };
    expect(request.lines[0]).toMatchObject({ accountIds: ['a1'], accountRanges: [{ from: '4000', to: '4099' }], balance: 'CREDIT' });
  });
});

describe('runParameters', () => {
  const o = { periodId: 'p12', date: '', yearToDate: true, compareTo: 'PREVIOUS_PERIOD' as const };
  it('asks a balance sheet for a date or a period, and flows for a period or year to date', () => {
    expect(runParameters('BALANCE_SHEET', { ...o, date: '2026-12-10' })).toEqual({ accountingDate: '2026-12-10', compareTo: 'PREVIOUS_PERIOD' });
    expect(runParameters('BALANCE_SHEET', o)).toEqual({ periodId: 'p12', compareTo: 'PREVIOUS_PERIOD' });
    expect(runParameters('PROFIT_AND_LOSS', o)).toEqual({ periodId: 'p12', yearToDate: true, compareTo: 'PREVIOUS_PERIOD' });
  });
});

describe('custom statements in Arabic', () => {
  it('names statements and line kinds, and explains form problems, in Arabic', () => {
    expect(statementLabel('CASH_FLOW', 'ar')).toBe('التدفقات النقدية');
    expect(kindLabel('TOTAL', 'ar')).toBe('مجموع');
    const form = exampleLayout('PROFIT_AND_LOSS');
    expect(layoutFormProblem({ ...form, lines: [form.lines[0]!, { ...form.lines[1]!, code: 'REV' }] }, 'ar')?.text).toBe('السطر 2 (REV): الرمز REV مستخدم مرتين.');
  });

  it('starts layouts bilingual and shows the Arabic text when there is one', () => {
    const form = exampleLayout('BALANCE_SHEET');
    expect(form.nameAr).toBe('الميزانية العمومية');
    expect(form.lines.find((l) => l.code === 'TA')?.labelAr).toBe('مجموع الأصول');
    expect(localized('Total assets', 'مجموع الأصول', 'ar')).toBe('مجموع الأصول');
    expect(localized('Total assets', ' ', 'ar')).toBe('Total assets');
    expect(localized('Total assets', 'مجموع الأصول')).toBe('Total assets');
  });
});

describe('company templates', () => {
  const ok = (body: unknown) => vi.fn(async () => new globalThis.Response(JSON.stringify(body), { status: 201, headers: { 'content-type': 'application/json' } }));
  it('saves a template for the whole company and copies one into an entity', async () => {
    const save = ok({ code: 'PL', version: 2 });
    await saveTemplate('tok', { code: 'PL' }, save);
    expect(save).toHaveBeenCalledWith('/api/v1/statement-layout-templates', expect.objectContaining({ method: 'POST', body: '{"code":"PL"}' }));
    const copy = ok({ code: 'PL', version: 1 });
    await adoptTemplate('tok', 'e-1', 't-9', copy);
    expect(copy).toHaveBeenCalledWith('/api/v1/entities/e-1/statement-layouts/from-template', expect.objectContaining({ method: 'POST', body: '{"templateId":"t-9"}' }));
  });
  it('names the lines that pick accounts one by one, which a template cannot', () => {
    const form = exampleLayout('PROFIT_AND_LOSS');
    expect(templateBlockers(form)).toEqual([]);
    const first = form.lines.find((l) => l.kind === 'ACCOUNTS')!;
    expect(templateBlockers({ ...form, keptIds: { [first.code]: ['a-1'] } })).toEqual([first.code]);
  });
});

it('starts a new layout with the Arabic names of the Arabic text', () => {
  for (const [statement, name] of Object.entries(STATEMENT_NAMES_AR)) {
    expect(MESSAGES.ar[`sl.statement.${statement as keyof typeof STATEMENT_NAMES_AR}`]).toBe(name);
  }
});
