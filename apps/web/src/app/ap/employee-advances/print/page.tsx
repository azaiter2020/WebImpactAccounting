'use client';

import { ArrowLeft, Printer } from 'lucide-react';
import Link from 'next/link';
import { Fragment, useEffect, useState } from 'react';
import { useLocale } from '../../../../components/LocaleProvider';
import { useSession } from '../../../../components/SessionProvider';
import { advanceDocument } from '../../../../lib/advance-print';
import { errorText } from '../../../../lib/api-error';
import { getAdvance, type Advance } from '../../../../lib/employee-advances';
import { loadSeller, type PrintSeller } from '../../../../lib/invoice-print';

/** One employee advance laid out for the employee to sign for: print it or save it as a PDF. */
export default function PrintAdvancePage() {
  const { token, entityId } = useSession();
  const { locale, t } = useLocale();
  const [advanceId, setAdvanceId] = useState<string | null | undefined>(undefined);
  const [advance, setAdvance] = useState<Advance | null>(null);
  const [company, setCompany] = useState<{ seller: PrintSeller; baseCurrency: string | null } | null>(null);
  const [error, setError] = useState('');

  useEffect(() => { setAdvanceId(new globalThis.URLSearchParams(globalThis.location.search).get('id')); }, []);

  useEffect(() => {
    if (!token || !entityId || !advanceId) return;
    let current = true;
    Promise.all([getAdvance(token, entityId, advanceId), loadSeller(token, entityId)])
      .then(([a, seller]) => { if (current) { setAdvance(a); setCompany(seller); } })
      .catch((e: unknown) => { if (current) setError(errorText(e, t, t('advprint.loadFailed'))); });
    return () => { current = false; };
  }, [token, entityId, advanceId, t]);

  const doc = advance && company ? advanceDocument(advance, company.seller, company.baseCurrency ?? '', locale) : null;
  const heading = doc ? `${t('advprint.title')} ${doc.number}` : null;
  // The title names the file the print dialog saves.
  useEffect(() => { if (heading) globalThis.document.title = heading; }, [heading]);

  return (
    <main className="print-page">
      <div className="print-toolbar no-print">
        <Link className="button secondary" href={advance ? `/ap/employee-advances?id=${encodeURIComponent(advance.id)}` : '/ap/employee-advances'}>
          <ArrowLeft size={16} aria-hidden="true" className="flip-rtl" /> {t('advprint.back')}
        </Link>
        <button className="button" type="button" disabled={!doc} onClick={() => globalThis.print()}>
          <Printer size={16} aria-hidden="true" /> {t('print.print')}
        </button>
      </div>

      {error && <p className="error" role="alert">{error}</p>}
      {advanceId === null && <p className="muted">{t('advprint.notFound')}</p>}
      {advanceId && !doc && !error && <p className="muted" role="status">{t('advprint.loading')}</p>}

      {doc && (
        <article className={`invoice-sheet receipt-sheet${doc.stamp ? ' is-draft' : ''}`} aria-label={heading ?? undefined}>
          {doc.stamp && <div className="invoice-watermark" aria-hidden="true">{t(doc.stamp)}</div>}
          <header className="invoice-head">
            <div>
              <div className="invoice-seller">{doc.company.name}</div>
              {doc.company.details.map((line) => <div key={line} className="invoice-muted">{line}</div>)}
            </div>
            <div className="receipt-title">
              <h1 className="invoice-title">{t('advprint.title')}</h1>
              <div className="invoice-muted"><bdi>{doc.number}</bdi> · <bdi>{doc.date}</bdi></div>
            </div>
          </header>

          <div className="receipt-amount">
            <div className="invoice-label">{t('ec.col.amount')}</div>
            <div className="receipt-amount-value"><bdi dir="ltr">{doc.amount} {doc.currency}</bdi></div>
            {doc.inWords && <div className="amount-words">{doc.inWords}</div>}
          </div>

          <dl className="receipt-facts">
            <dt>{t('ec.col.employee')}</dt><dd><strong><bdi>{doc.employee}</bdi></strong></dd>
            {doc.purpose && <><dt>{t('adv.purpose')}</dt><dd>{doc.purpose}</dd></>}
            <dt>{t('ecprint.status')}</dt><dd>{doc.status}</dd>
            <dt>{t('adv.account')}</dt><dd><bdi>{doc.account}</bdi></dd>
            {doc.instalment && <><dt>{t('adv.instalment')}</dt><dd><bdi dir="ltr">{doc.instalment} {doc.currency}</bdi></dd></>}
            {doc.used.length > 0 && <><dt>{t('adv.usedBy')}</dt><dd><bdi>{doc.used.join(' · ')}</bdi></dd></>}
            {doc.returned.length > 0 && <><dt>{t('adv.returnedBy')}</dt><dd>{doc.returned.map((line) => <div key={line}>{line}</div>)}</dd></>}
            {(doc.used.length > 0 || doc.returned.length > 0) && <><dt>{t('adv.col.open')}</dt><dd><bdi dir="ltr">{doc.open} {doc.currency}</bdi></dd></>}
            {doc.steps.map((s) => (
              <Fragment key={s.label}>
                <dt>{t(s.label)}</dt><dd><bdi>{s.name}</bdi>{s.on && <> · <bdi>{s.on}</bdi></>}</dd>
              </Fragment>
            ))}
          </dl>

          <div className="receipt-signatures">
            <div><span>{t('advprint.receivedBy')}</span></div>
            <div><span>{t('ec.approvedBy')}</span></div>
          </div>
        </article>
      )}
    </main>
  );
}
