'use client';

import { ArrowLeft, Printer } from 'lucide-react';
import Link from 'next/link';
import { useEffect, useState } from 'react';
import { useLocale } from '../../../../components/LocaleProvider';
import { useSession } from '../../../../components/SessionProvider';
import { errorText } from '../../../../lib/api-error';
import { loadSeller, type PrintSeller } from '../../../../lib/invoice-print';
import { requisitionDocument } from '../../../../lib/requisition-print';
import { getRequisition, type RequisitionDetail } from '../../../../lib/requisitions';

/** One purchase requisition laid out to go round for signature: print it or save it as a PDF. */
export default function PrintRequisitionPage() {
  const { token, entityId } = useSession();
  const { locale, t } = useLocale();
  const [requisitionId, setRequisitionId] = useState<string | null | undefined>(undefined);
  const [requisition, setRequisition] = useState<RequisitionDetail | null>(null);
  const [company, setCompany] = useState<PrintSeller | null>(null);
  const [error, setError] = useState('');

  useEffect(() => { setRequisitionId(new globalThis.URLSearchParams(globalThis.location.search).get('id')); }, []);

  useEffect(() => {
    if (!token || !entityId || !requisitionId) return;
    let current = true;
    Promise.all([getRequisition(token, entityId, requisitionId), loadSeller(token, entityId)])
      .then(([r, { seller }]) => { if (current) { setRequisition(r); setCompany(seller); } })
      .catch((e: unknown) => { if (current) setError(errorText(e, t, t('rqprint.loadFailed'))); });
    return () => { current = false; };
  }, [token, entityId, requisitionId, t]);

  const doc = requisition && company ? requisitionDocument(requisition, company, locale) : null;
  const heading = doc ? `${t('rqprint.title')} ${doc.number}` : null;
  // The title names the file the print dialog saves.
  useEffect(() => { if (heading) globalThis.document.title = heading; }, [heading]);

  return (
    <main className="print-page">
      <div className="print-toolbar no-print">
        <Link className="button secondary" href={requisition ? `/ap/requisitions?id=${encodeURIComponent(requisition.id)}` : '/ap/requisitions'}>
          <ArrowLeft size={16} aria-hidden="true" className="flip-rtl" /> {t('rqprint.back')}
        </Link>
        <button className="button" type="button" disabled={!doc} onClick={() => globalThis.print()}>
          <Printer size={16} aria-hidden="true" /> {t('print.print')}
        </button>
      </div>

      {error && <p className="error" role="alert">{error}</p>}
      {requisitionId === null && <p className="muted">{t('rqprint.notFound')}</p>}
      {requisitionId && !doc && !error && <p className="muted" role="status">{t('rqprint.loading')}</p>}

      {doc && (
        <article className={`invoice-sheet${doc.stamp ? ' is-draft' : ''}`} aria-label={heading ?? undefined}>
          {doc.stamp && <div className="invoice-watermark" aria-hidden="true">{t(doc.stamp)}</div>}
          <header className="invoice-head">
            <div>
              <div className="invoice-seller">{doc.company.name}</div>
              {doc.company.details.map((line) => <div key={line} className="invoice-muted">{line}</div>)}
            </div>
            <h1 className="invoice-title">{t('rqprint.title')}</h1>
          </header>

          <section className="invoice-parties">
            <div>
              <div className="invoice-label">{t('preq.requestedBy')}</div>
              <div className="invoice-buyer"><bdi>{doc.requestedBy}</bdi></div>
              {doc.submittedOn && <div className="invoice-muted">{t('rqprint.submittedOn', { date: doc.submittedOn })}</div>}
              {doc.supplier && <div className="invoice-muted">{t('preq.suggestedSupplier')}: <bdi>{doc.supplier}</bdi></div>}
            </div>
            <dl className="invoice-facts">
              <dt>{t('preq.number')}</dt><dd><bdi>{doc.number}</bdi></dd>
              <dt>{t('preq.date')}</dt><dd><bdi>{doc.date}</bdi></dd>
              {doc.neededBy && <><dt>{t('preq.neededBy')}</dt><dd><bdi>{doc.neededBy}</bdi></dd></>}
              <dt>{t('rqprint.status')}</dt><dd>{doc.status}</dd>
              <dt>{t('print.currency')}</dt><dd>{doc.currency}</dd>
              {doc.purchaseOrder && <><dt>{t('preq.order')}</dt><dd><bdi>{doc.purchaseOrder}</bdi></dd></>}
            </dl>
          </section>

          {doc.purpose && <p className="invoice-words"><span className="invoice-label">{t('preq.purpose')}</span> {doc.purpose}</p>}

          <table className="invoice-lines">
            <thead>
              <tr>
                <th>#</th><th>{t('print.item')}</th><th>{t('rqprint.warehouse')}</th><th className="number">{t('print.quantity')}</th>
                <th className="number">{t('preq.estimatedPrice')}</th><th className="number">{t('preq.estimate')}</th>
              </tr>
            </thead>
            <tbody>
              {doc.lines.map((l) => (
                <tr key={l.number}>
                  <td>{l.number}</td><td>{l.item}</td><td>{l.warehouse}</td><td className="number">{l.quantity}</td>
                  <td className="number">{l.price}</td><td className="number">{l.total}</td>
                </tr>
              ))}
            </tbody>
          </table>

          <dl className="invoice-totals">
            <dt className="invoice-grand">{t('preq.estimate')}</dt><dd className="invoice-grand"><bdi>{doc.total} {doc.currency}</bdi></dd>
          </dl>
          {doc.unpriced && <p className="invoice-muted">{t('rqprint.unpriced')}</p>}

          {doc.decision && (
            <p className="invoice-words">
              <span className="invoice-label">{doc.decision.label}</span> <bdi>{doc.decision.name}</bdi> · <bdi>{doc.decision.on}</bdi>
              {doc.decision.note && <> · {doc.decision.note}</>}
            </p>
          )}

          <div className="receipt-signatures">
            <div><span>{t('preq.requestedBy')}</span></div>
            <div><span>{t('preq.approvedBy')}</span></div>
          </div>
        </article>
      )}
    </main>
  );
}
