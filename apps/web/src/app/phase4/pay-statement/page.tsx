'use client';

import { ArrowLeft, Printer } from 'lucide-react';
import Link from 'next/link';
import { useEffect, useState } from 'react';
import { useLocale } from '../../../components/LocaleProvider';
import { useSession } from '../../../components/SessionProvider';
import { errorText } from '../../../lib/api-error';
import { loadSeller, type PrintSeller } from '../../../lib/invoice-print';
import { statementDocument, type StatementLine } from '../../../lib/pay-statement';
import { loadPayrollSummary, type PayrollSummary } from '../../../lib/payroll';

const DATE = /^\d{4}-\d{2}-\d{2}$/;

/** What one employee was paid between two dates, item by item, to sign and stamp: print it or save it as a PDF. */
export default function PrintPayStatementPage() {
  const { token, entityId } = useSession();
  const { locale, t } = useLocale();
  const [query, setQuery] = useState<{ employee: string; from: string; to: string } | null | undefined>(undefined);
  const [data, setData] = useState<{ summary: PayrollSummary; seller: PrintSeller } | null>(null);
  const [error, setError] = useState('');

  useEffect(() => {
    const p = new globalThis.URLSearchParams(globalThis.location.search);
    const employee = p.get('employee'); const from = p.get('from') ?? ''; const to = p.get('to') ?? '';
    setQuery(employee && DATE.test(from) && DATE.test(to) ? { employee, from, to } : null);
  }, []);

  useEffect(() => {
    if (!token || !entityId || !query) return;
    let current = true;
    Promise.all([loadPayrollSummary(token, entityId, query.from, query.to), loadSeller(token, entityId)])
      .then(([summary, company]) => { if (current) setData({ summary, seller: company.seller }); })
      .catch((e: unknown) => { if (current) setError(errorText(e, t, t('ps.err.load'))); });
    return () => { current = false; };
  }, [token, entityId, query, t]);

  const doc = data && query ? statementDocument(data.summary, query.employee, data.seller, locale) : null;
  const heading = doc ? `${t('stprint.title')} ${doc.employee.number} ${doc.from} ${doc.to}` : null;
  // The title names the file the print dialog saves.
  useEffect(() => { if (heading) globalThis.document.title = heading; }, [heading]);

  const section = (title: string, lines: StatementLine[], total: string) => (
    <>
      <h2 className="statement-subhead">{title}</h2>
      <table className="invoice-lines" style={{ tableLayout: 'fixed' }}>
        {/* The same columns in every section, with or without items. */}
        <colgroup><col style={{ width: '40%' }} /><col style={{ width: '35%' }} /><col style={{ width: '25%' }} /></colgroup>
        <tbody>
          {lines.length === 0 && <tr><td className="invoice-muted">{t('slip.none')}</td><td /><td /></tr>}
          {lines.map((l) => <tr key={l.name}><td>{l.name}</td><td className="invoice-muted">{l.how}</td><td className="number">{l.amount}</td></tr>)}
        </tbody>
        <tfoot><tr><th colSpan={2} scope="row">{t('pay.run.total')}</th><td className="number">{total}</td></tr></tfoot>
      </table>
    </>
  );

  return (
    <main className="print-page">
      <div className="print-toolbar no-print">
        <Link className="button secondary" href="/phase4?section=payroll"><ArrowLeft size={16} aria-hidden="true" className="flip-rtl" /> {t('slip.back')}</Link>
        <button className="button" type="button" disabled={!doc} onClick={() => globalThis.print()}>
          <Printer size={16} aria-hidden="true" /> {t('print.print')}
        </button>
      </div>

      {error && <p className="error" role="alert">{error}</p>}
      {(query === null || (data && !doc)) && <p className="muted">{t('stprint.notFound')}</p>}
      {query && !data && !error && <p className="muted" role="status">{t('pr.loading')}</p>}

      {doc && (
        <article className="invoice-sheet payslip-sheet" aria-label={heading ?? undefined}>
          <header className="invoice-head">
            <div>
              <div className="invoice-seller">{doc.company.name}</div>
              {doc.company.details.map((line) => <div key={line} className="invoice-muted">{line}</div>)}
            </div>
            <h1 className="invoice-title">{t('stprint.title')}</h1>
          </header>
          <dl className="invoice-facts payslip-facts">
            <dt>{t('slip.employee')}</dt><dd><bdi>{doc.employee.name}</bdi></dd>
            <dt>{t('pay.emp.number')}</dt><dd><bdi>{doc.employee.number}</bdi></dd>
            {doc.employee.jobTitle && <><dt>{t('pe.jobTitle')}</dt><dd><bdi>{doc.employee.jobTitle}</bdi></dd></>}
            <dt>{t('stprint.period')}</dt><dd><bdi dir="ltr">{doc.from} – {doc.to}</bdi></dd>
            <dt>{t('stprint.runs')}</dt><dd><bdi>{doc.runs}</bdi></dd>
            <dt>{t('print.currency')}</dt><dd><bdi>{doc.currency}</bdi></dd>
          </dl>
          {doc.typed && <p className="invoice-muted">{t('ps.typedNote')}</p>}
          {section(t('slip.earnings'), doc.earnings, doc.gross)}
          {section(t('slip.deductions'), doc.deductions, doc.employeeDeductions)}
          <table className="invoice-lines payslip-net">
            <tbody>
              <tr><th scope="row">{t('pay.run.net')}</th><td className="number"><strong>{doc.net} {doc.currency}</strong></td></tr>
            </tbody>
          </table>
          {doc.netInWords && <p className="invoice-words">{doc.netInWords}</p>}
          {section(t('slip.employer'), doc.contributions, doc.employerContributions)}
          <p className="invoice-muted">{t('stprint.basis')}</p>
          <div className="receipt-signatures">
            <div><span>{t('stprint.signature')}</span></div>
            <div><span>{t('stprint.stamp')}</span></div>
          </div>
        </article>
      )}
    </main>
  );
}
