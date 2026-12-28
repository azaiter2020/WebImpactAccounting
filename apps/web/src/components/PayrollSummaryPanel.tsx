'use client';

import { Download, Printer } from 'lucide-react';
import Link from 'next/link';
import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { formatAmount } from '../lib/amounts';
import { errorText } from '../lib/api-error';
import { saveText } from '../lib/audit';
import { loadPayrollSummary, payrollSummaryCsv, type PayrollSummary } from '../lib/payroll';
import { statementPrintHref } from '../lib/pay-statement';
import { today } from '../lib/reconciliation';
import { useLocale } from './LocaleProvider';
import { useLatest } from '../lib/use-loads';

/**
 * What each employee was paid over a window of dates, item by item, from the posted payroll runs dated in it:
 * the figures for the year's salary tax and social security statements and for salary certificates. Read-only.
 */
export function PayrollSummaryPanel({ token, entityId, version }: { token: string | null; entityId: string; version?: number }) {
  const { t, locale } = useLocale();
  const arabic = locale === 'ar';
  const [dates, setDates] = useState(() => ({ from: `${today().slice(0, 4)}-01-01`, to: today() }));
  const [typed, setTyped] = useState(dates);
  const [summary, setSummary] = useState<PayrollSummary | null>(null);
  const [problem, setProblem] = useState('');

  const begin = useLatest();
  const load = useCallback(async () => {
    const latest = begin();
    try {
      const found = await loadPayrollSummary(token, entityId, dates.from, dates.to);
      if (!latest()) return;
      setSummary(found);
      setProblem('');
    } catch (e) {
      if (!latest()) return;
      setSummary(null);
      setProblem(errorText(e, t, t('ps.err.load')));
    }
  }, [token, entityId, dates, t, begin]);
  useEffect(() => { void load(); }, [load, version]);

  function show(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setDates({ ...typed });
  }

  const name = (p: { firstName: string; lastName: string; nameAr: string | null }) => (arabic && p.nameAr) || `${p.firstName} ${p.lastName}`;
  const itemName = (i: PayrollSummary['items'][number]) => (arabic && i.nameAr) || i.name;
  const typedLines = summary ? summary.employees.some((e) => e.typedRuns > 0) : false;

  function download() {
    if (!summary) return;
    saveText(`pay-summary_${summary.fromDate}_${summary.toDate}.csv`, payrollSummaryCsv(summary, {
      number: t('ps.number'), name: t('leave.employee'), runs: t('ps.runCount'), gross: t('pay.run.gross'), deductions: t('pay.run.deductions'),
      contributions: t('pay.run.contributions'), net: t('pay.run.net'), total: t('ps.total'),
      base: (item) => t('ps.base', { item }), hours: (item) => t('ps.hours', { item }),
    }, arabic));
  }

  return (
    <section className="panel" aria-labelledby="ps-title">
      <div className="panel-head">
        <h2 id="ps-title">{t('ps.title')}</h2>
        {summary && summary.employees.length > 0 && (
          <button className="button secondary" type="button" onClick={download}><Download size={16} aria-hidden="true" /> {t('ps.csv')}</button>
        )}
      </div>
      <p className="muted">{t('ps.intro')}</p>
      <form className="inline-form" onSubmit={show} aria-label={t('ps.dates')}>
        <label htmlFor="ps-from">{t('ps.from')}</label>
        <input id="ps-from" type="date" value={typed.from} onChange={(e) => setTyped({ ...typed, from: e.target.value })} />
        <label htmlFor="ps-to">{t('ps.to')}</label>
        <input id="ps-to" type="date" value={typed.to} onChange={(e) => setTyped({ ...typed, to: e.target.value })} />
        <button className="button secondary" type="submit">{t('ps.show')}</button>
      </form>
      {problem && <p className="error" role="alert">{problem}</p>}
      {summary && summary.employees.length === 0 && <p className="muted">{t('ps.none')}</p>}
      {summary && summary.employees.length > 0 && (
        <>
          <p className="muted">{t('ps.included', { runs: summary.runs.map((r) => r.runNumber).join(', '), currency: summary.currency })}</p>
          {typedLines && <p className="muted">{t('ps.typedNote')}</p>}
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>{t('leave.employee')}</th>
                  <th className="number">{t('ps.runCount')}</th>
                  {summary.items.map((i) => <th key={i.key} className="number">{itemName(i)}</th>)}
                  <th className="number">{t('pay.run.gross')}</th>
                  <th className="number">{t('pay.run.deductions')}</th>
                  <th className="number">{t('pay.run.contributions')}</th>
                  <th className="number">{t('pay.run.net')}</th>
                  <th><span className="visually-hidden">{t('ps.statement')}</span></th>
                </tr>
              </thead>
              <tbody>
                {summary.employees.map((e) => (
                  <tr key={e.employeeId}>
                    <td><span className="account-code">{e.employeeNumber}</span> {name(e)}</td>
                    <td className="number">{e.typedRuns > 0 ? t('ps.runsTyped', { runs: String(e.runs), typed: String(e.typedRuns) }) : e.runs}</td>
                    {summary.items.map((i) => {
                      const v = e.items[i.key];
                      return (
                        <td key={i.key} className="number">
                          {v ? formatAmount(v.amount) : '—'}
                          {v && i.calculation === 'BRACKETS' && v.base !== null && <span className="muted" style={{ display: 'block', fontSize: 12 }}>{t('ps.baseShort', { amount: formatAmount(v.base) })}</span>}
                          {v && i.calculation === 'HOURLY' && v.hours !== null && <span className="muted" style={{ display: 'block', fontSize: 12 }}>{t('ps.hoursShort', { hours: String(Number(v.hours)) })}</span>}
                        </td>
                      );
                    })}
                    <td className="number">{formatAmount(e.grossPay)}</td>
                    <td className="number">{formatAmount(e.employeeDeductions)}</td>
                    <td className="number">{formatAmount(e.employerContributions)}</td>
                    <td className="number"><strong>{formatAmount(e.netPay)}</strong></td>
                    <td><Link className="button secondary small" href={statementPrintHref(e.employeeId, summary.fromDate, summary.toDate)}
                      aria-label={t('ps.statementFor', { number: e.employeeNumber })}><Printer size={14} aria-hidden="true" /> {t('ps.statement')}</Link></td>
                  </tr>
                ))}
              </tbody>
              <tfoot>
                <tr>
                  <th scope="row">{t('ps.total')}</th>
                  <td className="number">{summary.runs.length}</td>
                  {summary.items.map((i) => <td key={i.key} className="number">{summary.totals.items[i.key] ? formatAmount(summary.totals.items[i.key]!.amount) : '—'}</td>)}
                  <td className="number">{formatAmount(summary.totals.grossPay)}</td>
                  <td className="number">{formatAmount(summary.totals.employeeDeductions)}</td>
                  <td className="number">{formatAmount(summary.totals.employerContributions)}</td>
                  <td className="number"><strong>{formatAmount(summary.totals.netPay)}</strong></td>
                  <td />
                </tr>
              </tfoot>
            </table>
          </div>
        </>
      )}
    </section>
  );
}
