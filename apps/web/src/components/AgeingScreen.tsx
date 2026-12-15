'use client';

import { Download, FileText, Printer } from 'lucide-react';
import Link from 'next/link';
import { useEffect, useState } from 'react';
import { EmptyState } from './EmptyState';
import { useLocale } from './LocaleProvider';
import { PageHeader } from './PageHeader';
import { SessionNotice } from './SessionNotice';
import { useSession } from './SessionProvider';
import { Sidebar } from './Sidebar';
import { canOpen } from '../lib/access';
import { ageingCsv, getAgeing, overdueShare, type AgeingReport, type AgeingSide } from '../lib/ageing';
import { formatAmount } from '../lib/amounts';
import { localToday } from '../lib/periods';
import { AGE_BUCKETS, AGE_LABEL, isZeroAmount, statementHref } from '../lib/statements';

const message = (e: unknown, fallback: string) => (e instanceof Error ? e.message : fallback);

/** What customers owe (ar) or what is owed to suppliers (ap), by how late it is, on a date. */
export function AgeingScreen({ side }: { side: AgeingSide }) {
  const { token, entityId, access } = useSession();
  const { locale, t } = useLocale();
  const [asOf, setAsOf] = useState(() => localToday(new Date()));
  const [currency, setCurrency] = useState('');
  const [report, setReport] = useState<AgeingReport | null>(null);
  const [error, setError] = useState('');
  const screen = side === 'ar' ? 'ar-ageing' : 'ap-ageing';
  const canStatement = side === 'ar' && canOpen('/ar/statement', access);

  useEffect(() => {
    if (!token || !entityId || !/^\d{4}-\d{2}-\d{2}$/.test(asOf)) return;
    let current = true;
    setError('');
    getAgeing(token, entityId, side, asOf, currency || undefined).then(
      (r) => { if (current) setReport(r); },
      (e: unknown) => { if (current) setError(message(e, 'Unable to load the ageing')); },
    );
    return () => { current = false; };
  }, [token, entityId, side, asOf, currency]);

  const currencies = report ? [...new Set(report.rows.map((r) => r.currency))] : [];
  const money = (value: string) => <bdi dir="ltr">{formatAmount(value)}</bdi>;
  const unapplied = (value: string) => (isZeroAmount(value) ? '' : <bdi dir="ltr">−{formatAmount(value)}</bdi>);

  function exportCsv() {
    if (!report) return;
    const csv = ageingCsv(report, {
      party: t(`age.${side}.party`), code: t('age.code'), currency: t('print.currency'),
      buckets: Object.fromEntries(AGE_BUCKETS.map((b) => [b, t(AGE_LABEL[b])])) as Record<(typeof AGE_BUCKETS)[number], string>,
      unapplied: t(`age.${side}.unapplied`), total: t('age.balance'), totals: t('age.total'),
    });
    const blob = new globalThis.Blob([String.fromCharCode(0xfeff), csv], { type: 'text/csv;charset=utf-8' });
    const url = globalThis.URL.createObjectURL(blob);
    const link = globalThis.document.createElement('a');
    link.href = url;
    link.download = `${side === 'ar' ? 'receivables' : 'payables'}-ageing-${report.asOf}.csv`;
    link.click();
    globalThis.URL.revokeObjectURL(url);
  }

  return (
    <div className="shell">
      <Sidebar active={screen} />
      <main className="main">
        <PageHeader screen={screen} title={side === 'ar' ? 'Receivables ageing' : 'Payables ageing'} actionsClassName="no-print"
          actions={<>
            <label className="inline-form">{t('age.asOf')} <input type="date" value={asOf} onChange={(e) => setAsOf(e.target.value)} /></label>
            <select aria-label={t('print.currency')} value={currency} onChange={(e) => setCurrency(e.target.value)}>
              <option value="">{t('age.allCurrencies')}</option>
              {[...new Set([...currencies, ...(currency ? [currency] : [])])].sort().map((c) => <option key={c} value={c}>{c}</option>)}
            </select>
            <button className="button secondary" type="button" disabled={!report || report.rows.length === 0} onClick={exportCsv}>
              <Download size={16} aria-hidden="true" /> {t('age.csv')}
            </button>
            <button className="button secondary" type="button" disabled={!report} onClick={() => globalThis.print()}>
              <Printer size={16} aria-hidden="true" /> {t('age.print')}
            </button>
          </>} />

        <SessionNotice />
        {error && <p className="error" role="alert">{error}</p>}
        {!report && !error && <p className="muted" role="status">{t('age.loading')}</p>}

        {report && report.totals.length > 0 && (
          <section className="ageing-summary" aria-label={t('age.summary')}>
            {report.totals.map((total) => {
              const share = overdueShare(total);
              return (
                <div key={total.currency} className="ageing-card">
                  <div className="ageing-card-label">{t(`age.${side}.owed`, { currency: total.currency })}</div>
                  <div className="ageing-card-value">{money(total.total)}</div>
                  <div className="ageing-card-note">{share !== null ? t('age.lateShare', { share }) : Number(total.total) < 0 ? t(`age.${side}.inCredit`) : t('age.nothingOwed')}</div>
                </div>
              );
            })}
          </section>
        )}

        {report && (
          <section className="panel">
            <h2 className="print-only">{t(`age.${side}.title`, { date: report.asOf })}</h2>
            {report.rows.length === 0 ? (
              <EmptyState icon={FileText} title={t(`age.${side}.none`, { date: report.asOf })} />
            ) : (
              <div className="table-wrap">
                <table className="report-table ageing-table">
                  <thead>
                    <tr>
                      <th>{t(`age.${side}.party`)}</th><th>{t('print.currency')}</th>
                      {AGE_BUCKETS.map((b) => <th key={b} className="number">{t(AGE_LABEL[b])}</th>)}
                      <th className="number">{t(`age.${side}.unapplied`)}</th><th className="number">{t('age.balance')}</th>
                      {canStatement && <th className="no-print"><span className="visually-hidden">{t('age.statement')}</span></th>}
                    </tr>
                  </thead>
                  {report.totals.map((total) => (
                    <tbody key={total.currency}>
                      {report.rows.filter((r) => r.currency === total.currency).map((r) => (
                        <tr key={`${r.partyId}-${r.currency}`}>
                          <td><span className="account-code">{r.code}</span><div className="cell-title">{locale === 'ar' && r.nameAr ? r.nameAr : r.name}</div></td>
                          <td>{r.currency}</td>
                          {AGE_BUCKETS.map((b) => (
                            <td key={b} className={`number${b === 'over90' && !isZeroAmount(r.over90) ? ' ageing-late' : ''}`}>{isZeroAmount(r[b]) ? '' : money(r[b])}</td>
                          ))}
                          <td className="number">{unapplied(r.unapplied)}</td>
                          <td className="number"><strong>{money(r.total)}</strong></td>
                          {canStatement && (
                            <td className="row-actions no-print">
                              <Link className="icon-button" href={statementHref(r.partyId, { from: `${report.asOf.slice(0, 4)}-01-01`, to: report.asOf, currency: r.currency })}
                                title={t('stmt.open', { name: r.name })} aria-label={t('stmt.open', { name: r.name })}><FileText size={16} aria-hidden="true" /></Link>
                            </td>
                          )}
                        </tr>
                      ))}
                      <tr className="ageing-total">
                        <td>{t('age.total')}</td><td>{total.currency}</td>
                        {AGE_BUCKETS.map((b) => <td key={b} className="number">{money(total[b])}</td>)}
                        <td className="number">{unapplied(total.unapplied)}</td>
                        <td className="number">{money(total.total)}</td>
                        {canStatement && <td className="no-print" />}
                      </tr>
                    </tbody>
                  ))}
                </table>
              </div>
            )}
          </section>
        )}
      </main>
    </div>
  );
}
