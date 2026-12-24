'use client';

import { ArrowLeft, Printer } from 'lucide-react';
import Link from 'next/link';
import { useEffect, useState } from 'react';
import { useLocale } from '../../../../components/LocaleProvider';
import { useSession } from '../../../../components/SessionProvider';
import { errorText } from '../../../../lib/api-error';
import { getTransfer, type CashTransfer } from '../../../../lib/cash-transfers';
import { loadSeller, type PrintSeller } from '../../../../lib/invoice-print';
import { transferDocument } from '../../../../lib/transfer-print';

/** One transfer between the company's own accounts, as a voucher to sign and file: print it or save it as a PDF. */
export default function PrintTransferPage() {
  const { token, entityId } = useSession();
  const { locale, t } = useLocale();
  const [transferId, setTransferId] = useState<string | null | undefined>(undefined);
  const [transfer, setTransfer] = useState<CashTransfer | null>(null);
  const [company, setCompany] = useState<{ seller: PrintSeller; baseCurrency: string | null } | null>(null);
  const [error, setError] = useState('');

  useEffect(() => { setTransferId(new globalThis.URLSearchParams(globalThis.location.search).get('id')); }, []);

  useEffect(() => {
    if (!token || !entityId || !transferId) return;
    let current = true;
    Promise.all([getTransfer(token, entityId, transferId), loadSeller(token, entityId)])
      .then(([x, seller]) => { if (current) { setTransfer(x); setCompany(seller); } })
      .catch((e: unknown) => { if (current) setError(errorText(e, t, t('xprint.loadFailed'))); });
    return () => { current = false; };
  }, [token, entityId, transferId, t]);

  const doc = transfer && company ? transferDocument(transfer, company.seller, company.baseCurrency, locale) : null;
  const heading = doc ? `${t('xprint.title')} ${doc.number}` : null;
  // The title names the file the print dialog saves.
  useEffect(() => { if (heading) globalThis.document.title = heading; }, [heading]);

  return (
    <div className="print-page">
      <div className="print-toolbar no-print">
        <Link className="button secondary" href="/cash"><ArrowLeft size={16} aria-hidden="true" className="flip-rtl" /> {t('xprint.back')}</Link>
        <button className="button" type="button" disabled={!doc} onClick={() => globalThis.print()}>
          <Printer size={16} aria-hidden="true" /> {t('print.print')}
        </button>
      </div>

      {error && <p className="error" role="alert">{error}</p>}
      {transferId === null && <p className="muted">{t('xprint.notFound')}</p>}
      {transferId && !doc && !error && <p className="muted" role="status">{t('xprint.loading')}</p>}

      {doc && (
        <article className="invoice-sheet receipt-sheet" aria-label={heading ?? undefined}>
          <header className="invoice-head">
            <div>
              <div className="invoice-seller">{doc.company.name}</div>
              {doc.company.details.map((line) => <div key={line} className="invoice-muted">{line}</div>)}
            </div>
            <div className="receipt-title">
              <h1 className="invoice-title">{t('xprint.title')}</h1>
              <div className="invoice-muted"><bdi>{doc.number}</bdi> · <bdi>{doc.date}</bdi></div>
            </div>
          </header>

          <div className="receipt-amount">
            <div className="invoice-label">{t('xfer.amount')}</div>
            <div className="receipt-amount-value"><bdi dir="ltr">{doc.amount} {doc.currency}</bdi></div>
            {doc.inWords && <div className="amount-words">{doc.inWords}</div>}
          </div>

          <dl className="receipt-facts">
            <dt>{t('xfer.from')}</dt><dd><strong><bdi>{doc.from}</bdi></strong></dd>
            <dt>{t('xfer.to')}</dt><dd><strong><bdi>{doc.to}</bdi></strong></dd>
            {doc.rate && <><dt>{t('xprint.rate')}</dt><dd><bdi dir="ltr">{doc.rate}</bdi></dd></>}
            {doc.reference && <><dt>{t('cashact.col.reference')}</dt><dd><bdi>{doc.reference}</bdi></dd></>}
            {doc.description && <><dt>{t('jr.description')}</dt><dd>{doc.description}</dd></>}
            <dt>{t('xprint.recordedBy')}</dt><dd>{doc.recordedBy && <><bdi>{doc.recordedBy}</bdi> · </>}<bdi>{doc.recordedOn}</bdi></dd>
          </dl>

          <div className="receipt-signatures">
            <div><span>{t('xprint.handedOver')}</span></div>
            <div><span>{t('xprint.received')}</span></div>
          </div>
        </article>
      )}
    </div>
  );
}
