'use client';

import { errorText } from '../../../../lib/api-error';
import { ArrowLeft, FileDown, Printer } from 'lucide-react';
import Link from 'next/link';
import { useEffect, useState } from 'react';
import { useLocale } from '../../../../components/LocaleProvider';
import { useSession } from '../../../../components/SessionProvider';
import { downloadInvoicePdf, emailInvoice, getInvoice, invoiceEmailState, listParties, type InvoiceDetail } from '../../../../lib/ar-ap';
import { saveFile } from '../../../../lib/save-file';
import { can } from '../../../../lib/access';
import { MailBar } from '../../../../components/MailBar';
import { invoiceDocument, loadSeller, type InvoiceDocument, type PrintParty } from '../../../../lib/invoice-print';


/** One customer invoice laid out for the customer: print it, or save it as a PDF from the print dialog. */
export default function PrintInvoicePage() {
  const { token, entityId, access } = useSession();
  const { locale, t } = useLocale();
  const [invoiceId, setInvoiceId] = useState<string | null | undefined>(undefined);
  const [loaded, setLoaded] = useState<{ build: (l: typeof locale) => InvoiceDocument } | null>(null);
  const [error, setError] = useState('');
  const [invoice, setInvoice] = useState<InvoiceDetail | null>(null);
  const [customerEmail, setCustomerEmail] = useState<string | null>(null);
  const [pdfBusy, setPdfBusy] = useState(false);
  const maySend = can(access, 'createArInvoice') || can(access, 'postArInvoice');

  useEffect(() => { setInvoiceId(new globalThis.URLSearchParams(globalThis.location.search).get('id')); }, []);

  useEffect(() => {
    if (!token || !entityId || !invoiceId) return;
    let current = true;
    (async () => {
      const [invoice, { seller, baseCurrency: base }, customers] = await Promise.all([
        getInvoice(token, entityId, 'ar', invoiceId),
        loadSeller(token, entityId),
        listParties(token, entityId, 'ar') as Promise<PrintParty[]>,
      ]);
      const buyer = customers.find((c) => c.id === invoice.partyId) ?? null;
      const baseCurrency = base ?? invoice.currency;
      if (current) { setInvoice(invoice); setCustomerEmail(buyer?.email ?? null); }
      if (current) setLoaded({ build: (l) => invoiceDocument(invoice, seller, buyer, baseCurrency, l) });
    })().catch((e: unknown) => { if (current) setError(errorText(e, t, t('fail.loadTheInvoice'))); });
    return () => { current = false; };
  }, [token, entityId, invoiceId, t]);

  const doc = loaded?.build(locale) ?? null;

  // The API's PDF, in the screen's language: the same file the invoice email carries.
  async function downloadPdf() {
    if (!invoice) return;
    setPdfBusy(true);
    setError('');
    try {
      saveFile(await downloadInvoicePdf(token, entityId, invoice.id, locale), `${invoice.invoiceNumber}.pdf`);
    } catch (e) {
      setError(errorText(e, t, t('print.pdfFailed')));
    } finally {
      setPdfBusy(false);
    }
  }
  // The title names the file the print dialog saves.
  const heading = doc ? `${t(doc.title)} ${doc.number}` : null;
  useEffect(() => { if (heading) globalThis.document.title = heading; }, [heading]);

  return (
    <main className="print-page">
      <div className="print-toolbar no-print">
        <Link className="button secondary" href="/ar/invoices"><ArrowLeft size={16} aria-hidden="true" className="flip-rtl" /> {t('print.back')}</Link>
        <button className="button" type="button" disabled={!doc} onClick={() => globalThis.print()}>
          <Printer size={16} aria-hidden="true" /> {t('print.print')}
        </button>
        <button className="button secondary" type="button" disabled={!invoice || pdfBusy} onClick={() => void downloadPdf()}>
          <FileDown size={16} aria-hidden="true" /> {pdfBusy ? t('print.pdfMaking') : t('print.pdf')}
        </button>
      </div>

      {invoice && maySend && (
        <MailBar
          state={invoiceEmailState(invoice, customerEmail)} address={customerEmail} last={invoice.email}
          send={async (language) => { const email = await emailInvoice(token, entityId, invoice.id, language); setInvoice({ ...invoice, email }); return email; }}
          words={{ queued: 'print.mail.queued', failed: 'print.mail.failedSend', noAddress: 'print.mail.noAddress', draft: 'print.mail.draft' }}
        />
      )}

      {error && <p className="error" role="alert">{error}</p>}
      {invoiceId === null && <p className="muted">{t('print.notFound')}</p>}
      {invoiceId && !doc && !error && <p className="muted" role="status">{t('print.loading')}</p>}

      {doc && (
        <article className={`invoice-sheet${doc.draft ? ' is-draft' : ''}`} aria-label={heading ?? undefined}>
          {doc.draft && <div className="invoice-watermark" aria-hidden="true">{t('print.draft')}</div>}
          <header className="invoice-head">
            <div>
              <div className="invoice-seller">{doc.seller.name}</div>
              {doc.seller.details.map((line) => <div key={line} className="invoice-muted">{line}</div>)}
            </div>
            <h1 className="invoice-title">{t(doc.title)}</h1>
          </header>

          {doc.draft && <p className="invoice-draft-note">{t('print.draftNote')}</p>}

          <section className="invoice-parties">
            <div>
              <div className="invoice-label">{t('print.billTo')}</div>
              <div className="invoice-buyer">{doc.buyer.name}</div>
              {doc.buyer.details.map((line) => <div key={line} className="invoice-muted"><bdi>{line}</bdi></div>)}
            </div>
            <dl className="invoice-facts">
              <dt>{t('print.number')}</dt><dd><bdi>{doc.number}</bdi></dd>
              <dt>{t('print.date')}</dt><dd><bdi>{doc.date}</bdi></dd>
              <dt>{t('print.due')}</dt><dd><bdi>{doc.dueDate}</bdi></dd>
              <dt>{t('print.currency')}</dt><dd>{doc.currency}</dd>
            </dl>
          </section>

          <table className="invoice-lines">
            <thead>
              <tr>
                <th>#</th>{doc.lines.some((l) => l.item) && <th>{t('print.item')}</th>}<th>{t('print.description')}</th><th className="number">{t('print.quantity')}</th><th className="number">{t('print.unitPrice')}</th>{doc.lines.some((l) => l.discount) && <th className="number">{t('print.discount')}</th>}
                <th className="number">{t('print.net')}</th><th className="number">{t('print.tax')}</th><th className="number">{t('print.lineTotal')}</th>
              </tr>
            </thead>
            <tbody>
              {doc.lines.map((l) => (
                <tr key={l.number}>
                  <td>{l.number}</td>{doc.lines.some((x) => x.item) && <td className="nowrap"><bdi>{l.item}</bdi></td>}<td>{l.description}</td><td className="number">{l.quantity}</td><td className="number">{l.unitPrice}</td>{doc.lines.some((x) => x.discount) && <td className="number">{l.discount}</td>}
                  <td className="number">{l.net}</td><td className="number">{l.tax}</td><td className="number">{l.total}</td>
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

          {doc.totalInWords && <p className="amount-words invoice-words"><span className="invoice-label">{t('print.inWords')}</span> {doc.totalInWords}</p>}
          {doc.inBase && <p className="invoice-muted invoice-base">{t('print.baseTotal', doc.inBase)}</p>}
        </article>
      )}
    </main>
  );
}
