'use client';

import { CircleDollarSign, Download, Plus, Printer } from 'lucide-react';
import Link from 'next/link';
import { FormEvent, Fragment, useCallback, useEffect, useRef, useState } from 'react';
import { amountString, formatAmount, isZeroAmount } from '../lib/amounts';
import { errorText } from '../lib/api-error';
import {
  BUDGET_ACCOUNT_TYPES, approveBudget, blankBudget, budgetByPeriodCsv, budgetComparisonCsv, loadBudgetByPeriod, yearOf, blankBudgetLine, budgetEditForm, budgetFormProblem, budgetFormTotals, budgetLineTotal, changePercentOk, createBudget, formLinesOf, loadBudgetProposal, switchLineToPeriods,
  dimensionLabel, getBudget, listBudgets, loadBudgetVsActual, isOwnBudget, mayApproveBudget, replaceBudgetLines,
  type Budget, type BudgetByPeriod, type BudgetDetail, type BudgetForm, type BudgetProblem, type BudgetStart, type BudgetVsActual, type PeriodCell, type PeriodMeasure,
} from '../lib/budgets';
import { budgetReportHref } from '../lib/budget-print';
import { getFiscalYear, listFiscalYears, type FiscalYear } from '../lib/fiscal-years';
import type { Period } from '../lib/periods';
import { accountName, type Account } from '../lib/fx-revaluation';
import { today } from '../lib/reconciliation';
import { activeChoices, itemLabel, listStructure, type StructureItem } from '../lib/structure';
import { FormDialog } from './FormDialog';
import { EmptyState } from './EmptyState';
import { LoadProblem } from './LoadProblem';
import { FormProblem } from './FormProblem';
import { problemIn, type Problem } from '../lib/form-problem';
import { useLocale } from './LocaleProvider';
import { RecordDialog } from './RecordDialog';
import { useLoads } from '../lib/use-loads';

type Notify = (text: string, ok: boolean) => void;
const STATUS_TONE = { DRAFT: 'tone-neutral', APPROVED: 'tone-success' } as const;
/** A failure with no message of its own, shown as bud.loadFailed. */
const FAILED = '-';

