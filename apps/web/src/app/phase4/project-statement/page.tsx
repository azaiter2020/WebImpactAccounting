'use client';

import { ArrowLeft, Printer } from 'lucide-react';
import Link from 'next/link';
import { Fragment, useEffect, useState } from 'react';
import { useLocale } from '../../../components/LocaleProvider';
import { useSession } from '../../../components/SessionProvider';
import { errorText } from '../../../lib/api-error';
import { loadSeller, type PrintSeller } from '../../../lib/invoice-print';
import { projectStatementDocument, statementComplete } from '../../../lib/project-statement-print';
import { loadProjectLines, loadProjectProfit, type ProjectLines, type ProjectProfitRow } from '../../../lib/projects';

const DAY = /^\d{4}-\d{2}-\d{2}$/;

/** One project's posted income and costs over a period, beside its budget. Print it or save it as a PDF. */
export default function PrintProjectStatementPage() {
  const { token, entityId } = useSession();
  const { locale, t } = useLocale();
  const [query, setQuery] = useState<{ id: string; from: string; to: string } | null | undefined>(undefined);
  const [loaded, setLoaded] = useState<{ data: ProjectLines; row: ProjectProfitRow | null; company: PrintSeller } | null>(null);
  const [error, setError] = useState('');

  useEffect(() => {
    const p = new globalThis.URLSearchParams(globalThis.location.search);
    const id = p.get('id'); const from = p.get('from'); const to = p.get('to');
    setQuery(id && from && to && DAY.test(from) && DAY.test(to) ? { id, from, to } : null);
  }, []);

  useEffect(() => {
    if (!token || !entityId || !query) return;
    let current = true;
    Promise.all([loadProjectLines(token, entityId, query.id, query.from, query.to), loadProjectProfit(token, entityId, query.from, query.to), loadSeller(token, entityId)])
      .then(([data, profit, { seller }]) => {
        if (current) setLoaded({ data, row: profit.projects.find((p) => p.projectId === query.id) ?? null, company: seller });
      })
      .catch((e: unknown) => { if (current) setError(errorText(e, t, t('fail.loadTheProjectLines'))); });
    return () => { current = false; };
  }, [token, entityId, query, t]);

  const complete = loaded ? statementComplete(loaded.data) : false;
  const doc = loaded && complete ? projectStatementDocument(loaded.data, loaded.row, loaded.company, locale) : null;
  const heading = doc ? `${t('pstmt.title')} ${loaded!.data.project.code} ${doc.fromDate} ${doc.toDate}` : null;
  // The title names the file the print dialog saves.
  useEffect(() => { if (heading) globalThis.document.title = heading; }, [heading]);

  return (
    <main className="print-page">
      <div className="print-toolbar no-print">
        <Link className="button secondary" href="/projects"><ArrowLeft size={16} aria-hidden="true" className="flip-rtl" /> {t('pstmt.back')}</Link>
        <button className="button" type="button" disabled={!doc} onClick={() => globalThis.print()}>
          <Printer size={16} aria-hidden="true" /> {t('valprint.print')}
        </button>
      </div>

      {error && <p className="error" role="alert">{error}</p>}
      {query === null && <p className="muted">{t('pstmt.notFound')}</p>}
      {query && !loaded && !error && <p className="muted" role="status">{t('pstmt.loading')}</p>}
      {loaded && !complete && (
        <p className="error" role="alert">{t('pstmt.tooMany', { count: String(loaded.data.count), shown: String(loaded.data.lines.length) })}</p>
      )}

      {doc && (
        <article className="invoice-sheet" aria-label={heading ?? undefined}>
          <header className="invoice-head">
            <div>
              <div className="invoice-seller">{doc.company.name}</div>
              {doc.company.details.map((line) => <div key={line} className="invoice-muted">{line}</div>)}
            </div>
            <div className="receipt-title">
              <h1 className="invoice-title">{t('pstmt.title')}</h1>
              <div className="invoice-muted">
                {t('rep.from')} <bdi dir="ltr">{doc.fromDate}</bdi> {t('rep.to')} <bdi dir="ltr">{doc.toDate}</bdi> · {doc.currency}
              </div>
            </div>
          </header>
          <dl className="invoice-facts">
            <div><dt>{t('p4.pp.project')}</dt><dd><bdi>{doc.project}</bdi>{doc.closed && <> · {t('p4.pp.closed')}</>}</dd></div>
            {doc.summary?.map((s) => <div key={s.label}><dt>{t(s.label)}</dt><dd>{s.value}</dd></div>)}
          </dl>
          <p className="invoice-muted">{t('pstmt.intro')}</p>
          <table className="invoice-lines">
            <thead>
              <tr><th>{t('rep.date')}</th><th>{t('rep.journal')}</th><th>{t('rep.account')}</th><th>{t('rep.description')}</th><th className="number">{t('pstmt.amount')}</th></tr>
            </thead>
            <tbody>
              {doc.sections.map((s) => (
                <Fragment key={s.title}>
                  <tr className="invoice-group"><td colSpan={5}><strong>{t(s.title)}</strong></td></tr>
                  {s.lines.length === 0 && <tr><td colSpan={5} className="invoice-muted">{t('rep.noLines')}</td></tr>}
                  {s.lines.map((l) => (
                    <tr key={l.key}>
                      <td className="nowrap"><bdi dir="ltr">{l.date}</bdi></td>
                      <td className="nowrap"><bdi dir="ltr">{l.journal}</bdi>{l.source && <div className="invoice-muted">{l.source}</div>}</td>
                      <td><bdi>{l.account}</bdi></td><td>{l.description}</td>
                      <td className="number">{l.amount}</td>
                    </tr>
                  ))}
                  <tr className="statement-carried">
                    <td colSpan={4}>{t('pstmt.sectionTotal', { section: t(s.title) })}</td><td className="number">{s.total}</td>
                  </tr>
                </Fragment>
              ))}
            </tbody>
            <tfoot>
              <tr className="statement-closing"><td colSpan={4}>{t('p4.pp.profit')}</td><td className="number">{doc.profit}</td></tr>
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
