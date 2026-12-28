'use client';

import { ArrowLeft, FileDown, Printer } from 'lucide-react';
import { errorText } from '../lib/api-error';
import Link from 'next/link';
import { useEffect, useState } from 'react';
import { useLocale } from './LocaleProvider';
import { useSession } from './SessionProvider';
import { listParties, type Settlement } from '../lib/ar-ap';
import { can } from '../lib/access';
import { MailBar } from './MailBar';
import { saveFile } from '../lib/save-file';
import { loadSeller, type PrintParty } from '../lib/invoice-print';
import { downloadReceiptPdf, emailReceipt, getReceipt, receiptDocument, receiptEmailState, type ReceiptDocument } from '../lib/receipt-print';


/** Per kind: the words that differ between a receipt voucher and a payment voucher. */
const KIND_TEXT = {
  ar: {
    title: 'rcpt.title', back: 'rcpt.back', backHref: '/ar/receipts', none: 'rcpt.none', loading: 'rcpt.loading', amount: 'rcpt.amount',
    party: 'rcpt.from', method: 'rcpt.method', onAccount: 'rcpt.onAccount', nothingApplied: 'rcpt.nothingApplied', sign1: 'rcpt.receivedBy', sign2: 'rcpt.signature',
  },
  ap: {
    title: 'pay.title', back: 'pay.back', backHref: '/ap/payments', none: 'pay.none', loading: 'pay.loading', amount: 'pay.amount',
    party: 'pay.to', method: 'pay.method', onAccount: 'pay.onAccount', nothingApplied: 'pay.nothingApplied', sign1: 'pay.approvedBy', sign2: 'pay.receivedBy',
  },
} as const;

