'use client';

import { ArrowLeft, Printer } from 'lucide-react';
import Link from 'next/link';
import { useEffect, useState } from 'react';
import { useLocale } from '../../../components/LocaleProvider';
import { useSession } from '../../../components/SessionProvider';
import { errorText } from '../../../lib/api-error';
import { loadSeller, type PrintSeller } from '../../../lib/invoice-print';
import { getOrder, type OrderDetail } from '../../../lib/manufacturing';
import { productionOrderDocument } from '../../../lib/production-order-print';

/** A production order to travel with the job on the floor, with the materials to pick: print it or save it as a PDF. */
export default function PrintProductionOrderPage() {
  const { token, entityId } = useSession();
  const { locale, t } = useLocale();
  const [orderId, setOrderId] = useState<string | null | undefined>(undefined);
  const [order, setOrder] = useState<OrderDetail | null>(null);
  const [company, setCompany] = useState<PrintSeller | null>(null);
  const [error, setError] = useState('');

  useEffect(() => { setOrderId(new globalThis.URLSearchParams(globalThis.location.search).get('id')); }, []);

  useEffect(() => {
    if (!token || !entityId || !orderId) return;
    let current = true;
    Promise.all([getOrder(token, entityId, orderId), loadSeller(token, entityId)])
      .then(([o, seller]) => { if (current) { setOrder(o); setCompany(seller.seller); } })
      .catch((e: unknown) => { if (current) setError(errorText(e, t, t('poprint.loadFailed'))); });
    return () => { current = false; };
  }, [token, entityId, orderId, t]);

  const doc = order && company ? productionOrderDocument(order, company, locale) : null;
  const heading = doc ? `${t('poprint.title')} ${doc.number}` : null;
  // The title names the file the print dialog saves.
  useEffect(() => { if (heading) globalThis.document.title = heading; }, [heading]);

  return (
    <main className="print-page">
      <div className="print-toolbar no-print">
        <Link className="button secondary" href={orderId ? `/manufacturing?order=${encodeURIComponent(orderId)}` : '/manufacturing'}>
          <ArrowLeft size={16} aria-hidden="true" className="flip-rtl" /> {t('poprint.back')}
        </Link>
        <button className="button" type="button" disabled={!doc} onClick={() => globalThis.print()}>
          <Printer size={16} aria-hidden="true" /> {t('print.print')}
        </button>
      </div>

      {error && <p className="error" role="alert">{error}</p>}
      {orderId === null && <p className="muted">{t('poprint.notFound')}</p>}
      {orderId && !doc && !error && <p className="muted" role="status">{t('poprint.loading')}</p>}

      {doc && (
        <article className={`invoice-sheet${doc.stamp ? ' is-draft' : ''}`} aria-label={heading ?? undefined}>
          {doc.stamp && <div className="invoice-watermark" aria-hidden="true">{t(doc.stamp)}</div>}
          <header className="invoice-head">
            <div>
              <div className="invoice-seller">{doc.company.name}</div>
              {doc.company.details.map((line) => <div key={line} className="invoice-muted">{line}</div>)}
            </div>
            <h1 className="invoice-title">{t('poprint.title')}</h1>
          </header>

          <section className="invoice-parties">
            <div>
              <div className="invoice-label">{t('poprint.makes')}</div>
              <div className="invoice-buyer"><bdi dir="ltr">{doc.makes.quantity}</bdi> × <bdi>{doc.makes.item}</bdi></div>
              <div className="invoice-muted">{t('mf.order.bomCode', { code: doc.bom })}</div>
              {doc.produced && <div className="invoice-muted">{t('mf.order.produced')}: <bdi dir="ltr">{doc.produced.quantity}</bdi> · <bdi dir="ltr">{doc.produced.date}</bdi></div>}
              {doc.notes && <div className="invoice-muted">{t('mf.order.notes')}: {doc.notes}</div>}
              {doc.cancelReason && <div className="invoice-muted">{t('mf.order.cancelReason')}: {doc.cancelReason}</div>}
            </div>
            <dl className="invoice-facts">
              <dt>{t('mf.order.number')}</dt><dd><bdi>{doc.number}</bdi></dd>
              <dt>{t('mf.order.plannedDate')}</dt><dd><bdi>{doc.plannedDate}</bdi></dd>
              <dt>{t('mf.order.materialsFrom')}</dt><dd><bdi>{doc.materialsFrom}</bdi></dd>
              <dt>{t('mf.order.outputTo')}</dt><dd><bdi>{doc.outputTo}</bdi></dd>
              <dt>{t('mf.status')}</dt><dd>{doc.status}</dd>
            </dl>
          </section>

          {doc.picking && <p className="invoice-muted">{t('poprint.howTo')}</p>}
          <table className="invoice-lines">
            <thead>
              <tr>
                <th>#</th><th>{t('poprint.item')}</th><th>{t('poprint.unit')}</th>
                <th className="number">{t('mf.order.required')}</th><th className="number">{t('mf.order.issued')}</th>
                <th className="number">{t('mf.order.toIssue')}</th>
                {doc.picking && <th className="count-note">{t('poprint.handedOver')}</th>}
              </tr>
            </thead>
            <tbody>
              {doc.lines.map((l) => (
                <tr key={l.number}>
                  <td>{l.number}</td><td><bdi>{l.code}</bdi> {l.name}</td><td>{l.unit}</td>
                  <td className="number"><bdi dir="ltr">{l.required}</bdi></td><td className="number"><bdi dir="ltr">{l.issued}</bdi></td>
                  <td className="number"><bdi dir="ltr">{l.toIssue}</bdi></td>
                  {doc.picking && <td className="count-note" />}
                </tr>
              ))}
            </tbody>
          </table>

          {doc.steps.length > 0 && (
            <div className="voucher-steps">
              {doc.steps.map((s) => (
                <p key={s.label}>
                  <span className="invoice-label">{t(s.label)}</span> <bdi>{s.name}</bdi>{s.on && <> · <bdi dir="ltr">{s.on}</bdi></>}
                </p>
              ))}
            </div>
          )}

          <div className="receipt-signatures clearance-signatures">
            <div><span>{t('poprint.signIssued')}</span></div>
            <div><span>{t('poprint.signReceived')}</span></div>
            <div><span>{t('poprint.signFinished')}</span></div>
          </div>
        </article>
      )}
    </main>
  );
}
