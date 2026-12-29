'use client';

import { useCallback, useEffect, useState } from 'react';
import { Receipt } from 'lucide-react';
import { formatAmount } from '../lib/amounts';
import type { MessageKey } from '../lib/i18n';
import { localToday } from '../lib/periods';
import { loadTaxSummary, quarterOf, type TaxSummary } from '../lib/tax-summary';
import { RECOVERABILITY } from '../lib/tax-codes';
import { useLatest, type useLoads } from '../lib/use-loads';
import { EmptyState } from './EmptyState';
import { useLocale } from './LocaleProvider';

const DIRECTIONS = ['OUTPUT', 'INPUT', 'WHT'];

/** Tax on posted invoices and credit notes over a period, by direction and by tax code. `settle`: the page's own (use-loads.ts). */
export function TaxSummaryPanel({ token, entityId, settle }: { token: string; entityId: string; settle: ReturnType<typeof useLoads>['settle'] }) {
  const { t, locale } = useLocale();
  const [period, setPeriod] = useState(() => quarterOf(localToday(new Date())));
  const [tax, setTax] = useState<TaxSummary | null>(null);
  const begin = useLatest();
  const valid = period.from !== '' && period.to !== '' && period.from <= period.to;

  const load = useCallback(async () => {
    if (!entityId || !valid) return;
    const latest = begin();
    // The figures of another company or period must not stand under the new dates.
    setTax(null);
    const found = await settle('tax-summary', loadTaxSummary(token, entityId, period.from, period.to), null);
    if (latest()) setTax(found ?? { summary: [], byCode: [], withoutCode: [], untaxed: [] });
  }, [token, entityId, period, valid, settle, begin]);
  useEffect(() => { void load(); }, [load]);

  const direction = (value: string) => (DIRECTIONS.includes(value) ? t(`p4.dir.${value}` as MessageKey) : value);
  const recoverable = (value: string | null | undefined) => (value && (RECOVERABILITY as readonly string[]).includes(value) ? t(`tax.rec.${value}` as MessageKey) : '');

  return (
    <section className="panel">
      <h2>{t('p4.taxSummary')}</h2>
      <p className="muted">{t('p4.taxExplain')}</p>
      <div className="form">
        <div className="field">
          <label htmlFor="tax-from">{t('rep.from')}</label>
          <input id="tax-from" type="date" value={period.from} onChange={(e) => setPeriod((p) => ({ ...p, from: e.target.value }))} />
        </div>
        <div className="field">
          <label htmlFor="tax-to">{t('rep.to')}</label>
          <input id="tax-to" type="date" value={period.to} onChange={(e) => setPeriod((p) => ({ ...p, to: e.target.value }))} />
        </div>
      </div>
      {!valid && <p className="error" role="alert">{t('p4.taxPeriod')}</p>}
      {valid && entityId && !tax && <p className="muted" role="status">{t('rep.loading')}</p>}
      {valid && (tax || !entityId) && (tax?.summary.length ?? 0) === 0 && <EmptyState icon={Receipt} title={t('p4.noTax')}>{t('p4.noTaxBody')}</EmptyState>}
      {valid && tax && tax.summary.length > 0 && (
        <>
          <div className="table-wrap">
            <table>
              <thead><tr><th>{t('p4.col.direction')}</th><th className="number">{t('p4.col.taxable')}</th><th className="number">{t('p4.col.tax')}</th></tr></thead>
              <tbody>{tax.summary.map((row) => (
                <tr key={row.direction}><td>{direction(row.direction)}</td><td className="number">{formatAmount(row.taxable_amount)}</td><td className="number">{formatAmount(row.tax_amount)}</td></tr>
              ))}</tbody>
            </table>
          </div>
          {tax.byCode.length + tax.withoutCode.length > 0 && (
            <>
              <h3 className="editor-subhead">{t('tax.byCode')}</h3>
              <div className="table-wrap">
                <table>
                  <thead><tr><th>{t('p4.col.direction')}</th><th>{t('tax.col.code')}</th><th className="number">{t('tax.col.rate')}</th><th>{t('tax.col.box')}</th><th>{t('tax.col.recoverability')}</th><th className="number">{t('tax.col.count')}</th><th className="number">{t('p4.col.taxable')}</th><th className="number">{t('p4.col.tax')}</th></tr></thead>
                  <tbody>
                    {tax.byCode.map((row) => (
                      <tr key={`${row.direction}-${row.tax_code_id}`}>
                        <td>{direction(row.direction)}</td>
                        <td><span className="account-code">{row.tax_code}</span> {locale === 'ar' && row.name_ar ? row.name_ar : row.name_en}</td>
                        <td className="number">{Number(row.rate)}%</td>
                        <td>{row.reporting_box}</td>
                        <td>{recoverable(row.recoverability)}</td>
                        <td className="number">{row.transactions}</td>
                        <td className="number">{formatAmount(row.taxable_amount)}</td>
                        <td className="number">{formatAmount(row.tax_amount)}</td>
                      </tr>
                    ))}
                    {tax.withoutCode.map((row) => (
                      <tr key={`${row.direction}-none`}>
                        <td>{direction(row.direction)}</td><td><strong>{t('p4.taxNoCode')}</strong></td><td /><td /><td />
                        <td className="number">{row.transactions}</td>
                        <td className="number">{formatAmount(row.taxable_amount)}</td>
                        <td className="number">{formatAmount(row.tax_amount)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </>
          )}
          {tax.withoutCode.length > 0 && <p className="muted">{t('p4.taxNoCodeHint')}</p>}
        </>
      )}
      {valid && tax?.untaxed.map((row) => (
        <p key={row.direction} className="muted">{t('p4.taxUntaxed', { direction: direction(row.direction), amount: formatAmount(row.net_amount), count: row.transactions })}</p>
      ))}
    </section>
  );
}
