'use client';

import { ArrowLeft, Printer } from 'lucide-react';
import Link from 'next/link';
import { useEffect, useState } from 'react';
import { useLocale } from '../../../components/LocaleProvider';
import { useSession } from '../../../components/SessionProvider';
import { errorText } from '../../../lib/api-error';
import { loadSeller, type PrintSeller } from '../../../lib/invoice-print';
import { listTime, type TimeEntry } from '../../../lib/project-time';
import { timesheetDocument } from '../../../lib/timesheet-print';

type Query = { from: string; to: string; project: string | null; employee: string | null };

/** Timesheets to sign: one page per employee with the project hours between two days. Print them or save them as a PDF. */
export default function PrintTimesheetsPage() {
  const { token, entityId } = useSession();
  const { locale, t } = useLocale();
  const [query, setQuery] = useState<Query | null | undefined>(undefined);
  const [entries, setEntries] = useState<{ entries: TimeEntry[]; more: boolean } | null>(null);
  const [company, setCompany] = useState<PrintSeller | null>(null);
  const [error, setError] = useState('');

  useEffect(() => {
    const p = new globalThis.URLSearchParams(globalThis.location.search);
    const from = p.get('from'); const to = p.get('to');
    setQuery(from && to ? { from, to, project: p.get('project'), employee: p.get('employee') } : null);
  }, []);

  useEffect(() => {
    if (!token || !entityId || !query) return;
    let current = true;
    Promise.all([listTime(token, entityId, query.from, query.to, query.project ?? ''), loadSeller(token, entityId)])
      .then(([rows, { seller }]) => { if (current) { setEntries(rows); setCompany(seller); } })
      .catch((e: unknown) => { if (current) setError(errorText(e, t, t('tsprint.loadFailed'))); });
    return () => { current = false; };
  }, [token, entityId, query, t]);

  // Hours cut short would print timesheets that look complete but are not: none are printed then.
  const doc = entries && !entries.more && company && query
    ? timesheetDocument(entries.entries, query, company, { projectId: query.project, employeeId: query.employee }, locale) : null;
  const tooMany = entries?.more === true;
  const heading = doc ? `${t('tsprint.title')} ${doc.from} – ${doc.to}` : null;
  // The title names the file the print dialog saves.
  useEffect(() => { if (heading) globalThis.document.title = heading; }, [heading]);

  return (
    <main className="print-page">
      <div className="print-toolbar no-print">
        <Link className="button secondary" href="/projects"><ArrowLeft size={16} aria-hidden="true" className="flip-rtl" /> {t('tsprint.back')}</Link>
        <button className="button" type="button" disabled={!doc || doc.sheets.length === 0} onClick={() => globalThis.print()}>
          <Printer size={16} aria-hidden="true" /> {t('tsprint.print')}
        </button>
      </div>

      {error && <p className="error" role="alert">{error}</p>}
      {query === null && <p className="muted">{t('tsprint.notFound')}</p>}
      {tooMany && <p className="warning-text" role="alert">{t('tsprint.tooMany')}</p>}
      {query && !doc && !error && !tooMany && <p className="muted" role="status">{t('tsprint.loading')}</p>}
      {doc && doc.sheets.length === 0 && <p className="muted">{t('tsprint.none')}</p>}

      {doc?.sheets.map((sheet) => (
        <article key={sheet.employeeId} className="invoice-sheet timesheet-sheet" aria-label={`${t('tsprint.title')} ${sheet.employee}`}>
          <header className="invoice-head">
            <div>
              <div className="invoice-seller">{doc.company.name}</div>
              {doc.company.details.map((line) => <div key={line} className="invoice-muted">{line}</div>)}
            </div>
            <div className="receipt-title">
              <h1 className="invoice-title">{t('tsprint.title')}</h1>
              <div className="invoice-muted"><bdi dir="ltr">{doc.from}</bdi> – <bdi dir="ltr">{doc.to}</bdi></div>
            </div>
          </header>
          <dl className="receipt-facts">
            <dt>{t('leave.employee')}</dt><dd><strong><bdi>{sheet.employee}</bdi></strong></dd>
            {doc.project && <><dt>{t('p4.project')}</dt><dd><bdi>{doc.project}</bdi></dd></>}
          </dl>
          <table className="invoice-lines">
            <thead>
              <tr>
                <th>{t('ptime.date')}</th><th>{t('p4.project')}</th><th>{t('ptime.task')}</th><th>{t('leave.note')}</th>
                <th className="number">{t('ptime.hours')}</th>
              </tr>
            </thead>
            <tbody>
              {sheet.lines.map((l, i) => (
                <tr key={i}>
                  <td className="nowrap"><bdi dir="ltr">{l.date}</bdi></td><td><bdi>{l.project}</bdi></td><td>{l.task && <bdi>{l.task}</bdi>}</td>
                  <td>{l.note}</td>
                  <td className="number nowrap"><bdi dir="ltr">{l.hours}</bdi>{l.waiting && <span className="invoice-muted"> *</span>}</td>
                </tr>
              ))}
            </tbody>
          </table>
          <dl className="invoice-totals">
            <dt>{t('ptime.approved')}</dt><dd><bdi dir="ltr">{sheet.approved}</bdi></dd>
            {sheet.waiting !== '0' && <><dt>{t('tsprint.waiting')}</dt><dd><bdi dir="ltr">{sheet.waiting}</bdi></dd></>}
            <dt className="invoice-grand">{t('tsprint.total')}</dt><dd className="invoice-grand"><bdi dir="ltr">{sheet.total}</bdi></dd>
          </dl>
          {sheet.approvedBy.length > 0 && <p className="invoice-muted">{t('tsprint.approvedBy', { names: sheet.approvedBy.join(', ') })}</p>}
          <div className="receipt-signatures">
            {doc.signatures.map((key) => <div key={key}><span>{t(key)}</span></div>)}
          </div>
        </article>
      ))}
    </main>
  );
}
