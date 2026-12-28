'use client';

import { Printer } from 'lucide-react';
import Link from 'next/link';
import { useEffect, useState } from 'react';
import { useLocale } from './LocaleProvider';
import { PageHeader } from './PageHeader';
import { Sidebar } from './Sidebar';
import { useSession } from './SessionProvider';
import { SessionNotice } from './SessionNotice';
import { errorText } from '../lib/api-error';
import { canOpen } from '../lib/access';
import { formatAmount, isNegativeAmount } from '../lib/amounts';
import { FORECAST_WEEKS, getCashForecast, goesNegative, hasRecurring, isQuiet, payrollOwed, type CashForecast, type ForecastBucket } from '../lib/cash-forecast';
import { localToday } from '../lib/periods';

/** What comes in and goes out of the cash and bank accounts, week by week, from open invoices and draft payment runs. */
export function CashForecastScreen() {
  const { token, entityId, access } = useSession();
  const { t } = useLocale();
  const [asOf, setAsOf] = useState(() => localToday(new Date()));
  const [weeks, setWeeks] = useState<number>(13);
  const [currency, setCurrency] = useState<string | undefined>(undefined);
  const [forecast, setForecast] = useState<CashForecast | null>(null);
  const [error, setError] = useState('');

  useEffect(() => {
    if (!entityId || !asOf || !canOpen('/cash/forecast', access)) return;
    let current = true;
    setError('');
    getCashForecast(token, entityId, { asOf, weeks, ...(currency ? { currency } : {}) }).then(
      (f) => { if (current) setForecast(f); },
      (e: unknown) => { if (current) setError(errorText(e, t, t('cf.loadFailed'))); },
    );
    return () => { current = false; };
  }, [token, entityId, access, asOf, weeks, currency, t]);

  if (!canOpen('/cash/forecast', access)) {
    return (
      <div className="shell">
        <Sidebar active="cash-forecast" />
        <main className="main"><PageHeader screen="cash-forecast" title="Cash forecast" /></main>
      </div>
    );
  }

  const money = (value: string, currency?: string) => (
    <bdi dir="ltr" className={isNegativeAmount(value) ? 'tone-text-danger' : undefined}>{formatAmount(value)}{currency ? ` ${currency}` : ''}</bdi>
  );
  // A week's dates read left to right in both languages.
  const period = (b: ForecastBucket) => (b.kind === 'overdue'
    ? t('cf.overdue')
    : b.kind === 'later' ? t('cf.later', { date: b.from ?? '' }) : <bdi dir="ltr">{b.from} – {b.to}</bdi>);

  return (
    <div className="shell">
      <Sidebar active="cash-forecast" />
      <main className="main">
        <PageHeader screen="cash-forecast" title="Cash forecast" actionsClassName="no-print" actions={<>
          <button type="button" className="button secondary" disabled={!forecast} onClick={() => globalThis.print()}><Printer size={16} aria-hidden="true" /> {t('report.print')}</button>
          <Link className="button secondary" href="/cash">{t('cf.cash')}</Link>
        </>} />
        <SessionNotice />
        {error && <p className="error" role="alert">{error}</p>}

        <section className="panel">
          {forecast && <h2 className="print-only">{t('cf.printHeading', { date: forecast.asOf, weeks: String(forecast.weeks), currency: forecast.currency })}</h2>}
          <form className="inline-form no-print" onSubmit={(e) => e.preventDefault()}>
            <label htmlFor="cf-as-of">{t('cf.asOf')}</label>
            <input id="cf-as-of" type="date" value={asOf} onChange={(e) => setAsOf(e.target.value)} />
            <label htmlFor="cf-weeks">{t('cf.weeks')}</label>
            <select id="cf-weeks" value={weeks} onChange={(e) => setWeeks(Number(e.target.value))}>
              {FORECAST_WEEKS.map((w) => <option key={w} value={w}>{t('cf.weeksValue', { weeks: w })}</option>)}
            </select>
            <label htmlFor="cf-currency">{t('cf.currency')}</label>
            <select id="cf-currency" value={forecast?.currency ?? currency ?? ''} onChange={(e) => setCurrency(e.target.value)}>
              {(forecast?.currencies ?? []).map((c) => <option key={c} value={c}>{c}</option>)}
            </select>
          </form>
          <p className="muted">{t('cf.intro')}</p>
          {!forecast && !error && <p className="empty">{t('cf.loading')}</p>}
          {forecast && (
            <>
              <dl className="facts">
                <div>
                  <dt>{t('cf.opening', { date: forecast.asOf })}</dt>
                  <dd className="number">{money(forecast.opening.total, forecast.currency)}</dd>
                </div>
                <div>
                  <dt>{t('cf.lowest')}</dt>
                  <dd className="number">{money(forecast.lowest.closing, forecast.currency)}
                    {forecast.lowest.from && <span className="muted"> · {t('cf.from', { date: forecast.lowest.from })}</span>}</dd>
                </div>
                <div>
                  <dt>{t('cf.end')}</dt>
                  <dd className="number">{money(forecast.buckets[forecast.buckets.length - 1]?.closing ?? forecast.opening.total, forecast.currency)}</dd>
                </div>
              </dl>
              {goesNegative(forecast) && <p className="warning-text" role="note">{t('cf.negative', { currency: forecast.currency, date: forecast.lowest.from ?? forecast.asOf })}</p>}
              {forecast.opening.accounts.length === 0
                ? <p className="muted">{t('cf.noAccounts', { currency: forecast.currency })}</p>
                : <p className="muted">{t('cf.accounts', { accounts: forecast.opening.accounts.map((a) => `${a.codes.join(' / ')} ${formatAmount(a.balance)}`).join(t('per.sep')) })}</p>}
              <div className="table-wrap">
                <table>
                  <thead>
                    <tr>
                      <th>{t('cf.col.period')}</th><th className="number">{t('cf.col.in')}</th><th className="number">{t('cf.col.out')}</th>
                      <th className="number">{t('cf.col.runs')}</th><th className="number">{t('cf.col.net')}</th><th className="number">{t('cf.col.closing')}</th>
                    </tr>
                  </thead>
                  <tbody>
                    <tr className="statement-carried">
                      <td>{t('cf.openingRow')}</td><td /><td /><td /><td />
                      <td className="number">{money(forecast.opening.total)}</td>
                    </tr>
                    {forecast.buckets.map((b) => (
                      <tr key={`${b.kind}-${b.from ?? ''}`} className={isQuiet(b) ? 'muted' : undefined}>
                        <td className="nowrap">{period(b)}</td>
                        <td className="number">
                          {money(b.receipts)}{b.receiptCount > 0 && <span className="muted"> ({b.receiptCount})</span>}
                          {hasRecurring(b.recurringReceipts) && <div className="muted cell-note">{t('cf.ofRecurring', { amount: formatAmount(b.recurringReceipts!) })}</div>}
                        </td>
                        <td className="number">
                          {money(b.payments)}{b.paymentCount > 0 && <span className="muted"> ({b.paymentCount})</span>}
                          {hasRecurring(b.recurringPayments) && <div className="muted cell-note">{t('cf.ofRecurring', { amount: formatAmount(b.recurringPayments!) })}</div>}
                          {hasRecurring(b.payroll) && <div className="muted cell-note">{t('cf.ofPayroll', { amount: formatAmount(b.payroll!) })}</div>}
                          {hasRecurring(b.claims) && <div className="muted cell-note">{t('cf.ofClaims', { amount: formatAmount(b.claims!) })}</div>}
                        </td>
                        <td className="number">{money(b.paymentRuns)}</td>
                        <td className="number">{money(b.net)}</td>
                        <td className="number"><strong>{money(b.closing)}</strong></td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              {(() => {
                const owed = payrollOwed(forecast);
                return owed && (
                  <p className="warning-text" role="note">
                    {t('cf.payrollOwed', { deductions: `${formatAmount(owed.deductions)} ${forecast.currency}`, contributions: `${formatAmount(owed.contributions)} ${forecast.currency}` })}
                  </p>
                );
              })()}
              <p className="muted">{t('cf.notIncluded')}</p>
            </>
          )}
        </section>
      </main>
    </div>
  );
}
