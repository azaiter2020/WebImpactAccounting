'use client';

import { ArrowLeft, Printer } from 'lucide-react';
import Link from 'next/link';
import { useEffect, useState } from 'react';
import { useLocale } from '../../../../components/LocaleProvider';
import { useSession } from '../../../../components/SessionProvider';
import { errorText } from '../../../../lib/api-error';
import { getInvoice, type InvoiceDetail } from '../../../../lib/ar-ap';
import { loadSeller, type PrintSeller } from '../../../../lib/invoice-print';
import { purchaseVoucher } from '../../../../lib/purchase-invoice-print';

/** A supplier invoice as the company files it, for approval and payment: print it or save it as a PDF. */
export default function PrintSupplierInvoicePage() {
  const { token, entityId } = useSession();
  const { locale, t } = useLocale();
  const [invoiceId, setInvoiceId] = useState<string | null | undefined>(undefined);
  const [loaded, setLoaded] = useState<{ invoice: InvoiceDetail; seller: PrintSeller; base: string | null } | null>(null);
  const [error, setError] = useState('');

  useEffect(() => { setInvoiceId(new globalThis.URLSearchParams(globalThis.location.search).get('id')); }, []);

  useEffect(() => {
    if (!token || !entityId || !invoiceId) return;
    let current = true;
    Promise.all([getInvoice(token, entityId, 'ap', invoiceId), loadSeller(token, entityId)])
      .then(([invoice, { seller, baseCurrency }]) => { if (current) setLoaded({ invoice, seller, base: baseCurrency }); })
      .catch((e: unknown) => { if (current) setError(errorText(e, t, t('apvprint.loadFailed'))); });
    return () => { current = false; };
  }, [token, entityId, invoiceId, t]);

  const doc = loaded ? purchaseVoucher(loaded.invoice, loaded.seller, loaded.base, locale) : null;
  const heading = doc ? `${t('apvprint.title')} ${doc.number}` : null;
  // The title names the file the print dialog saves.
  useEffect(() => { if (heading) globalThis.document.title = heading; }, [heading]);
  const items = doc?.lines.some((l) => l.item) ?? false;
  const receipts = doc?.lines.some((l) => l.receipt) ?? false;

  return (
    <main className="print-page">
      <div className="print-toolbar no-print">
        <Link className="button secondary" href="/ap/invoices"><ArrowLeft size={16} aria-hidden="true" className="flip-rtl" /> {t('apvprint.back')}</Link>
        <button className="button" type="button" disabled={!doc} onClick={() => globalThis.print()}>
          <Printer size={16} aria-hidden="true" /> {t('print.print')}
        </button>
      </div>

      {error && <p className="error" role="alert">{error}</p>}
      {invoiceId === null && <p className="muted">{t('print.notFound')}</p>}
      {invoiceId && !doc && !error && <p className="muted" role="status">{t('print.loading')}</p>}

      {doc && (
        <article className={`invoice-sheet${doc.stamp ? ' is-draft' : ''}`} aria-label={heading ?? undefined}>
          {doc.stamp && <div className="invoice-watermark" aria-hidden="true">{t(doc.stamp)}</div>}
          <header className="invoice-head">
            <div>
              <div className="invoice-seller">{doc.company.name}</div>
              {doc.company.details.map((line) => <div key={line} className="invoice-muted">{line}</div>)}
            </div>
            <h1 className="invoice-title">{t('apvprint.title')}</h1>
          </header>

          <section className="invoice-parties">
            <div>
              <div className="invoice-label">{t('apvprint.supplier')}</div>
              <div className="invoice-buyer"><bdi>{doc.supplier}</bdi></div>
              {doc.supplierReference && <div className="invoice-muted">{t('apvprint.supplierRef')}: <bdi>{doc.supplierReference}</bdi></div>}
            </div>
            <dl className="invoice-facts">
              <dt>{t('apvprint.number')}</dt><dd><bdi>{doc.number}</bdi></dd>
              <dt>{t('print.date')}</dt><dd><bdi>{doc.date}</bdi></dd>
              <dt>{t('print.due')}</dt><dd><bdi>{doc.dueDate}</bdi></dd>
              <dt>{t('print.currency')}</dt><dd>{doc.currency}</dd>
              <dt>{t('inv.status')}</dt><dd>{doc.status}</dd>
              {doc.journal && <><dt>{t('apvprint.journal')}</dt><dd><bdi>{doc.journal}</bdi></dd></>}
            </dl>
          </section>

          <table className="invoice-lines">
            <thead>
              <tr>
                <th>#</th>{items && <th>{t('print.item')}</th>}<th>{t('print.description')}</th><th>{t('apvprint.account')}</th>{receipts && <th>{t('apvprint.receipt')}</th>}
                <th className="number">{t('print.quantity')}</th><th className="number">{t('print.unitPrice')}</th><th className="number">{t('print.tax')}</th><th className="number">{t('print.lineTotal')}</th>
              </tr>
            </thead>
            <tbody>
              {doc.lines.map((l) => (
                <tr key={l.number}>
                  <td>{l.number}</td>{items && <td className="nowrap"><bdi>{l.item}</bdi></td>}<td>{l.description}</td><td><bdi>{l.account}</bdi></td>{receipts && <td><bdi>{l.receipt}</bdi></td>}
                  <td className="number">{l.quantity}</td><td className="number">{l.unitPrice}</td><td className="number">{l.tax}</td><td className="number">{l.total}</td>
                </tr>
              ))}
            </tbody>
          </table>

          <dl className="invoice-totals">
            <dt>{t('print.subtotal')}</dt><dd>{doc.subtotal}</dd>
            <dt>{t('print.totalTax')}</dt><dd>{doc.tax}</dd>
            <dt className="invoice-grand">{t('print.total')}</dt><dd className="invoice-grand"><bdi>{doc.total} {doc.currency}</bdi></dd>
            {doc.paid && (<><dt>{t('print.paid')}</dt><dd>{doc.paid}</dd></>)}
            {doc.paid && (<><dt className="invoice-grand">{t('print.balance')}</dt><dd className="invoice-grand"><bdi>{doc.balance} {doc.currency}</bdi></dd></>)}
          </dl>

          {doc.inWords && <p className="amount-words invoice-words"><span className="invoice-label">{t('print.inWords')}</span> {doc.inWords}</p>}
          {doc.inBase && <p className="invoice-muted invoice-base">{t('print.baseTotal', doc.inBase)}</p>}

          {doc.steps.length > 0 && (
            <div className="voucher-steps">
              {doc.steps.map((s) => (
                <p key={s.label}>
                  <span className="invoice-label">{t(s.label)}</span> <bdi>{s.name}</bdi>{s.on && <> · <bdi dir="ltr">{s.on}</bdi></>}
                </p>
              ))}
            </div>
          )}

          <div className="receipt-signatures">
            <div><span>{t('apvprint.signPrepared')}</span></div>
            <div><span>{t('apvprint.signApproved')}</span></div>
          </div>
        </article>
      )}
    </main>
  );
}
