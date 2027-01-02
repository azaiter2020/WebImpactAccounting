'use client';

import { ArrowLeft, FileDown, Printer } from 'lucide-react';
import Link from 'next/link';
import { useEffect, useState } from 'react';
import { useLocale } from './LocaleProvider';
import { MailBar } from './MailBar';
import { useSession } from './SessionProvider';
import { can } from '../lib/access';
import { errorText } from '../lib/api-error';
import { listParties, type Kind } from '../lib/ar-ap';
import { listWarehouses, type Warehouse } from '../lib/inventory';
import { loadSeller, type PrintParty, type PrintSeller } from '../lib/invoice-print';
import { orderDocument, orderMailState } from '../lib/order-print';
import { downloadOrderPdf, emailOrder, getOrder, type OrderDetail } from '../lib/orders';
import { saveFile } from '../lib/save-file';

/**
 * One order laid out for the other party: a purchase order for the supplier ('ap')
 * or an order confirmation for the customer ('ar'). Print it, save it as a PDF, or email it.
 */
export function OrderPrintScreen({ kind }: { kind: Kind }) {
  const { token, entityId, access } = useSession();
  const { locale, t } = useLocale();
  const [orderId, setOrderId] = useState<string | null | undefined>(undefined);
  const [order, setOrder] = useState<OrderDetail | null>(null);
  const [company, setCompany] = useState<PrintSeller | null>(null);
  const [party, setParty] = useState<PrintParty | null>(null);
  const [warehouses, setWarehouses] = useState<Warehouse[]>([]);
  const [error, setError] = useState('');
  const [pdfBusy, setPdfBusy] = useState(false);
  const hasWarehouses = can(access, 'readWarehouses');
  const maySend = can(access, kind === 'ap' ? 'createPurchaseOrder' : 'createSalesOrder');

  useEffect(() => { setOrderId(new globalThis.URLSearchParams(globalThis.location.search).get('id')); }, []);

  useEffect(() => {
    if (!token || !entityId || !orderId) return;
    let current = true;
    (async () => {
      const [o, { seller }, parties, places] = await Promise.all([
        getOrder(token, entityId, kind, orderId),
        loadSeller(token, entityId),
        listParties(token, entityId, kind) as Promise<PrintParty[]>,
        hasWarehouses ? listWarehouses(token, entityId).catch(() => [] as Warehouse[]) : Promise.resolve([] as Warehouse[]),
      ]);
      if (!current) return;
      setOrder(o);
      setCompany(seller);
      setParty(parties.find((p) => p.id === o.party_id) ?? null);
      setWarehouses(places);
    })().catch((e: unknown) => { if (current) setError(errorText(e, t, t('fail.loadTheOrder'))); });
    return () => { current = false; };
  }, [token, entityId, hasWarehouses, kind, orderId, t]);

  const doc = order && company ? orderDocument(order, company, party, warehouses, locale) : null;
  const title = t(`oprint.${kind}.title`);
  const heading = doc ? `${title} ${doc.number}` : null;
  // The title names the file the print dialog saves.
  useEffect(() => { if (heading) globalThis.document.title = heading; }, [heading]);
  const back = orderId ? `/${kind}/orders?id=${encodeURIComponent(orderId)}` : `/${kind}/orders`;

  // The API's PDF, in the screen's language: the same file its email carries.
  async function downloadPdf() {
    if (!order) return;
    setPdfBusy(true);
    setError('');
    try {
      saveFile(await downloadOrderPdf(token, entityId, kind, order.id, locale), `${order.order_number}.pdf`);
    } catch (e) {
      setError(errorText(e, t, t('oprint.pdfFailed')));
    } finally {
      setPdfBusy(false);
    }
  }

  return (
    <main className="print-page">
      <div className="print-toolbar no-print">
        <Link className="button secondary" href={back}><ArrowLeft size={16} aria-hidden="true" className="flip-rtl" /> {t('oprint.back')}</Link>
        <button className="button" type="button" disabled={!doc} onClick={() => globalThis.print()}>
          <Printer size={16} aria-hidden="true" /> {t('print.print')}
        </button>
        <button className="button secondary" type="button" disabled={!order || pdfBusy} onClick={() => void downloadPdf()}>
          <FileDown size={16} aria-hidden="true" /> {pdfBusy ? t('print.pdfMaking') : t('print.pdf')}
        </button>
      </div>

      {order && maySend && (
        <MailBar
          state={orderMailState(order, party?.email)} address={party?.email ?? null} last={order.email ?? null}
          send={async (language) => {
            const email = await emailOrder(token, entityId, kind, order.id, language);
            setOrder({ ...order, email });
            return email;
          }}
          words={{ queued: `oprint.${kind}.mail.queued`, failed: `oprint.${kind}.mail.failedSend`, noAddress: `oprint.${kind}.mail.noAddress`, draft: 'oprint.mail.closed' }}
        />
      )}

      {error && <p className="error" role="alert">{error}</p>}
      {orderId === null && <p className="muted">{t('oprint.notFound')}</p>}
      {orderId && !doc && !error && <p className="muted" role="status">{t('print.loading')}</p>}

      {doc && (
        <article className={`invoice-sheet${doc.stamp ? ' is-draft' : ''}`} aria-label={heading ?? undefined}>
          {doc.stamp && <div className="invoice-watermark" aria-hidden="true">{t(doc.stamp)}</div>}
          <header className="invoice-head">
            <div>
              <div className="invoice-seller">{doc.company.name}</div>
              {doc.company.details.map((line) => <div key={line} className="invoice-muted">{line}</div>)}
            </div>
            <h1 className="invoice-title">{title}</h1>
          </header>

          <section className="invoice-parties">
            <div>
              <div className="invoice-label">{t(`oprint.${kind}.to`)}</div>
              <div className="invoice-buyer">{doc.party.name}</div>
              {doc.party.details.map((line) => <div key={line} className="invoice-muted"><bdi>{line}</bdi></div>)}
            </div>
            <dl className="invoice-facts">
              <dt>{t('oprint.number')}</dt><dd><bdi>{doc.number}</bdi></dd>
              <dt>{t('oprint.date')}</dt><dd><bdi>{doc.date}</bdi></dd>
              <dt>{t('print.currency')}</dt><dd>{doc.currency}</dd>
            </dl>
          </section>

          <table className="invoice-lines">
            <thead>
              <tr>
                <th>#</th><th>{t('print.description')}</th>
                {doc.places && <th>{t(`oprint.${kind}.place`)}</th>}
                <th className="number">{t('print.quantity')}</th><th className="number">{t('print.unitPrice')}</th>
                {doc.discounts && <th className="number">{t('qprint.discount')}</th>}
                <th className="number">{t('print.tax')}</th><th className="number">{t('print.lineTotal')}</th>
              </tr>
            </thead>
            <tbody>
              {doc.lines.map((l) => (
                <tr key={l.number}>
                  <td>{l.number}</td><td>{l.description}</td>
                  {doc.places && <td>{l.place}</td>}
                  <td className="number">{l.quantity}</td><td className="number">{l.unitPrice}</td>
                  {doc.discounts && <td className="number">{l.discount}</td>}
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
          <p className="invoice-muted invoice-base">{t(`oprint.${kind}.quote`)}</p>
        </article>
      )}
    </main>
  );
}
