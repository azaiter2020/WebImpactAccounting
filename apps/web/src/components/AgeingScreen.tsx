'use client';

import { errorText } from '../lib/api-error';
import { ChevronDown, ChevronRight, Download, FileText, Printer } from 'lucide-react';
import Link from 'next/link';
import { Fragment, useEffect, useState } from 'react';
import { EmptyState } from './EmptyState';
import { useLocale } from './LocaleProvider';
import { PageHeader } from './PageHeader';
import { SessionNotice } from './SessionNotice';
import { useSession } from './SessionProvider';
import { Sidebar } from './Sidebar';
import { canOpen } from '../lib/access';
import { CreditLossPanel } from './CreditLossPanel';
import {
  AGE_BASES, ageingCsv, bandLabel, getAgeing, getAgeingInvoices, overdueShare, parseEdges,
  type AgeBasis, type AgeingInvoices, type AgeingReport, type AgeingRow, type AgeingSide,
} from '../lib/ageing';
import { formatAmount, formatDeducted, isNegativeAmount } from '../lib/amounts';
import { localToday } from '../lib/periods';
import { isZeroAmount, statementHref } from '../lib/statements';

const DEFAULT_EDGES = '30,60,90';

/**
 * What customers owe (ar) or what is owed to suppliers (ap), by how old it is,
 * on a date: counted from the due date or the invoice date, in bands of days the
 * user can set. A row opens on the party's open invoices, each linking to the invoice.
 */
