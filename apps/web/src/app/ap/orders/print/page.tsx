'use client';

import { ArrowLeft, Printer } from 'lucide-react';
import Link from 'next/link';
import { useEffect, useState } from 'react';
import { useLocale } from '../../../../components/LocaleProvider';
import { MailBar } from '../../../../components/MailBar';
import { useSession } from '../../../../components/SessionProvider';
import { can } from '../../../../lib/access';
import { errorText } from '../../../../lib/api-error';
import { listParties } from '../../../../lib/ar-ap';
import { listWarehouses, type Warehouse } from '../../../../lib/inventory';
import { loadSeller, type PrintParty, type PrintSeller } from '../../../../lib/invoice-print';
import { emailPurchaseOrder, getOrder, type OrderDetail } from '../../../../lib/orders';
import { purchaseOrderDocument, purchaseOrderMailState } from '../../../../lib/purchase-order-print';

/** One purchase order laid out for the supplier: print it, save it as a PDF, or email it. */
export default function PrintPurchaseOrderPage() {
  const { token, entityId, access } = useSession();
  const { locale, t } = useLocale();
  const [orderId, setOrderId] = useState<string | null | undefined>(undefined);
  const [order, setOrder] = useState<OrderDetail | null>(null);
  const [company, setCompany] = useState<PrintSeller | null>(null);
  const [supplier, setSupplier] = useState<PrintParty | null>(null);
  const [warehouses, setWarehouses] = useState<Warehouse[]>([]);
  const [error, setError] = useState('');
  const maySend = can(access, 'createPurchaseOrder');

  useEffect(() => { setOrderId(new globalThis.URLSearchParams(globalThis.location.search).get('id')); }, []);

  useEffect(() => {
    if (!token || !entityId || !orderId) return;
    let current = true;
    (async () => {
      const [o, { seller }, suppliers, places] = await Promise.all([
        getOrder(token, entityId, 'ap', orderId),
        loadSeller(token, entityId),
        listParties(token, entityId, 'ap') as Promise<PrintParty[]>,
        listWarehouses(token, entityId).catch(() => [] as Warehouse[]),
      ]);
      if (!current) return;
      setOrder(o);
      setCompany(seller);
      setSupplier(suppliers.find((s) => s.id === o.party_id) ?? null);
      setWarehouses(places);
    })().catch((e: unknown) => { if (current) setError(errorText(e, t, t('fail.loadTheOrder'))); });
    return () => { current = false; };
  }, [token, entityId, orderId, t]);

  const doc = order && company ? purchaseOrderDocument(order, company, supplier, warehouses, locale) : null;
  const heading = doc ? `${t('poprint.title')} ${doc.number}` : null;
  // The title names the file the print dialog saves.
  useEffect(() => { if (heading) globalThis.document.title = heading; }, [heading]);
  const back = orderId ? `/ap/orders?id=${encodeURIComponent(orderId)}` : '/ap/orders';

  return (
    <div className="print-page">
      <div className="print-toolbar no-print">
        <Link className="button secondary" href={back}><ArrowLeft size={16} aria-hidden="true" className="flip-rtl" /> {t('poprint.back')}</Link>
        <button className="button" type="button" disabled={!doc} onClick={() => globalThis.print()}>
          <Printer size={16} aria-hidden="true" /> {t('print.print')}
        </button>
      </div>

      {order && maySend && (
        <MailBar
          state={purchaseOrderMailState(order, supplier?.email)} address={supplier?.email ?? null} last={order.email ?? null}
          send={async (language) => {
            const email = await emailPurchaseOrder(token, entityId, order.id, language);
            setOrder({ ...order, email });
            return email;
          }}
          words={{ queued: 'poprint.mail.queued', failed: 'poprint.mail.failedSend', noAddress: 'poprint.mail.noAddress', draft: 'poprint.mail.closed' }}
        />
      )}

      {error && <p className="error" role="alert">{error}</p>}
      {orderId === null && <p className="muted">{t('poprint.notFound')}</p>}
      {orderId && !doc && !error && <p className="muted" role="status">{t('print.loading')}</p>}

      {doc && (
        <article className={`invoice-sheet${doc.stamp ? ' is-draft' : ''}`} aria-label={heading ?? undefined}>
          {doc.stamp && <div className="invoice-watermark" aria-hidden="true">{t(doc.stamp)}</div>}
          <header className="invoice-head">
            <div>
              <div className="invoice-seller">{doc.buyer.name}</div>
              {doc.buyer.details.map((line) => <div key={line} className="invoice-muted">{line}</div>)}
            </div>
            <h1 className="invoice-title">{t('poprint.title')}</h1>
          </header>

          <section className="invoice-parties">
            <div>
              <div className="invoice-label">{t('poprint.to')}</div>
              <div className="invoice-buyer">{doc.supplier.name}</div>
              {doc.supplier.details.map((line) => <div key={line} className="invoice-muted"><bdi>{line}</bdi></div>)}
            </div>
            <dl className="invoice-facts">
              <dt>{t('poprint.number')}</dt><dd><bdi>{doc.number}</bdi></dd>
              <dt>{t('poprint.date')}</dt><dd><bdi>{doc.date}</bdi></dd>
              <dt>{t('print.currency')}</dt><dd>{doc.currency}</dd>
            </dl>
          </section>

          <table className="invoice-lines">
            <thead>
              <tr>
                <th>#</th><th>{t('print.description')}</th>
                {doc.deliveries && <th>{t('poprint.deliverTo')}</th>}
                <th className="number">{t('print.quantity')}</th><th className="number">{t('print.unitPrice')}</th>
                <th className="number">{t('print.tax')}</th><th className="number">{t('print.lineTotal')}</th>
              </tr>
            </thead>
            <tbody>
              {doc.lines.map((l) => (
                <tr key={l.number}>
                  <td>{l.number}</td><td>{l.description}</td>
                  {doc.deliveries && <td>{l.deliverTo}</td>}
                  <td className="number">{l.quantity}</td><td className="number">{l.unitPrice}</td>
                  <td className="number">{l.tax}</td><td className="number">{l.total}</td>
                </tr>
              ))}
            </tbody>
          </table>

          <dl className="invoice-totals">
            <dt>{t('print.subtotal')}</dt><dd>{doc.subtotal}</dd>
            <dt>{t('print.totalTax')}</dt><dd>{doc.tax}</dd>
            <dt className="invoice-grand">{t('print.total')}</dt><dd className="invoice-grand"><bdi>{doc.total} {doc.currency}</bdi></dd>
          </dl>

          {doc.totalInWords && <p className="amount-words invoice-words"><span className="invoice-label">{t('print.inWords')}</span> {doc.totalInWords}</p>}
          <p className="invoice-muted invoice-base">{t('poprint.quote')}</p>
        </article>
      )}
    </div>
  );
}
