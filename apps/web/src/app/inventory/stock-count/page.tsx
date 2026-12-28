'use client';

import { ArrowLeft, Printer } from 'lucide-react';
import Link from 'next/link';
import { useEffect, useState } from 'react';
import { useLocale } from '../../../components/LocaleProvider';
import { useSession } from '../../../components/SessionProvider';
import { errorText } from '../../../lib/api-error';
import { loadSeller, type PrintSeller } from '../../../lib/invoice-print';
import { stockCountDocument } from '../../../lib/stock-count-print';
import { getStockCount, type StockCount } from '../../../lib/stock-counts';

/** A stock count sheet for the counter to take round a warehouse, or its results once posted: print it or save it as a PDF. */
export default function PrintStockCountPage() {
  const { token, entityId } = useSession();
  const { locale, t } = useLocale();
  const [countId, setCountId] = useState<string | null | undefined>(undefined);
  const [count, setCount] = useState<StockCount | null>(null);
  const [company, setCompany] = useState<PrintSeller | null>(null);
  const [withExpected, setWithExpected] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => { setCountId(new globalThis.URLSearchParams(globalThis.location.search).get('id')); }, []);

  useEffect(() => {
    if (!token || !entityId || !countId) return;
    let current = true;
    Promise.all([getStockCount(token, entityId, countId), loadSeller(token, entityId)])
      .then(([c, seller]) => { if (current) { setCount(c); setCompany(seller.seller); } })
      .catch((e: unknown) => { if (current) setError(errorText(e, t, t('stcprint.loadFailed'))); });
    return () => { current = false; };
  }, [token, entityId, countId, t]);

  const doc = count && company ? stockCountDocument(count, company, locale, withExpected) : null;
  const heading = doc ? `${t('stcprint.title')} ${doc.number}` : null;
  // The title names the file the print dialog saves.
  useEffect(() => { if (heading) globalThis.document.title = heading; }, [heading]);

  return (
    <main className="print-page">
      <div className="print-toolbar no-print">
        <Link className="button secondary" href="/inventory">
          <ArrowLeft size={16} aria-hidden="true" className="flip-rtl" /> {t('stcprint.back')}
        </Link>
        {doc?.open && (
          <label className="checkbox">
            <input type="checkbox" checked={withExpected} onChange={(e) => setWithExpected(e.target.checked)} /> {t('stcprint.showExpected')}
          </label>
        )}
        <button className="button" type="button" disabled={!doc} onClick={() => globalThis.print()}>
          <Printer size={16} aria-hidden="true" /> {t('print.print')}
        </button>
      </div>

      {error && <p className="error" role="alert">{error}</p>}
      {countId === null && <p className="muted">{t('stcprint.notFound')}</p>}
      {countId && !doc && !error && <p className="muted" role="status">{t('stcprint.loading')}</p>}

      {doc && (
        <article className={`invoice-sheet${doc.stamp ? ' is-draft' : ''}`} aria-label={heading ?? undefined}>
          {doc.stamp && <div className="invoice-watermark" aria-hidden="true">{t(doc.stamp)}</div>}
          <header className="invoice-head">
            <div>
              <div className="invoice-seller">{doc.company.name}</div>
              {doc.company.details.map((line) => <div key={line} className="invoice-muted">{line}</div>)}
            </div>
            <h1 className="invoice-title">{t('stcprint.title')}</h1>
          </header>

          <section className="invoice-parties">
            <div>
              <div className="invoice-label">{t('stcprint.warehouse')}</div>
              <div className="invoice-buyer"><bdi>{doc.warehouse}</bdi></div>
              {doc.note && <div className="invoice-muted">{t('stc.note')}: {doc.note}</div>}
            </div>
            <dl className="invoice-facts">
              <dt>{t('stc.number')}</dt><dd><bdi>{doc.number}</bdi></dd>
              <dt>{t('stc.date')}</dt><dd><bdi>{doc.date}</bdi></dd>
              <dt>{t('stc.statusLabel')}</dt><dd>{doc.status}</dd>
            </dl>
          </section>

          {doc.open && <p className="invoice-muted">{t('stcprint.howTo')}</p>}
          <table className="invoice-lines">
            <thead>
              <tr>
                <th>#</th><th>{t('stcprint.item')}</th><th>{t('stcprint.unit')}</th>
                {doc.showExpected && <th className="number">{t('stc.expected')}</th>}
                <th className={doc.open ? 'count-note' : 'number'}>{t('stc.counted')}</th>
                {!doc.open && <th className="number">{t('stc.difference')}</th>}
              </tr>
            </thead>
            <tbody>
              {doc.lines.map((l) => (
                <tr key={l.number}>
                  <td>{l.number}</td><td><bdi>{l.code}</bdi> {l.name}</td><td>{l.unit}</td>
                  {doc.showExpected && <td className="number"><bdi dir="ltr">{l.expected}</bdi></td>}
                  <td className={doc.open ? 'count-note' : 'number'}><bdi dir="ltr">{l.counted}</bdi></td>
                  {!doc.open && <td className="number"><bdi dir="ltr">{l.difference}</bdi></td>}
                </tr>
              ))}
              {doc.open && [1, 2, 3, 4, 5].map((n) => (
                <tr key={`blank-${n}`} className="blank-row"><td>+</td><td /><td />{doc.showExpected && <td />}<td className="count-note" /></tr>
              ))}
            </tbody>
          </table>

          <div className="voucher-steps">
            {doc.steps.map((s) => (
              <p key={s.label}>
                <span className="invoice-label">{t(s.label)}</span> <bdi>{s.name}</bdi>{s.on && <> · <bdi dir="ltr">{s.on}</bdi></>}
              </p>
            ))}
          </div>

          <div className="receipt-signatures">
            <div><span>{t('stcprint.signCounter')}</span></div>
            <div><span>{t('stcprint.signChecker')}</span></div>
          </div>
        </article>
      )}
    </main>
  );
}
