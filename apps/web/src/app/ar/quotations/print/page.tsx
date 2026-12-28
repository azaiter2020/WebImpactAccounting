'use client';

import { ArrowLeft, FileDown, Printer } from 'lucide-react';
import Link from 'next/link';
import { useEffect, useState } from 'react';
import { useLocale } from '../../../../components/LocaleProvider';
import { MailBar } from '../../../../components/MailBar';
import { useSession } from '../../../../components/SessionProvider';
import { can } from '../../../../lib/access';
import { errorText } from '../../../../lib/api-error';
import { listParties } from '../../../../lib/ar-ap';
import { loadSeller, type PrintParty, type PrintSeller } from '../../../../lib/invoice-print';
import { quotationDocument, quotationMailState } from '../../../../lib/quotation-print';
import { downloadQuotationPdf, emailQuotation, getQuotation, type QuotationDetail } from '../../../../lib/quotations';
import { saveFile } from '../../../../lib/save-file';

/** One sales quotation laid out for the customer: print it, save it as a PDF, or email it. */
export default function PrintQuotationPage() {
  const { token, entityId, access } = useSession();
  const { locale, t } = useLocale();
  const [quotationId, setQuotationId] = useState<string | null | undefined>(undefined);
  const [quotation, setQuotation] = useState<QuotationDetail | null>(null);
  const [seller, setSeller] = useState<PrintSeller | null>(null);
  const [buyer, setBuyer] = useState<PrintParty | null>(null);
  const [error, setError] = useState('');
  const [pdfBusy, setPdfBusy] = useState(false);
  const maySend = can(access, 'createQuotation');

  useEffect(() => { setQuotationId(new globalThis.URLSearchParams(globalThis.location.search).get('id')); }, []);

  useEffect(() => {
    if (!token || !entityId || !quotationId) return;
    let current = true;
    (async () => {
      const [q, { seller: s }, customers] = await Promise.all([
        getQuotation(token, entityId, quotationId),
        loadSeller(token, entityId),
        listParties(token, entityId, 'ar') as Promise<PrintParty[]>,
      ]);
      if (!current) return;
      setQuotation(q);
      setSeller(s);
      setBuyer(customers.find((c) => c.id === q.party_id) ?? null);
    })().catch((e: unknown) => { if (current) setError(errorText(e, t, t('fail.loadTheQuotation'))); });
    return () => { current = false; };
  }, [token, entityId, quotationId, t]);

  const doc = quotation && seller ? quotationDocument(quotation, seller, buyer, locale) : null;
  const heading = doc ? `${t('qprint.title')} ${doc.number}` : null;
  // The title names the file the print dialog saves.
  useEffect(() => { if (heading) globalThis.document.title = heading; }, [heading]);

  // The API's PDF, in the screen's language: the same file its email carries.
  async function downloadPdf() {
    if (!quotation) return;
    setPdfBusy(true);
    setError('');
    try {
      saveFile(await downloadQuotationPdf(token, entityId, quotation.id, locale), `${quotation.quotation_number}.pdf`);
    } catch (e) {
      setError(errorText(e, t, t('qprint.pdfFailed')));
    } finally {
      setPdfBusy(false);
    }
  }

  return (
    <main className="print-page">
      <div className="print-toolbar no-print">
        <Link className="button secondary" href="/ar/quotations"><ArrowLeft size={16} aria-hidden="true" className="flip-rtl" /> {t('qprint.back')}</Link>
        <button className="button" type="button" disabled={!doc} onClick={() => globalThis.print()}>
          <Printer size={16} aria-hidden="true" /> {t('print.print')}
        </button>
        <button className="button secondary" type="button" disabled={!quotation || pdfBusy} onClick={() => void downloadPdf()}>
          <FileDown size={16} aria-hidden="true" /> {pdfBusy ? t('print.pdfMaking') : t('print.pdf')}
        </button>
      </div>

      {quotation && maySend && (
        <MailBar
          state={quotationMailState(quotation, buyer?.email)} address={buyer?.email ?? null} last={quotation.email}
          send={async (language) => {
            const email = await emailQuotation(token, entityId, quotation.id, language);
            setQuotation({ ...quotation, email, status: 'SENT' });
            return email;
          }}
          words={{ queued: 'qprint.mail.queued', failed: 'qprint.mail.failedSend', noAddress: 'qprint.mail.noAddress', draft: 'qprint.mail.closed' }}
        />
      )}

      {error && <p className="error" role="alert">{error}</p>}
      {quotationId === null && <p className="muted">{t('qprint.notFound')}</p>}
      {quotationId && !doc && !error && <p className="muted" role="status">{t('print.loading')}</p>}

      {doc && (
        <article className={`invoice-sheet${doc.stamp ? ' is-draft' : ''}`} aria-label={heading ?? undefined}>
          {doc.stamp && <div className="invoice-watermark" aria-hidden="true">{t(doc.stamp)}</div>}
          <header className="invoice-head">
            <div>
              <div className="invoice-seller">{doc.seller.name}</div>
              {doc.seller.details.map((line) => <div key={line} className="invoice-muted">{line}</div>)}
            </div>
            <h1 className="invoice-title">{t('qprint.title')}</h1>
          </header>

          <section className="invoice-parties">
            <div>
              <div className="invoice-label">{t('qprint.to')}</div>
              <div className="invoice-buyer">{doc.buyer.name}</div>
              {doc.buyer.details.map((line) => <div key={line} className="invoice-muted"><bdi>{line}</bdi></div>)}
            </div>
            <dl className="invoice-facts">
              <dt>{t('qprint.number')}</dt><dd><bdi>{doc.number}</bdi></dd>
              <dt>{t('qprint.date')}</dt><dd><bdi>{doc.date}</bdi></dd>
              <dt>{t('qprint.validUntil')}</dt><dd><bdi>{doc.validUntil}</bdi></dd>
              <dt>{t('print.currency')}</dt><dd>{doc.currency}</dd>
            </dl>
          </section>

          <table className="invoice-lines">
            <thead>
              <tr>
                <th>#</th><th>{t('print.description')}</th><th className="number">{t('print.quantity')}</th><th className="number">{t('print.unitPrice')}</th>
                {doc.discounts && <th className="number">{t('qprint.discount')}</th>}
                <th className="number">{t('print.tax')}</th><th className="number">{t('print.lineTotal')}</th>
              </tr>
            </thead>
            <tbody>
              {doc.lines.map((l) => (
                <tr key={l.number}>
                  <td>{l.number}</td><td>{l.description}</td><td className="number">{l.quantity}</td><td className="number">{l.unitPrice}</td>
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
          {doc.note && <p className="invoice-words"><span className="invoice-label">{t('qprint.note')}</span> {doc.note}</p>}
          <p className="invoice-muted invoice-base">{t('qprint.accept')}</p>
        </article>
      )}
    </main>
  );
}