/** The company's budgets: prepare one for a fiscal year, approve it, and compare it with actuals as of a date. */
export function BudgetsSection({ token, entityId, chart, userId, canManage, canApprove, notify, openId }: {
  token: string | null; entityId: string; chart: Account[] | null; userId: string | null;
  canManage: boolean; canApprove: boolean; notify: Notify;
  /** A budget to open on load (named in the address). */
  openId?: string | null;
}) {
  const [budgets, setBudgets] = useState<Budget[] | null>(null);
  const [years, setYears] = useState<FiscalYear[]>([]);
  const [selected, setSelected] = useState<BudgetDetail | null>(null);
  const [editing, setEditing] = useState<{ id: string | null; form: BudgetForm } | null>(null);
  const [asOf, setAsOf] = useState(today);
  const [comparison, setComparison] = useState<BudgetVsActual | null>(null);
  const [comparisonError, setComparisonError] = useState('');
  // The comparison to a date, or period by period over the year showing one measure.
  const [view, setView] = useState<'toDate' | 'byPeriod'>('toDate');
  const [measure, setMeasure] = useState<PeriodMeasure>('variance');
  const [periodic, setPeriodic] = useState<BudgetByPeriod | null>(null);
  const [busy, setBusy] = useState(false);
  const { t, locale } = useLocale();

  const loads = useLoads();
  const { settle, watch } = loads;

  const reload = useCallback(async () => {
    setBudgets(await settle('listBudgets', listBudgets(token, entityId), []));
  }, [token, entityId, settle]);

  useEffect(() => {
    void reload();
    if (token) watch('listFiscalYears', listFiscalYears(token, entityId).then(setYears, (e: unknown) => { setYears([]); throw e; }));
  }, [reload, token, entityId, watch]);

  useEffect(() => {
    if (!selected || !asOf) { setComparison(null); return; }
    let current = true;
    loadBudgetVsActual(token, entityId, selected.id, asOf).then(
      (c) => { if (current) { setComparison(c); setComparisonError(''); } },
      (e: unknown) => { if (current) { setComparison(null); setComparisonError(errorText(e, t, FAILED)); } },
    );
    return () => { current = false; };
  }, [token, entityId, selected, asOf, t]);

  useEffect(() => {
    if (!selected || view !== 'byPeriod') { setPeriodic(null); return; }
    let current = true;
    loadBudgetByPeriod(token, entityId, selected.id).then(
      (c) => { if (current) { setPeriodic(c); setComparisonError(''); } },
      (e: unknown) => { if (current) { setPeriodic(null); setComparisonError(errorText(e, t, FAILED)); } },
    );
    return () => { current = false; };
  }, [token, entityId, selected, view, t]);

  // Once: a renewed access token must not bring it back over what is open by then.
  const opened = useRef<string | null>(null);
  useEffect(() => {
    if (!openId || !token || opened.current === openId) return;
    opened.current = openId;
    getBudget(token, entityId, openId).then(setSelected, () => { /* Then the list shows. */ });
  }, [token, entityId, openId]);

  async function open(id: string) {
    try {
      setSelected(await getBudget(token, entityId, id));
      setEditing(null);
    } catch (e) {
      notify(errorText(e, t, t('bud.loadFailed')), false);
    }
  }

  async function approve(budget: BudgetDetail) {
    setBusy(true);
    try {
      setSelected(await approveBudget(token, entityId, budget.id));
      notify(t('bud.approved', { name: budget.name }), true);
      await reload();
    } catch (e) {
      notify(errorText(e, t, t('bud.approveFailed')), false);
    } finally {
      setBusy(false);
    }
  }

  const startNew = () => {
    const open = years.find((y) => y.isActive) ?? years[0];
    setEditing({ id: null, form: blankBudget(open?.id ?? '') });
    setSelected(null);
  };
  const editForm = selected && selected.status === 'DRAFT' ? budgetEditForm(selected) : null;

  function exportComparison() {
    const csv = view === 'byPeriod'
      ? periodic && budgetByPeriodCsv(periodic, measure, (key, values) => t(key, values), locale)
      : comparison && budgetComparisonCsv(comparison, (key) => t(key), locale);
    if (!csv) return;
    const blob = new globalThis.Blob([String.fromCharCode(0xfeff), csv], { type: 'text/csv;charset=utf-8' });
    const url = globalThis.URL.createObjectURL(blob);
    const link = globalThis.document.createElement('a');
    link.href = url;
    const name = selected?.name.replace(/[^\p{L}\p{N}_-]+/gu, '-') ?? 'budget';
    link.download = view === 'byPeriod' ? `budget-by-period_${name}_${measure}.csv` : `budget-vs-actual_${name}_${comparison?.asOfDate ?? ''}.csv`;
    link.click();
    globalThis.URL.revokeObjectURL(url);
  }

  return (
    <>
      {editing && (
        <BudgetEditor token={token} entityId={entityId} chart={chart} years={years} budgets={budgets ?? []} editing={editing} notify={notify}
          onClose={() => setEditing(null)}
          onSaved={async (saved) => { setEditing(null); await reload(); setSelected(saved); }} />
      )}

      {selected && (
        <RecordDialog recordId={selected.id} onClose={() => setSelected(null)}>
          <section className="panel">
            <div className="topbar">
              <h2>{selected.name} <span className={`state ${STATUS_TONE[selected.status]}`}>{t(`bud.status.${selected.status}`)}</span></h2>
            </div>
            <dl className="facts">
              <dt>{t('bud.year')}</dt><dd>{selected.fiscalYearName ?? selected.fiscalYear}</dd>
              <dt>{t('bud.version')}</dt><dd>{selected.version}</dd>
              {selected.approvedAt && (<><dt>{t('bud.approvedOn')}</dt><dd>{selected.approvedAt.slice(0, 10)}</dd></>)}
            </dl>
            <div className="actions">
              {canManage && editForm && (
                <button className="button secondary" type="button" onClick={() => setEditing({ id: selected.id, form: editForm })}>{t('bud.edit')}</button>
              )}
              {canApprove && mayApproveBudget(selected, userId) && (
                <button className="button" type="button" disabled={busy} onClick={() => void approve(selected)}>{t('bud.approve')}</button>
              )}
            </div>
            {canApprove && selected.status === 'DRAFT' && isOwnBudget(selected, userId) && (
              <p className="muted">{t('bud.ownWork')}</p>
            )}

            <div className="toolbar">
              <h3>{t('bud.vsActual')}</h3>
              <div className="toolbar-end inline-form">
                <label htmlFor="budget-view">{t('bud.view')}</label>
                <select id="budget-view" value={view} onChange={(e) => setView(e.target.value as 'toDate' | 'byPeriod')}>
                  <option value="toDate">{t('bud.view.toDate')}</option>
                  <option value="byPeriod">{t('bud.view.byPeriod')}</option>
                </select>
                {view === 'toDate' ? (
                  <>
                    <label htmlFor="budget-as-of">{t('cash.asOf')}</label>
                    <input id="budget-as-of" type="date" required value={asOf} onChange={(e) => setAsOf(e.target.value)} />
                  </>
                ) : (
                  <>
                    <label htmlFor="budget-measure">{t('bud.measure')}</label>
                    <select id="budget-measure" value={measure} onChange={(e) => setMeasure(e.target.value as PeriodMeasure)}>
                      {(['budget', 'actual', 'variance'] as const).map((m) => <option key={m} value={m}>{t(`bud.measure.${m}`)}</option>)}
                    </select>
                  </>
                )}
                <button type="button" className="button secondary" disabled={view === 'byPeriod' ? !periodic : !comparison} onClick={exportComparison}><Download size={16} aria-hidden="true" /> {t('report.exportCsv')}</button>
                {view === 'toDate' && comparison && (
                  <Link className="button secondary" href={budgetReportHref(selected.id, comparison.asOfDate)}><Printer size={16} aria-hidden="true" /> {t('report.print')}</Link>
                )}
              </div>
            </div>
            {comparisonError && <p className="error" role="alert">{comparisonError === FAILED ? t('bud.loadFailed') : comparisonError}</p>}
            {view === 'toDate' && comparison && <ComparisonTable c={comparison} locale={locale} />}
            {view === 'byPeriod' && periodic && <PeriodTable c={periodic} measure={measure} locale={locale} />}
          </section>
        </RecordDialog>
      )}

      <section className="panel">
        <div className="toolbar">
          <h2>{t('bud.title')}</h2>
          {canManage && (
            <div className="toolbar-end">
              <button className="button" type="button" onClick={startNew}><Plus size={16} aria-hidden="true" /> {t('bud.new')}</button>
            </div>
          )}
        </div>
        <LoadProblem loads={loads} />
        {!budgets && <p className="empty">{t('bud.loading')}</p>}
        {budgets && budgets.length === 0 && (
          <EmptyState icon={CircleDollarSign} title={t('bud.none')}>{t('bud.noneBody')}</EmptyState>
        )}
        {budgets && budgets.length > 0 && (
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>{t('bud.name')}</th><th>{t('bud.year')}</th><th>{t('bud.version')}</th><th>{t('bud.statusCol')}</th>
                  <th className="number">{t('bud.revenue')}</th><th className="number">{t('bud.expenses')}</th><th aria-label={t('bud.open')} />
                </tr>
              </thead>
              <tbody>
                {budgets.map((b) => (
                  <tr key={b.id}>
                    <td><strong className="cell-title">{b.name}</strong></td>
                    <td>{b.fiscalYearName ?? b.fiscalYear}</td>
                    <td>{b.version}</td>
                    <td><span className={`state ${STATUS_TONE[b.status]}`}>{t(`bud.status.${b.status}`)}</span></td>
                    <td className="number">{formatAmount(b.revenue)}</td>
                    <td className="number">{formatAmount(b.expenses)}</td>
                    <td className="row-actions"><button className="button secondary" type="button" onClick={() => void open(b.id)}>{t('bud.open')}</button></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </>
  );
}

function ComparisonTable({ c, locale }: { c: BudgetVsActual; locale: string }) {
  const { t } = useLocale();
  const byDimension = c.lines.some((l) => dimensionLabel(l, locale));
  const name = (l: BudgetVsActual['lines'][number]) => (locale === 'ar' && l.accountNameAr ? l.accountNameAr : l.accountName);
  const section = (type: 'REVENUE' | 'EXPENSE') => c.lines.filter((l) => l.accountType === type);
  const totals = (label: string, x: BudgetVsActual['result']) => (
    <tr>
      <th scope="row" colSpan={byDimension ? 2 : 1}>{label}</th>
      <td className="number">{formatAmount(x.budget)}</td><td className="number">{formatAmount(x.budgetToDate)}</td>
      <td className="number">{formatAmount(x.actual)}</td><td className="number">{formatAmount(x.variance)}</td><td />
    </tr>
  );
  return (
    <>
      <p className="muted">{t('bud.intro', { date: c.asOfDate, started: c.periodsStarted, periods: c.periods })}</p>
      <div className="table-wrap">
        <table>
          <thead>
            <tr>
              <th>{t('bud.account')}</th>{byDimension && <th>{t('bud.dimension')}</th>}<th className="number">{t('bud.colBudget')}</th><th className="number">{t('bud.colToDate')}</th>
              <th className="number">{t('bud.colActual')}</th><th className="number">{t('bud.colVariance')}</th><th>{t('bud.colAssessment')}</th>
            </tr>
          </thead>
          <tbody>
            {(['REVENUE', 'EXPENSE'] as const).map((type) => section(type).map((l) => (
              <tr key={`${l.accountId}/${l.departmentId ?? ''}/${l.costCenterId ?? ''}`}>
                <td><span className="account-code">{l.accountCode}</span> {name(l)}</td>
                {byDimension && <td>{dimensionLabel(l, locale) || t('bud.wholeCompany')}</td>}
                <td className="number">{formatAmount(l.budget)}</td><td className="number">{formatAmount(l.budgetToDate)}</td>
                <td className="number">{formatAmount(l.actual)}</td><td className="number">{formatAmount(l.variance)}</td>
                <td><span className={`state ${l.favourable ? 'tone-success' : 'tone-warning'}`}>{t(l.favourable ? 'bud.favourable' : 'bud.unfavourable')}</span></td>
              </tr>
            )))}
          </tbody>
          <tfoot>
            {totals(t('bud.totalRevenue'), c.revenue)}
            {totals(t('bud.totalExpenses'), c.expenses)}
            {totals(t('bud.result'), c.result)}
          </tfoot>
        </table>
      </div>
    </>
  );
}

/** One measure for each account and period, with the year, revenue first and the totals; variances marked by whether they help profit. */
function PeriodTable({ c, measure, locale }: { c: BudgetByPeriod; measure: PeriodMeasure; locale: string }) {
  const { t } = useLocale();
  const byDimension = c.lines.some((l) => dimensionLabel(l, locale));
  const name = (l: BudgetByPeriod['lines'][number]) => (locale === 'ar' && l.accountNameAr ? l.accountNameAr : l.accountName);
  // A variance helps profit when revenue is above budget or expenses below it; the result follows revenue.
  const tone = (value: string, type: string) => {
    if (measure !== 'variance' || isZeroAmount(value)) return undefined;
    return (type === 'EXPENSE') === value.startsWith('-') ? 'amount-good' : 'amount-bad';
  };
  const cells = (row: PeriodCell[], type: string) => (
    <>
      {row.map((x, i) => <td key={c.periods[i]!.id} className={['number', tone(x[measure], type)].filter(Boolean).join(' ')}>{formatAmount(x[measure])}</td>)}
      <td className={['number', 'strong', tone(yearOf(row, measure), type)].filter(Boolean).join(' ')}>{formatAmount(yearOf(row, measure))}</td>
    </>
  );
  return (
    <>
      <p className="muted">{t('bud.periodIntro')}</p>
      <div className="table-wrap">
        <table className="budget-period-table">
          <thead>
            <tr>
              <th>{t('bud.account')}</th>{byDimension && <th>{t('bud.dimension')}</th>}
              {c.periods.map((p) => <th key={p.id} className="number">{p.name || t('bud.periodLabel', { n: p.periodNumber })}</th>)}
              <th className="number">{t('bud.colYear')}</th>
            </tr>
          </thead>
          <tbody>
            {(['REVENUE', 'EXPENSE'] as const).map((type) => c.lines.filter((l) => l.accountType === type).map((l) => (
              <tr key={`${l.accountId}/${l.departmentId ?? ''}/${l.costCenterId ?? ''}`}>
                <td><span className="account-code">{l.accountCode}</span> {name(l)}</td>
                {byDimension && <td>{dimensionLabel(l, locale) || t('bud.wholeCompany')}</td>}
                {cells(l.periods, type)}
              </tr>
            )))}
          </tbody>
          <tfoot>
            {([['bud.totalRevenue', c.revenue, 'REVENUE'], ['bud.totalExpenses', c.expenses, 'EXPENSE'], ['bud.result', c.result, 'REVENUE']] as const).map(([key, row, type]) => (
              <tr key={key}><th scope="row" colSpan={byDimension ? 2 : 1}>{t(key)}</th>{cells(row, type)}</tr>
            ))}
          </tfoot>
        </table>
      </div>
    </>
  );
}

/** The field a budget's problem is about: for an amount by period, the first period with a wrong one. */
function wrongField(form: BudgetForm, problem: BudgetProblem, line = 1): string {
  if (problem === 'name' || problem === 'year') return problem;
  if (problem !== 'amount') return `line-${line}-account`;
  const { periods } = form.lines[line - 1]!;
  if (!periods) return `line-${line}-amount`;
  const wrong = Object.entries(periods).find(([, v]) => v.trim() !== '' && !/^\d+(\.\d{1,4})?$/.test(v.trim()));
  return `line-${line}-${wrong?.[0] ?? ''}`;
}

function BudgetEditor({ token, entityId, chart, years, budgets, editing, notify, onClose, onSaved }: {
  token: string | null; entityId: string; chart: Account[] | null; years: FiscalYear[]; budgets: Budget[];
  editing: { id: string | null; form: BudgetForm }; notify: Notify; onClose: () => void; onSaved: (saved: BudgetDetail) => Promise<void>;
}) {
  const [form, setForm] = useState<BudgetForm>(editing.form);
  const [problem, setProblem] = useState<Problem | string>('');
  const [busy, setBusy] = useState(false);
  const { t, locale } = useLocale();
  const accounts = (chart ?? []).filter((a) => a.isActive && BUDGET_ACCOUNT_TYPES.includes(a.accountType));
  const typeOf = (id: string) => accounts.find((a) => a.id === id)?.accountType;
  const totals = budgetFormTotals(form, typeOf);
  const setLine = (index: number, change: Partial<BudgetForm['lines'][number]>) =>
    setForm({ ...form, lines: form.lines.map((l, i) => (i === index ? { ...l, ...change } : l)) });
  // Departments and cost centres a line may be budgeted for (none listed: no column).
  const [departments, setDepartments] = useState<StructureItem[]>([]);
  const [centres, setCentres] = useState<StructureItem[]>([]);
  useEffect(() => {
    let current = true;
    listStructure(token, entityId, 'departments').then((d) => { if (current) setDepartments(d); }, () => { /* Then no department column. */ });
    listStructure(token, entityId, 'cost_centers').then((c) => { if (current) setCentres(c); }, () => { /* Then no centre column. */ });
    return () => { current = false; };
  }, [token, entityId]);
  // The periods of the budget's year, for lines budgeted by period.
  const [periods, setPeriods] = useState<Period[]>([]);
  useEffect(() => {
    if (!form.fiscalYearId) { setPeriods([]); return; }
    let current = true;
    getFiscalYear(token ?? '', entityId, form.fiscalYearId).then(
      (year) => { if (current) setPeriods([...year.periods].sort((a, b) => a.periodNumber - b.periodNumber)); },
      () => { if (current) setPeriods([]); },
    );
    return () => { current = false; };
  }, [token, entityId, form.fiscalYearId]);
  const periodLabel = (p: Period) => p.name || t('bud.periodLabel', { n: p.periodNumber });
  const byDepartment = departments.some((d) => d.isActive) || form.lines.some((l) => l.departmentId);
  const byCentre = centres.some((c) => c.isActive) || form.lines.some((l) => l.costCenterId);

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const found = budgetFormProblem(form);
    if (found) {
      setProblem(problemIn(wrongField(form, found.problem, found.line), t(`bud.problem.${found.problem}`, { n: found.line ?? 0 })));
      return;
    }
    setProblem('');
    setBusy(true);
    try {
      const saved = editing.id ? await replaceBudgetLines(token, entityId, editing.id, form) : await createBudget(token, entityId, form);
      notify(t('bud.saved', { name: saved.name }), true);
      await onSaved(saved);
    } catch (e) {
      setProblem(errorText(e, t, t('bud.saveFailed')));
    } finally {
      setBusy(false);
    }
  }

  return (
    <FormDialog title={editing.id ? t('bud.editTitle', { name: form.name }) : t('bud.newTitle')} onClose={onClose}>
      <p className="muted">{t('bud.formIntro')}</p>
      <form className="form" onSubmit={(e) => void save(e)}>
        <div className="field">
          <label htmlFor="budget-name">{t('bud.name')}</label>
          <input id="budget-name" maxLength={255} value={form.name} disabled={editing.id !== null} onChange={(e) => setForm({ ...form, name: e.target.value })} />
        </div>
        <div className="field">
          <label htmlFor="budget-year">{t('bud.year')}</label>
          <select id="budget-year" value={form.fiscalYearId} disabled={editing.id !== null} onChange={(e) => setForm({ ...form, fiscalYearId: e.target.value })}>
            <option value="">{t('bud.chooseYear')}</option>
            {years.map((y) => <option key={y.id} value={y.id}>{y.name}</option>)}
          </select>
        </div>
        <div className="field">
          <label htmlFor="budget-version">{t('bud.version')}</label>
          <input id="budget-version" maxLength={50} value={form.version} disabled={editing.id !== null} onChange={(e) => setForm({ ...form, version: e.target.value })} />
        </div>
        {editing.id === null && (
          <StartFrom token={token} entityId={entityId} fiscalYearId={form.fiscalYearId} years={years} budgets={budgets}
            onFilled={(lines) => setForm({ ...form, lines })} />
        )}
        <div className="table-wrap full-line">
          <table>
            <thead><tr>
              <th>{t('bud.account')}</th>{byDepartment && <th>{t('jr.dim.departments')}</th>}{byCentre && <th>{t('jr.dim.cost_centers')}</th>}
              <th className="number">{t('bud.colAnnual')}</th><th aria-label={t('bud.remove')} />
            </tr></thead>
            <tbody>
              {form.lines.map((line, index) => (
                <Fragment key={index}>
                <tr>
                  <td>
                    <select id={`budget-line-${index + 1}-account`} aria-label={t('bud.lineAccount', { n: index + 1 })} value={line.accountId} onChange={(e) => setLine(index, { accountId: e.target.value })}>
                      <option value="">{t('bud.chooseAccount')}</option>
                      {accounts.map((a) => <option key={a.id} value={a.id}>{accountName(a, locale)}</option>)}
                    </select>
                  </td>
                  {byDepartment && (
                    <td>
                      <select aria-label={t('bud.lineDimension', { n: index + 1, field: t('jr.dim.departments') })} value={line.departmentId} onChange={(e) => setLine(index, { departmentId: e.target.value })}>
                        <option value="">{t('bud.wholeCompany')}</option>
                        {activeChoices(departments, line.departmentId).map((d) => <option key={d.id} value={d.id}>{itemLabel(d, locale)}</option>)}
                      </select>
                    </td>
                  )}
                  {byCentre && (
                    <td>
                      <select aria-label={t('bud.lineDimension', { n: index + 1, field: t('jr.dim.cost_centers') })} value={line.costCenterId} onChange={(e) => setLine(index, { costCenterId: e.target.value })}>
                        <option value="">{t('bud.wholeCompany')}</option>
                        {activeChoices(centres, line.costCenterId).map((c) => <option key={c.id} value={c.id}>{itemLabel(c, locale)}</option>)}
                      </select>
                    </td>
                  )}
                  <td>
                    {line.periods
                      ? <output className="number budget-line-total" aria-label={t('bud.lineAmount', { n: index + 1 })}>{formatAmount(amountString(budgetLineTotal(line)))}</output>
                      : <input id={`budget-line-${index + 1}-amount`} aria-label={t('bud.lineAmount', { n: index + 1 })} className="number" inputMode="decimal" value={line.amount} onChange={(e) => setLine(index, { amount: e.target.value })} />}
                    {periods.length > 0 && (
                      <label className="check budget-by-period">
                        <input type="checkbox" checked={!!line.periods} onChange={(e) => setForm({ ...form, lines: form.lines.map((l, i) => (i === index ? switchLineToPeriods(l, e.target.checked) : l)) })} />
                        {t('bud.byPeriodToggle')}
                      </label>
                    )}
                  </td>
                  <td className="row-actions">
                    {form.lines.length > 1 && (
                      <button className="button secondary" type="button" onClick={() => setForm({ ...form, lines: form.lines.filter((_, i) => i !== index) })}>{t('bud.remove')}</button>
                    )}
                  </td>
                </tr>
                {line.periods && (
                  <tr className="inline-row">
                    <td colSpan={3 + (byDepartment ? 1 : 0) + (byCentre ? 1 : 0)}>
                      <div className="budget-periods">
                        {periods.map((p) => (
                          <label key={p.id}>
                            <span className="muted">{periodLabel(p)}</span>
                            <input id={`budget-line-${index + 1}-${p.id}`} className="number" inputMode="decimal" aria-label={t('bud.linePeriod', { n: index + 1, period: periodLabel(p) })}
                              value={line.periods?.[p.id] ?? ''} onChange={(e) => setLine(index, { periods: { ...line.periods, [p.id]: e.target.value } })} />
                          </label>
                        ))}
                      </div>
                    </td>
                  </tr>
                )}
                </Fragment>
              ))}
            </tbody>
          </table>
        </div>
        <div className="actions full-line">
          <button className="button secondary" type="button" onClick={() => setForm({ ...form, lines: [...form.lines, blankBudgetLine()] })}>{t('bud.addLine')}</button>
        </div>
        <dl className="facts full-line">
          <dt>{t('bud.revenue')}</dt><dd>{formatAmount(amountString(totals.revenue))}</dd>
          <dt>{t('bud.expenses')}</dt><dd>{formatAmount(amountString(totals.expenses))}</dd>
          <dt>{t('bud.result')}</dt><dd><strong>{formatAmount(amountString(totals.revenue - totals.expenses))}</strong></dd>
        </dl>
        <FormProblem problem={problem} form="budget" />
        <div className="actions">
          <button className="button" type="submit" disabled={busy}>{t('bud.save')}</button>
          <button className="button secondary" type="button" onClick={onClose}>{t('bud.cancel')}</button>
        </div>
      </form>
    </FormDialog>
  );
}

/** A new budget's lines filled from another budget or a year's posted actuals, changed by a percentage; the preparer checks them before saving. */
function StartFrom({ token, entityId, fiscalYearId, years, budgets, onFilled }: {
  token: string | null; entityId: string; fiscalYearId: string; years: FiscalYear[]; budgets: Budget[];
  onFilled: (lines: BudgetForm['lines']) => void;
}) {
  const { t } = useLocale();
  // '' for empty lines, 'budget:<id>' or 'actuals:<fiscal year id>'.
  const [source, setSource] = useState('');
  const [changePercent, setChangePercent] = useState('');
  const [byPeriod, setByPeriod] = useState(false);
  const [note, setNote] = useState<{ text: string; ok: boolean } | null>(null);
  const [busy, setBusy] = useState(false);
  const [from, id] = source.split(':') as ['budget' | 'actuals' | '', string | undefined];

  async function fill() {
    if (!from || !id) return;
    if (!fiscalYearId) { setNote({ text: t('bud.problem.year'), ok: false }); return; }
    if (!changePercentOk(changePercent)) { setNote({ text: t('bud.problem.percent'), ok: false }); return; }
    const start: BudgetStart = { from, id, changePercent, byPeriod };
    setBusy(true);
    try {
      const proposal = await loadBudgetProposal(token, entityId, fiscalYearId, start);
      const lines = formLinesOf(proposal.lines);
      if (lines.length === 0) { setNote({ text: t('bud.filledNone'), ok: false }); return; }
      onFilled(lines);
      setNote({
        text: [
          t('bud.filled', { n: lines.length }),
          proposal.folded > 0 ? t('bud.filledFolded', { n: proposal.folded }) : '',
          proposal.skipped > 0 ? t('bud.filledSkipped', { n: proposal.skipped }) : '',
        ].filter(Boolean).join(' '),
        ok: true,
      });
    } catch (e) {
      setNote({ text: errorText(e, t, t('bud.fillFailed')), ok: false });
    } finally {
      setBusy(false);
    }
  }

  return (
    <fieldset className="form-group full-line">
      <legend>{t('bud.startFrom')}</legend>
      <div className="inline-form">
        <select aria-label={t('bud.startFrom')} value={source} onChange={(e) => { setSource(e.target.value); setNote(null); }}>
          <option value="">{t('bud.startBlank')}</option>
          {budgets.length > 0 && (
            <optgroup label={t('bud.startBudgets')}>
              {budgets.map((b) => <option key={b.id} value={`budget:${b.id}`}>{`${b.name} · ${b.fiscalYearName ?? b.fiscalYear} · ${t('bud.version')} ${b.version}`}</option>)}
            </optgroup>
          )}
          {years.length > 0 && (
            <optgroup label={t('bud.startActuals')}>
              {years.map((y) => <option key={y.id} value={`actuals:${y.id}`}>{t('bud.startActualsOf', { year: y.name })}</option>)}
            </optgroup>
          )}
        </select>
        {from && (
          <>
            <label htmlFor="budget-change">{t('bud.changePercent')}</label>
            <input id="budget-change" className="number narrow" inputMode="decimal" placeholder="0" value={changePercent} onChange={(e) => setChangePercent(e.target.value)} />
            {from === 'actuals' && (
              <label className="check">
                <input type="checkbox" checked={byPeriod} onChange={(e) => setByPeriod(e.target.checked)} />
                {t('bud.startByPeriod')}
              </label>
            )}
            <button className="button secondary" type="button" disabled={busy} onClick={() => void fill()}>{t('bud.fill')}</button>
          </>
        )}
      </div>
      {from && !note && <p className="muted">{t('bud.fillReplaces')}</p>}
      {note && <p className={note.ok ? 'muted' : 'error'} role={note.ok ? 'status' : 'alert'}>{note.text}</p>}
    </fieldset>
  );
}
