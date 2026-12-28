'use client';

import { ArrowLeft, Printer } from 'lucide-react';
import Link from 'next/link';
import { useEffect, useState } from 'react';
import { useLocale } from '../../../components/LocaleProvider';
import { useSession } from '../../../components/SessionProvider';
import { errorText } from '../../../lib/api-error';
import { loadSlowStock, type SlowStock } from '../../../lib/inventory';
import { loadSeller, type PrintSeller } from '../../../lib/invoice-print';
import { slowStockDocument } from '../../../lib/slow-stock-print';

/** Slow-moving stock as a working paper for the write-down review, on a landscape page. Print it or save it as a PDF. */
export default function PrintSlowStockPage() {
  const { token, entityId } = useSession();
  const { locale, t } = useLocale();
  const [query, setQuery] = useState<{ asOf: string; days: number } | null | undefined>(undefined);
  const [slow, setSlow] = useState<SlowStock | null>(null);
  const [company, setCompany] = useState<PrintSeller | null>(null);
  const [error, setError] = useState('');

  useEffect(() => {
    const p = new globalThis.URLSearchParams(globalThis.location.search);
    const asOf = p.get('asOf'); const days = Number(p.get('days'));
    setQuery(asOf && /^\d{4}-\d{2}-\d{2}$/.test(asOf) && Number.isInteger(days) && days >= 0 && days <= 3650 ? { asOf, days } : null);
  }, []);

  useEffect(() => {
    if (!token || !entityId || !query) return;
    let current = true;
    Promise.all([loadSlowStock(token, entityId, query.asOf, query.days), loadSeller(token, entityId)])
      .then(([s, { seller }]) => { if (current) { setSlow(s); setCompany(seller); } })
      .catch((e: unknown) => { if (current) setError(errorText(e, t, t('fail.loadSlowStock'))); });
    return () => { current = false; };
  }, [token, entityId, query, t]);

  const doc = slow && company ? slowStockDocument(slow, company, locale) : null;
  const heading = doc ? `${t('stk.slow.title')} ${doc.asOf}` : null;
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
      {query === null && <p className="muted">{t('valprint.notFound')}</p>}
      {query && !doc && !error && <p className="muted" role="status">{t('slowprint.loading')}</p>}

      {doc && (
        <article className="invoice-sheet landscape-sheet" aria-label={heading ?? undefined}>
          <header className="invoice-head">
            <div>
              <div className="invoice-seller">{doc.company.name}</div>
              {doc.company.details.map((line) => <div key={line} className="invoice-muted">{line}</div>)}
            </div>
            <div className="receipt-title">
              <h1 className="invoice-title">{t('stk.slow.title')}</h1>
              <div className="invoice-muted">{t('slowprint.asOf', { date: doc.asOf, days: doc.days })} · {doc.currency}</div>
            </div>
          </header>
          <p className="invoice-muted">{t('slowprint.intro', { days: doc.days })}</p>
          {doc.rows.length === 0 ? <p className="invoice-muted">{t('stk.slow.empty')}</p> : (
            <table className="invoice-lines">
              <thead>
                <tr>
                  <th>{t('stk.mv.item')}</th><th>{t('stk.mv.warehouse')}</th>
                  <th className="number">{t('stk.mv.quantity')}</th><th className="number">{t('stk.st.average')}</th><th className="number">{t('stk.mv.colValue')}</th>
                  <th className="number">{t('stk.slow.writtenDown')}</th><th>{t('stk.slow.lastOut')}</th><th className="number">{t('stk.slow.idleDays')}</th>
                  <th className="review-cell">{t('slowprint.decision')}</th>
                </tr>
              </thead>
              <tbody>
                {doc.rows.map((r) => (
                  <tr key={r.key}>
                    <td><bdi>{r.item}</bdi></td><td><bdi>{r.warehouse}</bdi></td>
                    <td className="number">{r.quantity}</td><td className="number">{r.average}</td><td className="number"><strong>{r.value}</strong></td>
                    <td className="number">{r.writtenDown}</td>
                    <td className="nowrap">{r.lastOut ? (r.lastOut.never ? t('stk.slow.neverOut', { date: r.lastOut.date }) : <bdi dir="ltr">{r.lastOut.date}</bdi>) : '—'}</td>
                    <td className="number">{r.idleDays}</td>
                    <td className="review-cell" />
                  </tr>
                ))}
              </tbody>
              <tfoot>
                <tr className="statement-closing">
                  <td colSpan={4}>{t('rep.total')}</td>
                  <td className="number">{doc.totalValue}</td><td className="number">{doc.totalWrittenDown}</td><td colSpan={3} />
                </tr>
              </tfoot>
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
