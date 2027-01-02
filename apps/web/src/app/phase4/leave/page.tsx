'use client';

import { ArrowLeft, Printer } from 'lucide-react';
import Link from 'next/link';
import { useEffect, useState } from 'react';
import { useLocale } from '../../../components/LocaleProvider';
import { useSession } from '../../../components/SessionProvider';
import { errorText } from '../../../lib/api-error';
import { leaveBalances, listLeave, type Leave, type LeaveBalance } from '../../../lib/employee-leave';
import { loadSeller, type PrintSeller } from '../../../lib/invoice-print';
import { leaveDocument } from '../../../lib/leave-print';

/** An employee's leave as a form for the employee and the approver to sign. Print it or save it as a PDF. */
export default function PrintLeavePage() {
  const { token, entityId } = useSession();
  const { locale, t } = useLocale();
  const [query, setQuery] = useState<{ id: string; year: number } | null | undefined>(undefined);
  const [loaded, setLoaded] = useState<{ leave: Leave | null; balance: LeaveBalance | null; company: PrintSeller } | null>(null);
  const [error, setError] = useState('');

  useEffect(() => {
    const p = new globalThis.URLSearchParams(globalThis.location.search);
    const id = p.get('id'); const year = Number(p.get('year'));
    setQuery(id && Number.isInteger(year) && year >= 2000 && year <= 2100 ? { id, year } : null);
  }, []);

  useEffect(() => {
    if (!token || !entityId || !query) return;
    let current = true;
    // The balance only informs the approver: the form still prints without it.
    Promise.all([listLeave(token, entityId, query.year), leaveBalances(token, entityId, query.year).catch(() => [] as LeaveBalance[]), loadSeller(token, entityId)])
      .then(([list, balances, { seller }]) => {
        const leave = list.find((l) => l.id === query.id) ?? null;
        if (current) setLoaded({ leave, balance: leave ? balances.find((b) => b.employee.id === leave.employee.id) ?? null : null, company: seller });
      })
      .catch((e: unknown) => { if (current) setError(errorText(e, t, t('lvprint.notFound'))); });
    return () => { current = false; };
  }, [token, entityId, query, t]);

  const doc = loaded?.leave ? leaveDocument(loaded.leave, loaded.balance, loaded.company, locale) : null;
  const heading = doc ? `${t('lvprint.title')} ${doc.employee} ${doc.from}` : null;
  // The title names the file the print dialog saves.
  useEffect(() => { if (heading) globalThis.document.title = heading; }, [heading]);

  return (
    <main className="print-page">
      <div className="print-toolbar no-print">
        <Link className="button secondary" href="/payroll"><ArrowLeft size={16} aria-hidden="true" className="flip-rtl" /> {t('lvprint.back')}</Link>
        <button className="button" type="button" disabled={!doc} onClick={() => globalThis.print()}>
          <Printer size={16} aria-hidden="true" /> {t('valprint.print')}
        </button>
      </div>

      {error && <p className="error" role="alert">{error}</p>}
      {(query === null || (loaded && !loaded.leave)) && <p className="muted">{t('lvprint.notFound')}</p>}
      {query && !loaded && !error && <p className="muted" role="status">{t('lvprint.loading')}</p>}

      {doc && (
        <article className={`invoice-sheet receipt-sheet${doc.stamp ? ' is-draft' : ''}`} aria-label={heading ?? undefined}>
          {doc.stamp && <div className="invoice-watermark" aria-hidden="true">{t(doc.stamp)}</div>}
          <header className="invoice-head">
            <div>
              <div className="invoice-seller">{doc.company.name}</div>
              {doc.company.details.map((line) => <div key={line} className="invoice-muted">{line}</div>)}
            </div>
            <div className="receipt-title">
              <h1 className="invoice-title">{t('lvprint.title')}</h1>
              <div className="invoice-muted">{t(doc.status)}</div>
            </div>
          </header>

          <dl className="receipt-facts">
            <dt>{t('leave.employee')}</dt><dd><strong><bdi>{doc.employee}</bdi></strong></dd>
            <dt>{t('leave.type')}</dt><dd>{t(doc.kind)}</dd>
            <dt>{t('leave.from')}</dt><dd><bdi dir="ltr">{doc.from}</bdi></dd>
            <dt>{t('leave.to')}</dt><dd><bdi dir="ltr">{doc.to}</bdi></dd>
            <dt>{t('leave.days')}</dt><dd><strong>{doc.days}</strong></dd>
            {doc.note && <><dt>{t('leave.note')}</dt><dd>{doc.note}</dd></>}
            <dt>{t('leave.by')}</dt><dd><bdi>{doc.recorded}</bdi></dd>
            {doc.decided && <><dt>{t('lvprint.decided')}</dt><dd><bdi>{doc.decided}</bdi></dd></>}
            {doc.decisionNote && <><dt>{t('lvprint.reason')}</dt><dd>{doc.decisionNote}</dd></>}
          </dl>

          {doc.balance && (
            <>
              <div className="invoice-label" style={{ marginTop: 20 }}>{t('lvprint.balance', { year: doc.year })}</div>
              <table className="invoice-lines">
                <thead>
                  <tr>
                    <th className="number">{t('leave.entitlement')}</th><th className="number">{t('leave.taken')}</th>
                    <th className="number">{t('leave.waiting')}</th><th className="number">{t('leave.left')}</th>
                  </tr>
                </thead>
                <tbody>
                  <tr>
                    <td className="number">{doc.balance.entitlement}</td><td className="number">{doc.balance.taken}</td>
                    <td className="number">{doc.balance.waiting}</td><td className="number"><strong>{doc.balance.left}</strong></td>
                  </tr>
                </tbody>
              </table>
              <p className="invoice-muted">{t('lvprint.balanceNote')}</p>
            </>
          )}

          <div className="receipt-signatures">
            {doc.signatures.map((key) => <div key={key}><span>{t(key)}</span></div>)}
          </div>
        </article>
      )}
    </main>
  );
}
