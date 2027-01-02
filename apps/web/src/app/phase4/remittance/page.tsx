'use client';

import { ArrowLeft, Printer } from 'lucide-react';
import Link from 'next/link';
import { Fragment, useEffect, useState } from 'react';
import { useLocale } from '../../../components/LocaleProvider';
import { useSession } from '../../../components/SessionProvider';
import { errorText } from '../../../lib/api-error';
import { loadSeller, type PrintSeller } from '../../../lib/invoice-print';
import { listRemittances, type Remittance } from '../../../lib/payroll';
import { remittanceDocument } from '../../../lib/remittance-print';

/** A payment of payroll deductions or contributions to the authorities, as a payment voucher. Print it or save it as a PDF. */
export default function PrintRemittancePage() {
  const { token, entityId } = useSession();
  const { locale, t } = useLocale();
  const [id, setId] = useState<string | null | undefined>(undefined);
  const [loaded, setLoaded] = useState<{ r: Remittance | null; company: PrintSeller; currency: string } | null>(null);
  const [error, setError] = useState('');

  useEffect(() => { setId(new globalThis.URLSearchParams(globalThis.location.search).get('id') || null); }, []);

  useEffect(() => {
    if (!token || !entityId || !id) return;
    let current = true;
    Promise.all([listRemittances(token, entityId), loadSeller(token, entityId)])
      .then(([list, { seller, baseCurrency }]) => {
        if (current) setLoaded({ r: list.remittances.find((x) => x.id === id) ?? null, company: seller, currency: baseCurrency ?? '' });
      })
      .catch((e: unknown) => { if (current) setError(errorText(e, t, t('rm.failed'))); });
    return () => { current = false; };
  }, [token, entityId, id, t]);

  const doc = loaded?.r ? remittanceDocument(loaded.r, loaded.company, loaded.currency, locale) : null;
  const heading = doc ? `${t('rmprint.title')} ${doc.number}` : null;
  // The title names the file the print dialog saves.
  useEffect(() => { if (heading) globalThis.document.title = heading; }, [heading]);

  return (
    <main className="print-page">
      <div className="print-toolbar no-print">
        <Link className="button secondary" href="/payroll"><ArrowLeft size={16} aria-hidden="true" className="flip-rtl" /> {t('rmprint.back')}</Link>
        <button className="button" type="button" disabled={!doc} onClick={() => globalThis.print()}>
          <Printer size={16} aria-hidden="true" /> {t('valprint.print')}
        </button>
      </div>

      {error && <p className="error" role="alert">{error}</p>}
      {(id === null || (loaded && !loaded.r)) && <p className="muted">{t('rmprint.notFound')}</p>}
      {id && !loaded && !error && <p className="muted" role="status">{t('rmprint.loading')}</p>}

      {doc && (
        <article className="invoice-sheet receipt-sheet" aria-label={heading ?? undefined}>
          <header className="invoice-head">
            <div>
              <div className="invoice-seller">{doc.company.name}</div>
              {doc.company.details.map((line) => <div key={line} className="invoice-muted">{line}</div>)}
            </div>
            <div className="receipt-title">
              <h1 className="invoice-title">{t('rmprint.title')}</h1>
              <div className="invoice-muted"><bdi>{doc.number}</bdi> · <bdi dir="ltr">{doc.date}</bdi></div>
            </div>
          </header>

          <div className="receipt-amount">
            <div className="invoice-label">{t(doc.kind)}</div>
            <div className="receipt-amount-value"><bdi dir="ltr">{doc.amount} {doc.currency}</bdi></div>
            {doc.inWords && <div className="amount-words">{doc.inWords}</div>}
          </div>

          <dl className="receipt-facts">
            {doc.facts.map((f) => <Fragment key={f.label}><dt>{t(f.label)}</dt><dd><bdi>{f.value}</bdi></dd></Fragment>)}
          </dl>

          <div className="receipt-signatures">
            {doc.signatures.map((key) => <div key={key}><span>{t(key)}</span></div>)}
          </div>
        </article>
      )}
    </main>
  );
}