export function AgeingScreen({ side }: { side: AgeingSide }) {
  const { token, entityId, access } = useSession();
  const { locale, t } = useLocale();
  const [asOf, setAsOf] = useState(() => localToday(new Date()));
  const [currency, setCurrency] = useState('');
  const [basis, setBasis] = useState<AgeBasis>('DUE_DATE');
  const [edgesText, setEdgesText] = useState(DEFAULT_EDGES);
  const [edges, setEdges] = useState(DEFAULT_EDGES);
  const [report, setReport] = useState<AgeingReport | null>(null);
  const [error, setError] = useState('');
  /** Open rows (party|currency) and the invoices loaded for each party. */
  const [openRows, setOpenRows] = useState<Set<string>>(new Set());
  const [details, setDetails] = useState<Record<string, AgeingInvoices | 'loading' | { error: string }>>({});
  const screen = side === 'ar' ? 'ar-ageing' : 'ap-ageing';
  const canStatement = canOpen(`/${side}/statement`, access);
  const canInvoices = canOpen(`/${side}/invoices`, access);
  const edgesValid = parseEdges(edgesText) !== null;

  useEffect(() => {
    if (!token || !entityId || !/^\d{4}-\d{2}-\d{2}$/.test(asOf)) return;
    let current = true;
    setError('');
    setOpenRows(new Set());
    setDetails({});
    getAgeing(token, entityId, side, { asOf, currency: currency || undefined, basis, edges }).then(
      (r) => { if (current) setReport(r); },
      (e: unknown) => { if (current) setError(errorText(e, t, t('fail.loadTheAgeing'))); },
    );
    return () => { current = false; };
  }, [token, entityId, side, asOf, currency, basis, edges, t]);

  const currencies = report ? [...new Set(report.rows.map((r) => r.currency))] : [];
  const money = (value: string) => <bdi dir="ltr">{formatAmount(value)}</bdi>;
  const unapplied = (value: string) => (isZeroAmount(value) ? '' : <bdi dir="ltr">{formatDeducted(value)}</bdi>);
  const bandHeadings = report ? report.bands.map((b) => bandLabel(b, t)) : [];
  const lastBand = report ? report.bands.length - 1 : 0;
  const rowKey = (r: AgeingRow) => `${r.partyId}|${r.currency}`;
  const partyName = (p: { name: string; nameAr: string | null }) => (locale === 'ar' && p.nameAr ? p.nameAr : p.name);

  function applyEdges() {
    const parsed = parseEdges(edgesText);
    if (parsed) setEdges(parsed.join(','));
  }

  async function toggle(row: AgeingRow) {
    const key = rowKey(row);
    const next = new Set(openRows);
    if (next.has(key)) {
      next.delete(key);
      setOpenRows(next);
      return;
    }
    next.add(key);
    setOpenRows(next);
    if (details[row.partyId] || !report) return;
    setDetails((d) => ({ ...d, [row.partyId]: 'loading' }));
    try {
      const invoices = await getAgeingInvoices(token, entityId, side, row.partyId, { asOf: report.asOf, basis: report.basis, edges });
      setDetails((d) => ({ ...d, [row.partyId]: invoices }));
    } catch (e) {
      setDetails((d) => ({ ...d, [row.partyId]: { error: errorText(e, t, t('fail.loadTheInvoices')) } }));
    }
  }

  function exportCsv() {
    if (!report) return;
    const csv = ageingCsv(report, {
      party: t(`age.${side}.party`), code: t('age.code'), currency: t('print.currency'), bands: bandHeadings,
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

  /** The invoices under an open row: each in its band's column. */
  function invoiceRows(row: AgeingRow) {
    const found = details[row.partyId];
    const span = (report?.bands.length ?? 0) + 3 + (canStatement ? 1 : 0);
    if (!found || found === 'loading') return <tr className="ageing-detail"><td colSpan={span} className="muted">{t('age.loadingInvoices')}</td></tr>;
    if ('error' in found) return <tr className="ageing-detail"><td colSpan={span} className="error">{found.error}</td></tr>;
    const invoices = found.invoices.filter((i) => i.currency === row.currency);
    if (invoices.length === 0) return <tr className="ageing-detail"><td colSpan={span} className="muted">{t(`age.${side}.noOpenInvoices`)}</td></tr>;
    return invoices.map((i) => (
      <tr key={i.invoiceId} className="ageing-detail">
        <td>
          {canInvoices
            ? <Link href={`/${side}/invoices?id=${encodeURIComponent(i.invoiceId)}`}><bdi>{i.invoiceNumber}</bdi></Link>
            : <bdi>{i.invoiceNumber}</bdi>}
          <div className="muted small">
            {t('age.invoiceDates', { date: i.invoiceDate, due: i.dueDate })} · {i.days > 0 ? t(found.basis === 'DUE_DATE' ? 'age.daysLate' : 'age.daysOld', { days: i.days }) : t('age.notDue')}
          </div>
        </td>
        <td />
        {found.bands.map((_, b) => <td key={b} className="number">{b === i.band ? money(i.open) : ''}</td>)}
        <td /><td />
        {canStatement && <td className="no-print" />}
      </tr>
    ));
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
        <section className="panel ageing-options no-print" aria-label={t('age.options')}>
          <label>
            {t('age.basis')}
            <select value={basis} onChange={(e) => setBasis(e.target.value as AgeBasis)}>
              {AGE_BASES.map((b) => <option key={b} value={b}>{t(`age.basis.${b}`)}</option>)}
            </select>
          </label>
          <label>
            {t('age.bands')}
            <input value={edgesText} inputMode="numeric" dir="ltr" aria-invalid={!edgesValid} aria-describedby="age-bands-hint"
              onChange={(e) => setEdgesText(e.target.value)} onBlur={applyEdges}
              onKeyDown={(e) => { if (e.key === 'Enter') applyEdges(); }} />
          </label>
          <p id="age-bands-hint" className={edgesValid ? 'muted small' : 'error small'}>{t(edgesValid ? 'age.bandsHint' : 'err.validation_age_bands')}</p>
        </section>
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
                  <div className="ageing-card-note">{share !== null ? t('age.lateShare', { share }) : isNegativeAmount(total.total) ? t(`age.${side}.inCredit`) : t('age.nothingOwed')}</div>
                </div>
              );
            })}
          </section>
        )}

        {report && (
          <section className="panel">
            <h2 className="print-only">{t(`age.${side}.title`, { date: report.asOf })} · {t(`age.basis.${report.basis}`)}</h2>
            {report.rows.length === 0 ? (
              <EmptyState icon={FileText} title={t(`age.${side}.none`, { date: report.asOf })} />
            ) : (
              <div className="table-wrap">
                <table className="report-table ageing-table">
                  <thead>
                    <tr>
                      <th>{t(`age.${side}.party`)}</th><th>{t('print.currency')}</th>
                      {bandHeadings.map((label, b) => <th key={b} className="number">{label}</th>)}
                      <th className="number">{t(`age.${side}.unapplied`)}</th><th className="number">{t('age.balance')}</th>
                      {canStatement && <th className="no-print"><span className="visually-hidden">{t('age.statement')}</span></th>}
                    </tr>
                  </thead>
                  {report.totals.map((total) => (
                    <tbody key={total.currency}>
                      {report.rows.filter((r) => r.currency === total.currency).map((r) => {
                        const open = openRows.has(rowKey(r));
                        return (
                          <Fragment key={rowKey(r)}>
                            <tr className={open ? 'ageing-open' : undefined}>
                              <td>
                                <button type="button" className="link-button ageing-toggle" aria-expanded={open}
                                  aria-label={t(open ? 'age.hideInvoices' : 'age.showInvoices', { name: partyName(r) })} onClick={() => void toggle(r)}>
                                  {open ? <ChevronDown size={14} aria-hidden="true" /> : <ChevronRight size={14} aria-hidden="true" className="flip-rtl" />}
                                  <span className="account-code">{r.code}</span>
                                </button>
                                <div className="cell-title">
                                  {partyName(r)}
                                  {r.hold && <> <span className="tag warn" title={r.hold}>{t(`hold.${side}.tag`)}</span></>}
                                </div>
                              </td>
                              <td>{r.currency}</td>
                              {r.byBand.map((amount, b) => (
                                <td key={b} className={`number${b === lastBand && !isZeroAmount(amount) ? ' ageing-late' : ''}`}>{isZeroAmount(amount) ? '' : money(amount)}</td>
                              ))}
                              <td className="number">{unapplied(r.unapplied)}</td>
                              <td className="number"><strong>{money(r.total)}</strong></td>
                              {canStatement && (
                                <td className="row-actions no-print">
                                  <Link className="icon-button" href={statementHref(side, r.partyId, { from: `${report.asOf.slice(0, 4)}-01-01`, to: report.asOf, currency: r.currency })}
                                    title={t('stmt.open', { name: r.name })} aria-label={t('stmt.open', { name: r.name })}><FileText size={16} aria-hidden="true" /></Link>
                                </td>
                              )}
                            </tr>
                            {open && invoiceRows(r)}
                          </Fragment>
                        );
                      })}
                      <tr className="ageing-total">
                        <td>{t('age.total')}</td><td>{total.currency}</td>
                        {total.byBand.map((amount, b) => <td key={b} className="number">{money(amount)}</td>)}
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
        {side === 'ar' && token && entityId && <CreditLossPanel token={token} entityId={entityId} access={access} />}
      </main>
    </div>
  );
}
