'use client';

import { ArrowLeft, Printer } from 'lucide-react';
import Link from 'next/link';
import { Fragment, useEffect, useState } from 'react';
import { useLocale } from '../../../components/LocaleProvider';
import { useSession } from '../../../components/SessionProvider';
import { errorText } from '../../../lib/api-error';
import { loadSeller, type PrintSeller } from '../../../lib/invoice-print';
import { localToday } from '../../../lib/periods';
import { listStockToReorder, type ReorderLine } from '../../../lib/reorder';
import { reorderDocument } from '../../../lib/reorder-print';

/** The stock to reorder as a buying list for the buyer and approver, on a landscape page. Print it or save it as a PDF. */
export default function PrintReorderPage() {
  const { token, entityId } = useSession();
  const { locale, t } = useLocale();
  const [all, setAll] = useState<boolean | undefined>(undefined);
  const [lines, setLines] = useState<ReorderLine[] | null>(null);
  const [company, setCompany] = useState<PrintSeller | null>(null);
  const [today, setToday] = useState('');
  const [error, setError] = useState('');

  useEffect(() => {
    setAll(new globalThis.URLSearchParams(globalThis.location.search).get('all') === '1');
    setToday(localToday(new Date()));
  }, []);

  useEffect(() => {
    if (!token || !entityId || all === undefined) return;
    let current = true;
    Promise.all([listStockToReorder(token, entityId, all), loadSeller(token, entityId)])
      .then(([l, { seller }]) => { if (current) { setLines(l); setCompany(seller); } })
      .catch((e: unknown) => { if (current) setError(errorText(e, t, t('fail.loadReorder'))); });
    return () => { current = false; };
  }, [token, entityId, all, t]);

  const doc = lines && company && today ? reorderDocument(lines, company, today, all === true, locale) : null;
  const heading = doc ? `${t('rordprint.title')} ${doc.date}` : null;
  // The title names the file the print dialog saves.
  useEffect(() => { if (heading) globalThis.document.title = heading; }, [heading]);

  return (
    <main className="print-page landscape-page">
      <div className="print-toolbar no-print">
        <Link className="button secondary" href="/inventory"><ArrowLeft size={16} aria-hidden="true" className="flip-rtl" /> {t('valprint.back')}</Link>
        <button className="button" type="button" disabled={!doc} onClick={() => globalThis.print()}>
          <Printer size={16} aria-hidden="true" /> {t('valprint.print')}
        </button>
      </div>

      {error && <p className="error" role="alert">{error}</p>}
      {!doc && !error && <p className="muted" role="status">{t('rordprint.loading')}</p>}

      {doc && (
        <article className="invoice-sheet landscape-sheet" aria-label={heading ?? undefined}>
          <header className="invoice-head">
            <div>
              <div className="invoice-seller">{doc.company.name}</div>
              {doc.company.details.map((line) => <div key={line} className="invoice-muted">{line}</div>)}
            </div>
            <div className="receipt-title">
              <h1 className="invoice-title">{t('rordprint.title')}</h1>
              <div className="invoice-muted"><bdi>{t('rordprint.date', { date: doc.date })}</bdi> · {t(doc.all ? 'rordprint.scopeAll' : 'rordprint.scopeDue')}</div>
            </div>
          </header>
          <p className="invoice-muted">{t('rordprint.intro')}</p>
          {doc.count === 0 ? <p className="invoice-muted">{doc.all ? t('rord.noLevels') : t('rord.nothing')}</p> : (
            <table className="invoice-lines">
              <thead>
                <tr>
                  <th>{t('stk.mv.item')}</th><th>{t('stk.mv.warehouse')}</th>
                  <th className="number">{t('rord.onHand')}</th><th className="number">{t('rord.onOrder')}</th><th className="number">{t('rord.committed')}</th>
                  <th className="number">{t('rord.expected')}</th><th className="number">{t('rord.point')}</th><th className="number">{t('rordprint.lot')}</th>
                  <th className="number">{t('rord.suggested')}</th><th className="number">{t('rord.lastPrice')}</th>
                  <th className="review-cell">{t('rordprint.ordered')}</th>
                </tr>
              </thead>
              <tbody>
                {doc.groups.map((g) => (
                  <Fragment key={g.key}>
                    <tr className="invoice-group">
                      <td colSpan={11}><strong><bdi>{g.supplier ?? t('rordprint.noSupplier')}</bdi></strong> · {t('rordprint.lines', { count: String(g.rows.length) })}</td>
                    </tr>
                    {g.rows.map((r) => (
                      <tr key={r.key}>
                        <td><bdi>{r.item}</bdi></td><td><bdi>{r.warehouse}</bdi></td>
                        <td className="number">{r.onHand}</td><td className="number">{r.onOrder}</td><td className="number">{r.committed}</td>
                        <td className="number"><strong>{r.expected}</strong></td><td className="number">{r.point}</td><td className="number">{r.lot}</td>
                        <td className="number"><strong>{r.suggested}</strong></td>
                        <td className="number">
                          <bdi dir="ltr">{r.lastPrice}</bdi>
                          {r.lastOrder && <div className="invoice-muted"><bdi dir="ltr">{r.lastOrder}</bdi></div>}
                        </td>
                        <td className="review-cell" />
                      </tr>
                    ))}
                  </Fragment>
                ))}
              </tbody>
            </table>
          )}
          <div className="receipt-signatures">
            {doc.signatures.map((key) => <div key={key}><span>{t(key)}</span></div>)}
          </div>
        </article>
      )}
    </main>
  );
}
