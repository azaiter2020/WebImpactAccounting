'use client';

import { Download } from 'lucide-react';
import Link from 'next/link';
import { FormEvent, useCallback, useEffect, useState } from 'react';
import { useLocale } from './LocaleProvider';
import { PageHeader } from './PageHeader';
import { SessionNotice } from './SessionNotice';
import { useSession } from './SessionProvider';
import { Sidebar } from './Sidebar';
import { errorText } from '../lib/api-error';
import { formatAmount } from '../lib/amounts';
import type { Kind } from '../lib/ar-ap';
import { saveText } from '../lib/audit';
import { changeText, getPartySales, monthStart, partySalesCsv, shareText, type PartySales } from '../lib/party-sales';
import { localToday } from '../lib/periods';
import { statementHref } from '../lib/statements';

/**
 * Sales by customer ('ar') or purchases by supplier ('ap') over a period, in the company's currency:
 * posted invoices less posted credit notes, before tax, biggest first, beside the period before.
 */
export function PartySalesScreen({ kind }: { kind: Kind }) {
  const { token, entityId } = useSession();
  const { locale, t } = useLocale();
  const screen = kind === 'ar' ? 'ar-sales' : 'ap-purchases';
  const today = localToday(new Date());
  const [from, setFrom] = useState(monthStart(today));
  const [to, setTo] = useState(today);
  const [report, setReport] = useState<PartySales | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const load = useCallback(async (start: string, end: string) => {
    if (!token || !entityId) return;
    setBusy(true);
    setError('');
    try {
      setReport(await getPartySales(token, entityId, kind, start, end));
    } catch (e) {
      setReport(null);
      setError(errorText(e, t, t(kind === 'ar' ? 'psales.ar.failed' : 'psales.ap.failed')));
    } finally {
      setBusy(false);
    }
  }, [token, entityId, kind, t]);

  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(() => { void load(from, to); }, [load]);

  function show(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    void load(from, to);
  }

  function exportCsv() {
    if (!report) return;
    const csv = partySalesCsv(report, {
      code: t('psales.code'), party: t(`inv.${kind}.party`), invoices: t('psales.invoices'), invoiced: t('psales.invoiced'), credited: t('psales.credited'),
      net: t(`psales.${kind}.net`), tax: t('psales.tax'), previous: t('psales.previous'), totals: t('psales.totals'),
    }, locale === 'ar');
    saveText(`${kind === 'ar' ? 'sales-by-customer' : 'purchases-by-supplier'}-${report.from}-${report.to}.csv`, csv);
  }

  const name = (r: { name: string; nameAr: string | null }) => (locale === 'ar' && r.nameAr ? r.nameAr : r.name);
  const cur = report?.currency ?? '';
  const change = (net: string, previous: string) => {
    const text = changeText(net, previous);
    if (!text) return <span className="muted">—</span>;
    return <span className={text.startsWith('-') ? 'tone-text-danger' : undefined}><bdi>{text}</bdi></span>;
  };

  return (
    <div className="shell">
      <Sidebar active={screen} />
      <main className="main">
        <PageHeader screen={screen} title={t(`psales.${kind}.title`)} actionsClassName="no-print"
          actions={
            <button className="button secondary" type="button" disabled={!report || report.rows.length === 0} onClick={exportCsv}>
              <Download size={16} aria-hidden="true" /> {t('psales.csv')}
            </button>
          } />
        <SessionNotice />

        <section className="panel no-print">
          <form className="inline-form" onSubmit={show}>
            <label htmlFor="psales-from">{t('psales.from')}</label>
            <input id="psales-from" type="date" required value={from} max={to || undefined} onChange={(e) => setFrom(e.target.value)} />
            <label htmlFor="psales-to">{t('psales.to')}</label>
            <input id="psales-to" type="date" required value={to} min={from || undefined} onChange={(e) => setTo(e.target.value)} />
            <button className="button" type="submit" disabled={busy || !entityId}>{t('psales.show')}</button>
          </form>
          <p className="muted">{t(`psales.${kind}.intro`)}</p>
        </section>

        {error && <p className="error" role="alert">{error}</p>}
        {busy && !report && <p className="muted" role="status">{t('print.loading')}</p>}

        {report && (
          <section className="panel" aria-labelledby="psales-heading">
            <h2 id="psales-heading">{t('psales.period', { from: report.from, to: report.to })}</h2>
            <p className="muted">{t('psales.previousPeriod', { from: report.previousFrom, to: report.previousTo })}{cur ? ` ${t('psales.inCurrency', { currency: cur })}` : ''}</p>
            {report.rows.length === 0 ? <p className="empty">{t(`psales.${kind}.none`)}</p> : (
              <div className="table-wrap">
                <table>
                  <thead>
                    <tr>
                      <th>{t(`inv.${kind}.party`)}</th>
                      <th className="number">{t('psales.invoices')}</th><th className="number">{t('psales.invoiced')}</th><th className="number">{t('psales.credited')}</th>
                      <th className="number">{t(`psales.${kind}.net`)}</th><th className="number">{t('psales.share')}</th>
                      <th className="number">{t('psales.previous')}</th><th className="number">{t('psales.change')}</th><th>{t('psales.last')}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {report.rows.map((r) => (
                      <tr key={r.partyId}>
                        <td><span className="account-code">{r.code}</span> <Link href={statementHref(kind, r.partyId, { from: report.from, to: report.to })}>{name(r)}</Link></td>
                        <td className="number">{r.invoices}</td>
                        <td className="number">{formatAmount(r.invoiced)}</td>
                        <td className="number">{r.credits > 0 ? formatAmount(r.credited) : <span className="muted">—</span>}</td>
                        <td className="number"><strong>{formatAmount(r.net)}</strong></td>
                        <td className="number">{shareText(r.net, report.totals.net) ?? '—'}</td>
                        <td className="number">{formatAmount(r.previousNet)}</td>
                        <td className="number">{change(r.net, r.previousNet)}</td>
                        <td className="nowrap"><bdi>{r.lastInvoice ?? '—'}</bdi></td>
                      </tr>
                    ))}
                  </tbody>
                  <tfoot>
                    <tr>
                      <th scope="row">{t('psales.totals')}</th>
                      <td className="number">{report.totals.invoices}</td>
                      <td className="number">{formatAmount(report.totals.invoiced)}</td>
                      <td className="number">{formatAmount(report.totals.credited)}</td>
                      <td className="number"><strong>{formatAmount(report.totals.net)} {cur}</strong></td>
                      <td />
                      <td className="number">{formatAmount(report.totals.previousNet)}</td>
                      <td className="number">{change(report.totals.net, report.totals.previousNet)}</td>
                      <td />
                    </tr>
                  </tfoot>
                </table>
              </div>
            )}
          </section>
        )}
      </main>
    </div>
  );
}
