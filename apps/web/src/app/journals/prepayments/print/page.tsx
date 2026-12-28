'use client';

import { ArrowLeft, Printer } from 'lucide-react';
import Link from 'next/link';
import { Fragment, useEffect, useState } from 'react';
import { useLocale } from '../../../../components/LocaleProvider';
import { useSession } from '../../../../components/SessionProvider';
import { getSchedule, type ScheduleDetail } from '../../../../lib/amortization';
import { amortizationDocument } from '../../../../lib/amortization-print';
import { errorText } from '../../../../lib/api-error';
import { loadSeller, type PrintSeller } from '../../../../lib/invoice-print';

/** One prepayment or deferred income schedule, month by month, as a working paper to file. Print it or save it as a PDF. */
export default function PrintAmortizationPage() {
  const { token, entityId } = useSession();
  const { locale, t } = useLocale();
  const [id, setId] = useState<string | null | undefined>(undefined);
  const [loaded, setLoaded] = useState<{ schedule: ScheduleDetail; company: PrintSeller; currency: string } | null>(null);
  const [error, setError] = useState('');

  useEffect(() => {
    const value = new globalThis.URLSearchParams(globalThis.location.search).get('id');
    setId(value && /^[0-9a-f-]{36}$/i.test(value) ? value : null);
  }, []);

  useEffect(() => {
    if (!token || !entityId || !id) return;
    let current = true;
    Promise.all([getSchedule(token, entityId, id), loadSeller(token, entityId)])
      .then(([schedule, { seller, baseCurrency }]) => { if (current) setLoaded({ schedule, company: seller, currency: baseCurrency ?? '' }); })
      .catch((e: unknown) => { if (current) setError(errorText(e, t, t('amzprint.notFound'))); });
    return () => { current = false; };
  }, [token, entityId, id, t]);

  const doc = loaded ? amortizationDocument(loaded.schedule, loaded.company, loaded.currency, locale) : null;
  const heading = doc ? `${t(doc.title)} ${doc.code}` : null;
  // The title names the file the print dialog saves.
  useEffect(() => { if (heading) globalThis.document.title = heading; }, [heading]);
  const back = id ? `/journals/prepayments?id=${encodeURIComponent(id)}` : '/journals/prepayments';

  return (
    <main className="print-page">
      <div className="print-toolbar no-print">
        <Link className="button secondary" href={back}><ArrowLeft size={16} aria-hidden="true" className="flip-rtl" /> {t('amzprint.back')}</Link>
        <button className="button" type="button" disabled={!doc} onClick={() => globalThis.print()}>
          <Printer size={16} aria-hidden="true" /> {t('valprint.print')}
        </button>
      </div>

      {error && <p className="error" role="alert">{error}</p>}
      {id === null && <p className="muted">{t('amzprint.notFound')}</p>}
      {id && !doc && !error && <p className="muted" role="status">{t('amzprint.loading')}</p>}

      {doc && (
        <article className={`invoice-sheet receipt-sheet${doc.stamp ? ' is-draft' : ''}`} aria-label={heading ?? undefined}>
          {doc.stamp && <div className="invoice-watermark" aria-hidden="true">{t(doc.stamp)}</div>}
          <header className="invoice-head">
            <div>
              <div className="invoice-seller">{doc.company.name}</div>
              {doc.company.details.map((line) => <div key={line} className="invoice-muted">{line}</div>)}
            </div>
            <div className="receipt-title">
              <h1 className="invoice-title">{t(doc.title)}</h1>
              <div className="invoice-muted"><bdi>{doc.code}</bdi> · {t(doc.status)}</div>
            </div>
          </header>

          <dl className="receipt-facts">
            <dt>{t('amz.col.description')}</dt><dd><strong><bdi>{doc.description}</bdi></strong></dd>
            <dt>{t('amz.col.kind')}</dt><dd>{t(doc.kind)}</dd>
            <dt>{t(doc.balanceLabel)}</dt><dd><bdi>{doc.balanceAccount}</bdi></dd>
            <dt>{t(doc.plLabel)}</dt><dd><bdi>{doc.plAccount}</bdi></dd>
            <dt>{t('amz.col.amount')}</dt><dd><bdi dir="ltr">{doc.amount} {doc.currency}</bdi></dd>
            <dt>{t('amz.col.months')}</dt><dd>{t('amzprint.monthsValue', { n: String(doc.months) })} <bdi dir="ltr">{doc.from}</bdi> – <bdi dir="ltr">{doc.to}</bdi></dd>
            <dt>{t('amz.col.released')}</dt><dd><bdi dir="ltr">{doc.released}</bdi></dd>
            <dt>{t('amz.col.remaining')}</dt><dd><strong><bdi dir="ltr">{doc.remaining}</bdi></strong></dd>
            <dt>{t('amz.preparedBy')}</dt><dd><bdi>{doc.prepared || '—'}</bdi></dd>
            {doc.approved && <Fragment><dt>{t('amz.approvedBy')}</dt><dd><bdi>{doc.approved}</bdi></dd></Fragment>}
            {doc.cancelled && <Fragment><dt>{t('amz.cancelledBy')}</dt><dd><bdi>{doc.cancelled}</bdi></dd></Fragment>}
          </dl>

          <div className="invoice-label" style={{ marginTop: 20 }}>{t('amz.plan')}</div>
          <table className="invoice-lines">
            <thead>
              <tr>
                <th>#</th><th>{t('amz.col.date')}</th><th className="number">{t('amzprint.release')}</th>
                <th className="number">{t('amzprint.cumulative')}</th><th className="number">{t('amzprint.left')}</th><th>{t('amz.col.journal')}</th>
              </tr>
            </thead>
            <tbody>
              {doc.rows.map((r) => (
                <tr key={r.instalment}>
                  <td>{r.instalment}</td><td className="nowrap"><bdi dir="ltr">{r.date}</bdi></td>
                  <td className="number"><bdi dir="ltr">{r.amount}</bdi></td><td className="number"><bdi dir="ltr">{r.cumulative}</bdi></td>
                  <td className="number"><bdi dir="ltr">{r.left}</bdi></td>
                  <td>{r.posted ? <bdi>{r.journal}</bdi> : <span className="invoice-muted">{t('amzprint.notPosted')}</span>}</td>
                </tr>
              ))}
            </tbody>
          </table>
          <dl className="invoice-totals">
            <dt className="invoice-grand">{t('amzprint.total')}</dt><dd className="invoice-grand"><bdi dir="ltr">{doc.total} {doc.currency}</bdi></dd>
          </dl>

          <div className="receipt-signatures">
            {doc.signatures.map((key) => <div key={key}><span>{t(key)}</span></div>)}
          </div>
        </article>
      )}
    </main>
  );
}
