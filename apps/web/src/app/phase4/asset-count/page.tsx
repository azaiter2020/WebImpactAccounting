'use client';

import { ArrowLeft, Printer } from 'lucide-react';
import Link from 'next/link';
import { useEffect, useState } from 'react';
import { useLocale } from '../../../components/LocaleProvider';
import { useSession } from '../../../components/SessionProvider';
import { errorText } from '../../../lib/api-error';
import { assetCountDocument } from '../../../lib/asset-count-print';
import { getVerification, RESULTS, type Verification } from '../../../lib/asset-verification';
import { loadSeller, type PrintSeller } from '../../../lib/invoice-print';

/** An asset count sheet for the counter to take round and tick, or its results once filled in: print it or save it as a PDF. */
export default function PrintAssetCountPage() {
  const { token, entityId } = useSession();
  const { locale, t } = useLocale();
  const [countId, setCountId] = useState<string | null | undefined>(undefined);
  const [count, setCount] = useState<Verification | null>(null);
  const [company, setCompany] = useState<PrintSeller | null>(null);
  const [error, setError] = useState('');

  useEffect(() => { setCountId(new globalThis.URLSearchParams(globalThis.location.search).get('id')); }, []);

  useEffect(() => {
    if (!token || !entityId || !countId) return;
    let current = true;
    Promise.all([getVerification(token, entityId, countId), loadSeller(token, entityId)])
      .then(([c, seller]) => { if (current) { setCount(c); setCompany(seller.seller); } })
      .catch((e: unknown) => { if (current) setError(errorText(e, t, t('acprint.loadFailed'))); });
    return () => { current = false; };
  }, [token, entityId, countId, t]);

  const doc = count && company ? assetCountDocument(count, company, locale) : null;
  const heading = doc ? `${t('acprint.title')} ${doc.number}` : null;
  // The title names the file the print dialog saves.
  useEffect(() => { if (heading) globalThis.document.title = heading; }, [heading]);
  const blanks = doc?.lines.some((l) => l.result === null) ?? false;

  return (
    <main className="print-page">
      <div className="print-toolbar no-print">
        <Link className="button secondary" href="/phase4?section=assets">
          <ArrowLeft size={16} aria-hidden="true" className="flip-rtl" /> {t('acprint.back')}
        </Link>
        <button className="button" type="button" disabled={!doc} onClick={() => globalThis.print()}>
          <Printer size={16} aria-hidden="true" /> {t('print.print')}
        </button>
      </div>

      {error && <p className="error" role="alert">{error}</p>}
      {countId === null && <p className="muted">{t('acprint.notFound')}</p>}
      {countId && !doc && !error && <p className="muted" role="status">{t('acprint.loading')}</p>}

      {doc && (
        <article className={`invoice-sheet${doc.stamp ? ' is-draft' : ''}`} aria-label={heading ?? undefined}>
          {doc.stamp && <div className="invoice-watermark" aria-hidden="true">{t(doc.stamp)}</div>}
          <header className="invoice-head">
            <div>
              <div className="invoice-seller">{doc.company.name}</div>
              {doc.company.details.map((line) => <div key={line} className="invoice-muted">{line}</div>)}
            </div>
            <h1 className="invoice-title">{t('acprint.title')}</h1>
          </header>

          <section className="invoice-parties">
            <div>
              <div className="invoice-label">{t('acount.branch')}</div>
              <div className="invoice-buyer"><bdi>{doc.branch}</bdi></div>
              <div className="invoice-muted">{doc.tally}</div>
              {doc.note && <div className="invoice-muted">{t('acount.note')}: {doc.note}</div>}
            </div>
            <dl className="invoice-facts">
              <dt>{t('acount.number')}</dt><dd><bdi>{doc.number}</bdi></dd>
              <dt>{t('acount.date')}</dt><dd><bdi>{doc.date}</bdi></dd>
              <dt>{t('p4.col.status')}</dt><dd>{doc.status}</dd>
            </dl>
          </section>

          {blanks && <p className="invoice-muted">{t('acprint.howTo')}</p>}
          <table className="invoice-lines">
            <thead>
              <tr>
                <th>#</th><th>{t('p4.col.number')}</th><th>{t('p4.name')}</th><th>{t('acount.expectedAt')}</th><th>{t('aplace.custodian')}</th>
                <th>{t('acount.result')}</th><th className="count-note">{t('acount.note')}</th>
              </tr>
            </thead>
            <tbody>
              {doc.lines.map((l) => (
                <tr key={l.number}>
                  <td>{l.number}</td><td><bdi>{l.asset}</bdi></td><td>{l.name}</td><td>{l.expectedAt}</td><td><bdi>{l.custodian}</bdi></td>
                  <td>{l.result ?? (
                    <span className="tick-boxes">
                      {RESULTS.map((r) => <span key={r}><span className="tick-box" aria-hidden="true" /> {t(`acount.result.${r}`)}</span>)}
                    </span>
                  )}</td>
                  <td className="count-note">{l.note}</td>
                </tr>
              ))}
              {blanks && [1, 2, 3].map((n) => (
                <tr key={`blank-${n}`} className="blank-row"><td>+</td><td /><td /><td /><td /><td /><td className="count-note" /></tr>
              ))}
            </tbody>
          </table>

          <div className="voucher-steps">
            {doc.steps.map((s) => (
              <p key={s.label}>
                <span className="invoice-label">{t(s.label)}</span> <bdi>{s.name}</bdi>{s.on && <> · <bdi>{s.on}</bdi></>}
              </p>
            ))}
          </div>

          <div className="receipt-signatures">
            <div><span>{t('acprint.signCounter')}</span></div>
            <div><span>{t('acprint.signChecker')}</span></div>
          </div>
        </article>
      )}
    </main>
  );
}
