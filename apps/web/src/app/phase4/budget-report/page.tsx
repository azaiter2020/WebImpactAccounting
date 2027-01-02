'use client';

import { ArrowLeft, Printer } from 'lucide-react';
import Link from 'next/link';
import { Fragment, useEffect, useState } from 'react';
import { useLocale } from '../../../components/LocaleProvider';
import { useSession } from '../../../components/SessionProvider';
import { errorText } from '../../../lib/api-error';
import { budgetReportDocument } from '../../../lib/budget-print';
import { loadBudgetVsActual, type BudgetVsActual } from '../../../lib/budgets';
import { loadSeller, type PrintSeller } from '../../../lib/invoice-print';

/** A budget against actuals to a date, as a variance report with room to explain each line, on a landscape page. */
export default function PrintBudgetReportPage() {
  const { token, entityId } = useSession();
  const { locale, t } = useLocale();
  const [query, setQuery] = useState<{ id: string; asOf: string } | null | undefined>(undefined);
  const [loaded, setLoaded] = useState<{ c: BudgetVsActual; company: PrintSeller } | null>(null);
  const [error, setError] = useState('');

  useEffect(() => {
    const p = new globalThis.URLSearchParams(globalThis.location.search);
    const id = p.get('id'); const asOf = p.get('asOf');
    setQuery(id && asOf && /^\d{4}-\d{2}-\d{2}$/.test(asOf) ? { id, asOf } : null);
  }, []);

  useEffect(() => {
    if (!token || !entityId || !query) return;
    let current = true;
    Promise.all([loadBudgetVsActual(token, entityId, query.id, query.asOf), loadSeller(token, entityId)])
      .then(([c, { seller }]) => { if (current) setLoaded({ c, company: seller }); })
      .catch((e: unknown) => { if (current) setError(errorText(e, t, t('bud.loadFailed'))); });
    return () => { current = false; };
  }, [token, entityId, query, t]);

  const doc = loaded ? budgetReportDocument(loaded.c, loaded.company, locale) : null;
  const heading = doc ? `${t('budprint.title')} ${doc.name} ${doc.asOf}` : null;
  // The title names the file the print dialog saves.
  useEffect(() => { if (heading) globalThis.document.title = heading; }, [heading]);
  const columns = doc?.byDimension ? 8 : 7;

  return (
    <main className="print-page landscape-page">
      <div className="print-toolbar no-print">
        <Link className="button secondary" href="/budgets"><ArrowLeft size={16} aria-hidden="true" className="flip-rtl" /> {t('budprint.back')}</Link>
        <button className="button" type="button" disabled={!doc} onClick={() => globalThis.print()}>
          <Printer size={16} aria-hidden="true" /> {t('valprint.print')}
        </button>
      </div>

      {error && <p className="error" role="alert">{error}</p>}
      {query === null && <p className="muted">{t('budprint.notFound')}</p>}
      {query && !doc && !error && <p className="muted" role="status">{t('budprint.loading')}</p>}

      {doc && (
        <article className="invoice-sheet landscape-sheet" aria-label={heading ?? undefined}>
          <header className="invoice-head">
            <div>
              <div className="invoice-seller">{doc.company.name}</div>
              {doc.company.details.map((line) => <div key={line} className="invoice-muted">{line}</div>)}
            </div>
            <div className="receipt-title">
              <h1 className="invoice-title">{t('budprint.title')}</h1>
              <div className="invoice-muted">
                <bdi>{doc.name}</bdi> · {t('budprint.version', { version: doc.version })}{doc.year && <> · <bdi>{doc.year}</bdi></>}
              </div>
              <div className="invoice-muted">{t('cash.asOf')} <bdi dir="ltr">{doc.asOf}</bdi></div>
            </div>
          </header>
          {doc.draft && <p className="invoice-draft-note">{t('budprint.draft')}</p>}
          <p className="invoice-muted">{t('bud.intro', { date: doc.asOf, started: doc.started, periods: doc.periods })}</p>
          <table className="invoice-lines">
            <thead>
              <tr>
                <th>{t('bud.account')}</th>{doc.byDimension && <th>{t('bud.dimension')}</th>}
                <th className="number">{t('bud.colBudget')}</th><th className="number">{t('bud.colToDate')}</th>
                <th className="number">{t('bud.colActual')}</th><th className="number">{t('bud.colVariance')}</th><th>{t('bud.colAssessment')}</th>
                <th className="review-cell">{t('budprint.explanation')}</th>
              </tr>
            </thead>
            <tbody>
              {doc.sections.map((s) => (
                <Fragment key={s.title}>
                  <tr className="invoice-group"><td colSpan={columns}><strong>{t(s.title)}</strong></td></tr>
                  {s.rows.map((r) => (
                    <tr key={r.key}>
                      <td><bdi>{r.account}</bdi></td>{doc.byDimension && <td><bdi>{r.dimension}</bdi></td>}
                      <td className="number">{r.budget}</td><td className="number">{r.toDate}</td>
                      <td className="number">{r.actual}</td><td className="number"><strong>{r.variance}</strong></td>
                      <td>{t(r.assessment)}</td><td className="review-cell" />
                    </tr>
                  ))}
                </Fragment>
              ))}
            </tbody>
            <tfoot>
              {doc.totals.map((x) => (
                <tr key={x.label} className={x.label === 'bud.result' ? 'statement-closing' : 'statement-carried'}>
                  <td colSpan={doc.byDimension ? 2 : 1}>{t(x.label)}</td>
                  <td className="number">{x.budget}</td><td className="number">{x.toDate}</td>
                  <td className="number">{x.actual}</td><td className="number">{x.variance}</td><td colSpan={2} />
                </tr>
              ))}
            </tfoot>
          </table>
          <div className="receipt-signatures">
            {doc.signatures.map((key) => <div key={key}><span>{t(key)}</span></div>)}
          </div>
        </article>
      )}
    </main>
  );
}
