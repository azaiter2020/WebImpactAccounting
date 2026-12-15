'use client';

import { ArrowLeft, Printer } from 'lucide-react';
import Link from 'next/link';
import { useEffect, useState } from 'react';
import { useLocale } from '../../../../components/LocaleProvider';
import { useSession } from '../../../../components/SessionProvider';
import { listParties } from '../../../../lib/ar-ap';
import { loadSeller, type PrintParty } from '../../../../lib/invoice-print';
import { getReceipt, receiptDocument, type ReceiptDocument } from '../../../../lib/receipt-print';

const message = (e: unknown, fallback: string) => (e instanceof Error ? e.message : fallback);

/** One receipt as a voucher for the customer: print it, or save it as a PDF from the print dialog. */
export default function PrintReceiptPage() {
  const { token, entityId } = useSession();
  const { locale, t } = useLocale();
  const [receiptId, setReceiptId] = useState<string | null | undefined>(undefined);
  const [loaded, setLoaded] = useState<{ build: (l: typeof locale) => ReceiptDocument } | null>(null);
  const [error, setError] = useState('');

  useEffect(() => { setReceiptId(new globalThis.URLSearchParams(globalThis.location.search).get('id')); }, []);

  useEffect(() => {
    if (!token || !entityId || !receiptId) return;
    let current = true;
    (async () => {
      const [receipt, { seller }, customers] = await Promise.all([
        getReceipt(token, entityId, receiptId),
        loadSeller(token, entityId),
        listParties(token, entityId, 'ar') as Promise<PrintParty[]>,
      ]);
      const payer = customers.find((c) => c.id === receipt.partyId) ?? null;
      if (current) setLoaded({ build: (l) => receiptDocument(receipt, seller, payer, l) });
    })().catch((e: unknown) => { if (current) setError(message(e, 'Unable to load the receipt')); });
    return () => { current = false; };
  }, [token, entityId, receiptId]);

  const doc = loaded?.build(locale) ?? null;
  const heading = doc ? `${t('rcpt.title')} ${doc.number}` : null;
  useEffect(() => { if (heading) globalThis.document.title = heading; }, [heading]);

  return (
    <div className="print-page">
      <div className="print-toolbar no-print">
        <Link className="button secondary" href="/ar/receipts"><ArrowLeft size={16} aria-hidden="true" className="flip-rtl" /> {t('rcpt.back')}</Link>
        <button className="button" type="button" disabled={!doc} onClick={() => globalThis.print()}>
          <Printer size={16} aria-hidden="true" /> {t('print.print')}
        </button>
      </div>

      {error && <p className="error" role="alert">{error}</p>}
      {receiptId === null && <p className="muted">{t('rcpt.none')}</p>}
      {receiptId && !doc && !error && <p className="muted" role="status">{t('rcpt.loading')}</p>}

      {doc && (
        <article className="invoice-sheet receipt-sheet" aria-label={heading ?? undefined}>
          <header className="invoice-head">
            <div>
              <div className="invoice-seller">{doc.seller.name}</div>
              {doc.seller.details.map((line) => <div key={line} className="invoice-muted">{line}</div>)}
            </div>
            <div className="receipt-title">
              <h1 className="invoice-title">{t('rcpt.title')}</h1>
              <div className="invoice-muted"><bdi>{doc.number}</bdi> · <bdi>{doc.date}</bdi></div>
            </div>
          </header>

          <div className="receipt-amount">
            <div className="invoice-label">{t('rcpt.amount')}</div>
            <div className="receipt-amount-value"><bdi dir="ltr">{doc.amount} {doc.currency}</bdi></div>
          </div>

          <dl className="receipt-facts">
            <dt>{t('rcpt.from')}</dt>
            <dd><strong>{doc.payer.name}</strong>{doc.payer.details.map((line) => <div key={line} className="invoice-muted">{line}</div>)}</dd>
            <dt>{t('rcpt.method')}</dt><dd>{doc.method}</dd>
            {doc.reference && (<><dt>{t('rcpt.reference')}</dt><dd><bdi>{doc.reference}</bdi></dd></>)}
            <dt>{t('rcpt.for')}</dt>
            <dd>
              {doc.settles.length === 0 && !doc.onAccount && t('rcpt.nothingApplied')}
              {doc.settles.length > 0 && (
                <ul className="receipt-settles">
                  {doc.settles.map((s) => (
                    <li key={s.invoice}>{t('rcpt.invoice', { number: s.invoice })} <bdi dir="ltr">{s.amount} {doc.currency}</bdi></li>
                  ))}
                </ul>
              )}
              {doc.onAccount && <div>{t('rcpt.onAccount')} <bdi dir="ltr">{doc.onAccount} {doc.currency}</bdi></div>}
            </dd>
          </dl>

          <div className="receipt-signatures">
            <div><span>{t('rcpt.receivedBy')}</span></div>
            <div><span>{t('rcpt.signature')}</span></div>
          </div>
        </article>
      )}
    </div>
  );
}
