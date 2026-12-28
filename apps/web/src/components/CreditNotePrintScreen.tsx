'use client';

import { errorText } from '../lib/api-error';
import { ArrowLeft, Printer } from 'lucide-react';
import Link from 'next/link';
import { useEffect, useState } from 'react';
import { useLocale } from './LocaleProvider';
import { useSession } from './SessionProvider';
import { listParties } from '../lib/ar-ap';
import { creditNoteDocument, getCreditNote, type CreditNoteDocument } from '../lib/credit-notes';
import { loadSeller, type PrintParty } from '../lib/invoice-print';

/**
 * One credit note printed: a customer's laid out for the customer, or (ap) a supplier's as the company files it.
 * Print it, or save it as a PDF from the print dialog.
 */
export function CreditNotePrintScreen({ kind }: { kind: 'ar' | 'ap' }) {
  const { token, entityId } = useSession();
  const { locale, t } = useLocale();
  const [noteId, setNoteId] = useState<string | null | undefined>(undefined);
  const [loaded, setLoaded] = useState<{ build: (l: typeof locale) => CreditNoteDocument } | null>(null);
  const [error, setError] = useState('');

  useEffect(() => { setNoteId(new globalThis.URLSearchParams(globalThis.location.search).get('id')); }, []);

  useEffect(() => {
    if (!token || !entityId || !noteId) return;
    let current = true;
    (async () => {
      const [note, { seller, baseCurrency: base }, customers] = await Promise.all([
        getCreditNote(token, entityId, kind, noteId),
        loadSeller(token, entityId),
        listParties(token, entityId, kind) as Promise<PrintParty[]>,
      ]);
      const buyer = customers.find((c) => c.id === note.partyId) ?? null;
      const baseCurrency = base ?? note.currency;
      if (current) setLoaded({ build: (l) => creditNoteDocument(note, seller, buyer, baseCurrency, l, kind) });
    })().catch((e: unknown) => { if (current) setError(errorText(e, t, t('fail.loadTheCreditNote'))); });
    return () => { current = false; };
  }, [token, entityId, noteId, kind, t]);

  const doc = loaded?.build(locale) ?? null;
  // The title names the file the print dialog saves.
  const heading = doc ? `${t(doc.title)} ${doc.number}` : null;
  useEffect(() => { if (heading) globalThis.document.title = heading; }, [heading]);

  return (
    <main className="print-page">
      <div className="print-toolbar no-print">
        <Link className="button secondary" href={`/${kind}/invoices`}><ArrowLeft size={16} aria-hidden="true" className="flip-rtl" /> {t('cn.print.back')}</Link>
        <button className="button" type="button" disabled={!doc} onClick={() => globalThis.print()}>
          <Printer size={16} aria-hidden="true" /> {t('print.print')}
        </button>
      </div>

      {error && <p className="error" role="alert">{error}</p>}
      {noteId === null && <p className="muted">{t('print.notFound')}</p>}
      {noteId && !doc && !error && <p className="muted" role="status">{t('print.loading')}</p>}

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
              <div className="invoice-label">{t(doc.partyLabel)}</div>
              <div className="invoice-buyer">{doc.buyer.name}</div>
              {doc.buyer.details.map((line) => <div key={line} className="invoice-muted"><bdi>{line}</bdi></div>)}
              {doc.supplierReference && <div className="invoice-muted">{t('cn.print.supplierRef')}: <bdi>{doc.supplierReference}</bdi></div>}
            </div>
            <dl className="invoice-facts">
              <dt>{t('cn.print.number')}</dt><dd><bdi>{doc.number}</bdi></dd>
              <dt>{t('cn.print.date')}</dt><dd><bdi>{doc.date}</bdi></dd>
              <dt>{t('cn.print.invoice')}</dt><dd><bdi>{doc.invoiceNumber}</bdi></dd>
              <dt>{t('print.currency')}</dt><dd>{doc.currency}</dd>
            </dl>
          </section>

          <p><span className="invoice-label">{t('cn.print.reason')}</span> {doc.reason}</p>

          <table className="invoice-lines">
            <thead>
              <tr>
                <th>#</th>{doc.lines.some((l) => l.item) && <th>{t('print.item')}</th>}<th>{t('print.description')}</th><th className="number">{t('print.quantity')}</th><th className="number">{t('print.unitPrice')}</th>
                <th className="number">{t('print.net')}</th><th className="number">{t('print.tax')}</th><th className="number">{t('print.lineTotal')}</th>
              </tr>
            </thead>
            <tbody>
              {doc.lines.map((l) => (
                <tr key={l.number}>
                  <td>{l.number}</td>{doc.lines.some((x) => x.item) && <td className="nowrap"><bdi>{l.item}</bdi></td>}<td>{l.description}</td><td className="number">{l.quantity}</td><td className="number">{l.unitPrice}</td>
                  <td className="number">{l.net}</td><td className="number">{l.tax}</td><td className="number">{l.total}</td>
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
          {doc.inBase && <p className="invoice-muted invoice-base">{t('print.baseTotal', doc.inBase)}</p>}

          {doc.signatures && (
            <div className="receipt-signatures">
              <div><span>{t('apvprint.signPrepared')}</span></div>
              <div><span>{t('cn.print.signApproved')}</span></div>
            </div>
          )}
        </article>
      )}
    </main>
  );
}