/** One customer receipt (ar) or supplier payment (ap) as a voucher: print it, or save it as a PDF from the print dialog. */
export function VoucherScreen({ kind }: { kind: 'ar' | 'ap' }) {
  const words = KIND_TEXT[kind];
  const { token, entityId, access } = useSession();
  const { locale, t } = useLocale();
  const [receiptId, setReceiptId] = useState<string | null | undefined>(undefined);
  const [loaded, setLoaded] = useState<{ build: (l: typeof locale) => ReceiptDocument } | null>(null);
  const [error, setError] = useState('');
  const [receipt, setReceipt] = useState<Settlement | null>(null);
  const [partyEmail, setPartyEmail] = useState<string | null>(null);
  const [pdfBusy, setPdfBusy] = useState(false);
  // Customer receipts only: whoever records receipts may email them.
  const maySend = kind === 'ar' && can(access, 'createReceipt');

  useEffect(() => { setReceiptId(new globalThis.URLSearchParams(globalThis.location.search).get('id')); }, []);

  useEffect(() => {
    if (!token || !entityId || !receiptId) return;
    let current = true;
    (async () => {
      const [receipt, { seller }, customers] = await Promise.all([
        getReceipt(token, entityId, receiptId, fetch, kind),
        loadSeller(token, entityId),
        listParties(token, entityId, kind) as Promise<PrintParty[]>,
      ]);
      const party = customers.find((c) => c.id === receipt.partyId) ?? null;
      if (current) { setReceipt(receipt); setPartyEmail(party?.email ?? null); }
      if (current) setLoaded({ build: (l) => receiptDocument(receipt, seller, party, l) });
    })().catch((e: unknown) => { if (current) setError(errorText(e, t, kind === 'ar' ? t('fail.loadTheReceipt') : t('fail.loadThePayment'))); });
    return () => { current = false; };
  }, [token, entityId, receiptId, kind, t]);

  const doc = loaded?.build(locale) ?? null;
  const heading = doc ? `${t(words.title)} ${doc.number}` : null;
  useEffect(() => { if (heading) globalThis.document.title = heading; }, [heading]);

  // The API's PDF, in the screen's language (the file the receipt email or payment advice carries).
  async function downloadPdf() {
    if (!receipt) return;
    setPdfBusy(true);
    setError('');
    try {
      saveFile(await downloadReceiptPdf(token, entityId, receipt.id, locale, fetch, kind), `${receipt.number}.pdf`);
    } catch (e) {
      setError(errorText(e, t, t(kind === 'ar' ? 'rcpt.pdfFailed' : 'pay.pdfFailed')));
    } finally {
      setPdfBusy(false);
    }
  }

  return (
    <main className="print-page">
      <div className="print-toolbar no-print">
        <Link className="button secondary" href={words.backHref}><ArrowLeft size={16} aria-hidden="true" className="flip-rtl" /> {t(words.back)}</Link>
        <button className="button" type="button" disabled={!doc} onClick={() => globalThis.print()}>
          <Printer size={16} aria-hidden="true" /> {t('print.print')}
        </button>
        <button className="button secondary" type="button" disabled={!receipt || pdfBusy} onClick={() => void downloadPdf()}>
          <FileDown size={16} aria-hidden="true" /> {pdfBusy ? t('print.pdfMaking') : t('print.pdf')}
        </button>
      </div>

      {receipt && maySend && !receipt.bounce && (
        <MailBar
          state={receiptEmailState(receipt, partyEmail)} address={partyEmail} last={receipt.email}
          send={async (language) => { const email = await emailReceipt(token, entityId, receipt.id, language); setReceipt({ ...receipt, email }); return email; }}
          words={{ queued: 'rcpt.mail.queued', failed: 'rcpt.mail.failedSend', noAddress: 'rcpt.mail.noAddress' }}
        />
      )}

      {error && <p className="error" role="alert">{error}</p>}
      {receiptId === null && <p className="muted">{t(words.none)}</p>}
      {receiptId && !doc && !error && <p className="muted" role="status">{t(words.loading)}</p>}

      {doc && (
        <article className="invoice-sheet receipt-sheet" aria-label={heading ?? undefined}>
          <header className="invoice-head">
            <div>
              <div className="invoice-seller">{doc.seller.name}</div>
              {doc.seller.details.map((line) => <div key={line} className="invoice-muted">{line}</div>)}
            </div>
            <div className="receipt-title">
              <h1 className="invoice-title">{t(words.title)}</h1>
              <div className="invoice-muted"><bdi>{doc.number}</bdi> · <bdi>{doc.date}</bdi></div>
            </div>
          </header>
          {doc.returned && (
            <p className="voucher-returned" role="note">
              <strong>{t(kind === 'ar' ? 'rcpt.bouncedStamp' : 'pay.voidedStamp', { date: doc.returned.date })}</strong>
              {doc.returned.reason && <> · {doc.returned.reason}</>}
            </p>
          )}

          <div className="receipt-amount">
            <div className="invoice-label">{t(words.amount)}</div>
            <div className="receipt-amount-value"><bdi dir="ltr">{doc.amount} {doc.currency}</bdi></div>
            {doc.inWords && <div className="amount-words">{doc.inWords}</div>}
          </div>

          <dl className="receipt-facts">
            <dt>{t(words.party)}</dt>
            <dd><strong>{doc.party.name}</strong>{doc.party.details.map((line) => <div key={line} className="invoice-muted">{line}</div>)}</dd>
            <dt>{t(words.method)}</dt><dd>{doc.method}</dd>
            {doc.reference && (<><dt>{t('rcpt.reference')}</dt><dd><bdi>{doc.reference}</bdi></dd></>)}
            {doc.cheque && (<><dt>{t('chq.cheque')}</dt><dd><bdi>{doc.cheque}</bdi></dd></>)}
            {doc.account && (<><dt>{t(kind === 'ar' ? 'rcpt.into' : 'pay.from')}</dt><dd><bdi>{doc.account}</bdi></dd></>)}
            <dt>{t('rcpt.for')}</dt>
            <dd>
              {doc.settles.length === 0 && !doc.onAccount && t(words.nothingApplied)}
              {doc.settles.length > 0 && (
                <ul className="receipt-settles">
                  {doc.settles.map((s) => (
                    <li key={s.invoice}>{t('rcpt.invoice', { number: s.invoice })} <bdi dir="ltr">{s.amount} {doc.currency}</bdi></li>
                  ))}
                </ul>
              )}
              {doc.onAccount && <div>{t(words.onAccount)} <bdi dir="ltr">{doc.onAccount} {doc.currency}</bdi></div>}
            </dd>
          </dl>

          <div className="receipt-signatures">
            <div><span>{t(words.sign1)}</span></div>
            <div><span>{t(words.sign2)}</span></div>
          </div>
        </article>
      )}
    </main>
  );
}
