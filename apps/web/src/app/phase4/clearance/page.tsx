'use client';

import { ArrowLeft, Printer } from 'lucide-react';
import Link from 'next/link';
import { useEffect, useState } from 'react';
import { useLocale } from '../../../components/LocaleProvider';
import { useSession } from '../../../components/SessionProvider';
import { errorText } from '../../../lib/api-error';
import { clearanceDocument } from '../../../lib/clearance-print';
import { loadSeller, type PrintSeller } from '../../../lib/invoice-print';
import { getEmployee, loadClearance, type Employee, type EmployeeClearance } from '../../../lib/payroll';
import { localToday } from '../../../lib/periods';

/** What is outstanding with a leaving employee, as a form each department ticks and signs: print it or save it as a PDF. */
export default function PrintClearancePage() {
  const { token, entityId } = useSession();
  const { locale, t } = useLocale();
  const [employeeId, setEmployeeId] = useState<string | null | undefined>(undefined);
  const [data, setData] = useState<{ employee: Employee; clearance: EmployeeClearance; seller: PrintSeller; currency: string; printedOn: string } | null>(null);
  const [error, setError] = useState('');

  useEffect(() => { setEmployeeId(new globalThis.URLSearchParams(globalThis.location.search).get('employee')); }, []);

  useEffect(() => {
    if (!token || !entityId || !employeeId) return;
    let current = true;
    Promise.all([getEmployee(token, entityId, employeeId), loadClearance(token, entityId, employeeId), loadSeller(token, entityId)])
      .then(([employee, clearance, company]) => {
        if (current) setData({ employee, clearance, seller: company.seller, currency: company.baseCurrency ?? '', printedOn: localToday(new Date()) });
      })
      .catch((e: unknown) => { if (current) setError(errorText(e, t, t('clrprint.loadFailed'))); });
    return () => { current = false; };
  }, [token, entityId, employeeId, t]);

  const doc = data ? clearanceDocument(data.employee, data.clearance, data.seller, data.currency, locale) : null;
  const heading = doc ? `${t('clrprint.title')} ${doc.employee.number}` : null;
  // The title names the file the print dialog saves.
  useEffect(() => { if (heading) globalThis.document.title = heading; }, [heading]);

  return (
    <main className="print-page">
      <div className="print-toolbar no-print">
        <Link className="button secondary" href="/phase4?section=payroll">
          <ArrowLeft size={16} aria-hidden="true" className="flip-rtl" /> {t('clrprint.back')}
        </Link>
        <button className="button" type="button" disabled={!doc} onClick={() => globalThis.print()}>
          <Printer size={16} aria-hidden="true" /> {t('print.print')}
        </button>
      </div>

      {error && <p className="error" role="alert">{error}</p>}
      {employeeId === null && <p className="muted">{t('clrprint.notFound')}</p>}
      {employeeId && !doc && !error && <p className="muted" role="status">{t('clrprint.loading')}</p>}

      {doc && (
        <article className={`invoice-sheet${doc.stamp ? ' is-draft' : ''}`} aria-label={heading ?? undefined}>
          {doc.stamp && <div className="invoice-watermark" aria-hidden="true">{t(doc.stamp)}</div>}
          <header className="invoice-head">
            <div>
              <div className="invoice-seller">{doc.company.name}</div>
              {doc.company.details.map((line) => <div key={line} className="invoice-muted">{line}</div>)}
            </div>
            <h1 className="invoice-title">{t('clrprint.title')}</h1>
          </header>

          <section className="invoice-parties">
            <div>
              <div className="invoice-label">{t('pay.emp.name')}</div>
              <div className="invoice-buyer"><bdi>{doc.employee.name}</bdi></div>
              {doc.employee.jobTitle && <div className="invoice-muted">{doc.employee.jobTitle}</div>}
            </div>
            <dl className="invoice-facts">
              <dt>{t('pay.emp.number')}</dt><dd><bdi>{doc.employee.number}</bdi></dd>
              <dt>{t('pay.emp.start')}</dt><dd><bdi>{doc.employee.start}</bdi></dd>
              {doc.employee.end && <><dt>{t('pe.end')}</dt><dd><bdi>{doc.employee.end}</bdi></dd></>}
              {doc.employee.reason && <><dt>{t('pe.reason')}</dt><dd>{doc.employee.reason}</dd></>}
              <dt>{t('clrprint.date')}</dt><dd><bdi>{data?.printedOn}</bdi></dd>
            </dl>
          </section>

          {doc.clear ? <p className="invoice-buyer">{t('clrprint.clear')}</p> : <>
            <h2 className="invoice-label">{t('clrprint.outstanding')}</h2>
            <table className="invoice-lines">
              <thead>
                <tr><th>#</th><th>{t('clrprint.area')}</th><th>{t('clrprint.item')}</th><th className="clearance-tick">{t('clrprint.settled')}</th></tr>
              </thead>
              <tbody>
                {doc.items.map((item, i) => (
                  <tr key={`${item.area}-${item.text}`}>
                    <td>{i + 1}</td><td>{t(item.area)}</td><td>{item.text}</td><td className="clearance-tick" />
                  </tr>
                ))}
              </tbody>
            </table>
          </>}
          <p className="invoice-muted">{t('clrprint.note')}</p>

          <div className="receipt-signatures clearance-signatures">
            <div><span>{t('clrprint.signEmployee')}</span></div>
            <div><span>{t('clrprint.signFinance')}</span></div>
            <div><span>{t('clrprint.signPeople')}</span></div>
          </div>
        </article>
      )}
    </main>
  );
}
