'use client';

import { ArrowLeft, Printer } from 'lucide-react';
import Link from 'next/link';
import { useEffect, useState } from 'react';
import { useLocale } from './LocaleProvider';
import { useSession } from './SessionProvider';
import { errorText } from '../lib/api-error';
import type { Kind } from '../lib/ar-ap';
import { loadSeller, type PrintSeller } from '../lib/invoice-print';
import { refundDocument } from '../lib/refund-print';
import { getRefund, type RefundDetail } from '../lib/refunds';

/**
 * One refund as a voucher to sign and file: money paid back to a customer (ar), or money a
 * supplier paid back to the company (ap). Print it, or save it as a PDF from the print dialog.
 */
export function RefundPrintScreen({ kind }: { kind: Kind }) {
  const { token, entityId } = useSession();
  const { locale, t } = useLocale();
  const [refundId, setRefundId] = useState<string | null | undefined>(undefined);
  const [refund, setRefund] = useState<RefundDetail | null>(null);
  const [company, setCompany] = useState<{ seller: PrintSeller; baseCurrency: string | null } | null>(null);
  const [error, setError] = useState('');

  useEffect(() => { setRefundId(new globalThis.URLSearchParams(globalThis.location.search).get('id')); }, []);

  useEffect(() => {
    if (!token || !entityId || !refundId) return;
    let current = true;
    Promise.all([getRefund(token, entityId, kind, refundId), loadSeller(token, entityId)])
      .then(([r, seller]) => { if (current) { setRefund(r); setCompany(seller); } })
      .catch((e: unknown) => { if (current) setError(errorText(e, t, t('rfprint.loadFailed'))); });
    return () => { current = false; };
  }, [token, entityId, refundId, kind, t]);

  const doc = refund && company ? refundDocument(refund, kind, company.seller, company.baseCurrency, locale) : null;
  const heading = doc ? `${t(doc.title)} ${doc.number}` : null;
  // The title names the file the print dialog saves.
  useEffect(() => { if (heading) globalThis.document.title = heading; }, [heading]);

  return (
    <main className="print-page">
      <div className="print-toolbar no-print">
        <Link className="button secondary" href={`/${kind}/invoices`}><ArrowLeft size={16} aria-hidden="true" className="flip-rtl" /> {t('rfprint.back')}</Link>
        <button className="button" type="button" disabled={!doc} onClick={() => globalThis.print()}>
          <Printer size={16} aria-hidden="true" /> {t('rfprint.print')}
        </button>
      </div>

      {error && <p className="error" role="alert">{error}</p>}
      {refundId === null && <p className="muted">{t('rfprint.notFound')}</p>}
      {refundId && !doc && !error && <p className="muted" role="status">{t('rfprint.loading')}</p>}

      {doc && (
        <article className="invoice-sheet receipt-sheet" aria-label={heading ?? undefined}>
          <header className="invoice-head">
            <div>
              <div className="invoice-seller">{doc.company.name}</div>
              {doc.company.details.map((line) => <div key={line} className="invoice-muted">{line}</div>)}
            </div>
            <div className="receipt-title">
              <h1 className="invoice-title">{t(doc.title)}</h1>
              <div className="invoice-muted"><bdi>{doc.number}</bdi> · <bdi>{doc.date}</bdi></div>
            </div>
          </header>
          <div className="receipt-amount">
            <div className="invoice-label">{t('xfer.amount')}</div>
            <div className="receipt-amount-value"><bdi dir="ltr">{doc.amount} {doc.currency}</bdi></div>
            {doc.inWords && <div className="amount-words">{doc.inWords}</div>}
          </div>
          <dl className="receipt-facts">
            <dt>{t(doc.partyLabel)}</dt><dd><strong><bdi>{doc.party}</bdi></strong></dd>
            <dt>{t('rfprint.cashAccount')}</dt><dd><bdi>{doc.cashAccount}</bdi></dd>
            <dt>{t(doc.sourceLabel)}</dt><dd><bdi>{doc.source}</bdi></dd>
            {doc.rate && <><dt>{t('xprint.rate')}</dt><dd><bdi dir="ltr">{doc.rate}</bdi></dd></>}
            {doc.reference && <><dt>{t('cashact.col.reference')}</dt><dd><bdi>{doc.reference}</bdi></dd></>}
            {doc.journal && <><dt>{t('apvprint.journal')}</dt><dd><bdi>{doc.journal}</bdi></dd></>}
            <dt>{t('xprint.recordedBy')}</dt><dd>{doc.recordedBy && <><bdi>{doc.recordedBy}</bdi> · </>}<bdi>{doc.recordedOn}</bdi></dd>
          </dl>
          <div className="receipt-signatures">
            {doc.signatures.map((key) => <div key={key}><span>{t(key)}</span></div>)}
          </div>
        </article>
      )}
    </main>
  );
}
