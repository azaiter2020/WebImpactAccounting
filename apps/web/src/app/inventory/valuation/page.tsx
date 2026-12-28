'use client';

import { ArrowLeft, Printer } from 'lucide-react';
import Link from 'next/link';
import { useEffect, useState } from 'react';
import { useLocale } from '../../../components/LocaleProvider';
import { useSession } from '../../../components/SessionProvider';
import { errorText } from '../../../lib/api-error';
import { loadStockValuation, type StockValuation } from '../../../lib/inventory';
import { loadSeller, type PrintSeller } from '../../../lib/invoice-print';
import { valuationDocument } from '../../../lib/valuation-print';

/** The stock valuation for a window as a working paper to sign, on a landscape page. Print it or save it as a PDF. */
export default function PrintStockValuationPage() {
  const { token, entityId } = useSession();
  const { locale, t } = useLocale();
  const [range, setRange] = useState<{ from: string; to: string } | null | undefined>(undefined);
  const [valuation, setValuation] = useState<StockValuation | null>(null);
  const [company, setCompany] = useState<PrintSeller | null>(null);
  const [error, setError] = useState('');

  useEffect(() => {
    const p = new globalThis.URLSearchParams(globalThis.location.search);
    const from = p.get('from'); const to = p.get('to');
    setRange(from && to ? { from, to } : null);
  }, []);

  useEffect(() => {
    if (!token || !entityId || !range) return;
    let current = true;
    Promise.all([loadStockValuation(token, entityId, range.from, range.to), loadSeller(token, entityId)])
      .then(([v, { seller }]) => { if (current) { setValuation(v); setCompany(seller); } })
      .catch((e: unknown) => { if (current) setError(errorText(e, t, t('fail.loadTheStockValuation'))); });
    return () => { current = false; };
  }, [token, entityId, range, t]);

  const doc = valuation && company ? valuationDocument(valuation, company, locale) : null;
  const heading = doc ? `${t('stk.val.title')} ${doc.from} – ${doc.to}` : null;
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
      {range === null && <p className="muted">{t('valprint.notFound')}</p>}
      {range && !doc && !error && <p className="muted" role="status">{t('valprint.loading')}</p>}

      {doc && (
        <article className="invoice-sheet landscape-sheet" aria-label={heading ?? undefined}>
          <header className="invoice-head">
            <div>
              <div className="invoice-seller">{doc.company.name}</div>
              {doc.company.details.map((line) => <div key={line} className="invoice-muted">{line}</div>)}
            </div>
            <div className="receipt-title">
              <h1 className="invoice-title">{t('stk.val.title')}</h1>
              <div className="invoice-muted"><bdi dir="ltr">{doc.from}</bdi> – <bdi dir="ltr">{doc.to}</bdi> · {doc.currency}</div>
            </div>
          </header>
          <p className="invoice-muted">{t('stk.val.intro')}</p>
          {doc.itemCount === 0 ? <p className="invoice-muted">{t('stk.val.empty')}</p> : (
            <table className="invoice-lines valuation-print">
              <thead>
                <tr>
                  <th rowSpan={2}>{t('stk.mv.item')}</th>
                  <th colSpan={2} className="center">{t('stk.val.opening')}</th><th colSpan={2} className="center">{t('stk.val.in')}</th>
                  <th colSpan={2} className="center">{t('stk.val.out')}</th><th colSpan={3} className="center">{t('stk.val.closing')}</th>
                </tr>
                <tr>
                  <th className="number">{t('stk.mv.quantity')}</th><th className="number">{t('stk.mv.colValue')}</th>
                  <th className="number">{t('stk.mv.quantity')}</th><th className="number">{t('stk.mv.colValue')}</th>
                  <th className="number">{t('stk.mv.quantity')}</th><th className="number">{t('stk.mv.colValue')}</th>
                  <th className="number">{t('stk.mv.quantity')}</th><th className="number">{t('stk.st.average')}</th><th className="number">{t('stk.mv.colValue')}</th>
                </tr>
              </thead>
              {doc.accounts.map((a) => (
                <tbody key={a.key}>
                  <tr className="invoice-group"><th colSpan={10} scope="rowgroup"><bdi>{a.label ?? t('stk.val.noAccount')}</bdi></th></tr>
                  {a.rows.map((r) => (
                    <tr key={r.code}>
                      <td><bdi>{r.code}</bdi> {r.name}</td>
                      <td className="number">{r.quantity.opening}</td><td className="number">{r.value.opening}</td>
                      <td className="number">{r.quantity.in}</td><td className="number">{r.value.in}</td>
                      <td className="number">{r.quantity.out}</td><td className="number">{r.value.out}</td>
                      <td className="number">{r.quantity.closing}</td><td className="number">{r.average}</td><td className="number"><strong>{r.value.closing}</strong></td>
                    </tr>
                  ))}
                  <tr className="statement-carried">
                    <td>{t('stk.val.accountTotal')}</td>
                    <td /><td className="number">{a.total.opening}</td><td /><td className="number">{a.total.in}</td>
                    <td /><td className="number">{a.total.out}</td><td /><td /><td className="number">{a.total.closing}</td>
                  </tr>
                </tbody>
              ))}
              <tfoot>
                <tr className="statement-closing">
                  <td>{t('rep.total')}</td>
                  <td /><td className="number">{doc.total.opening}</td><td /><td className="number">{doc.total.in}</td>
                  <td /><td className="number">{doc.total.out}</td><td /><td /><td className="number">{doc.total.closing}</td>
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
