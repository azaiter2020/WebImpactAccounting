'use client';

import { ArrowLeft, Printer } from 'lucide-react';
import Link from 'next/link';
import { useEffect, useState } from 'react';
import { useLocale } from '../../../components/LocaleProvider';
import { useSession } from '../../../components/SessionProvider';
import { errorText } from '../../../lib/api-error';
import { loadSeller, type PrintSeller } from '../../../lib/invoice-print';
import { getRun, type RunDetail } from '../../../lib/payroll';
import { registerDocument } from '../../../lib/register-print';

/** Every employee on a payroll run, with the totals, for whoever approves and pays it to sign: print it or save it as a PDF. */
export default function PrintPayrollRegisterPage() {
  const { token, entityId } = useSession();
  const { locale, t } = useLocale();
  const [runId, setRunId] = useState<string | null | undefined>(undefined);
  const [data, setData] = useState<{ run: RunDetail; seller: PrintSeller; currency: string } | null>(null);
  const [error, setError] = useState('');

  useEffect(() => { setRunId(new globalThis.URLSearchParams(globalThis.location.search).get('run')); }, []);

  useEffect(() => {
    if (!token || !entityId || !runId) return;
    let current = true;
    Promise.all([getRun(token, entityId, runId), loadSeller(token, entityId)])
      .then(([run, company]) => { if (current) setData({ run, seller: company.seller, currency: company.baseCurrency ?? '' }); })
      .catch((e: unknown) => { if (current) setError(errorText(e, t, t('regprint.loadFailed'))); });
    return () => { current = false; };
  }, [token, entityId, runId, t]);

  const doc = data ? registerDocument(data.run, data.seller, data.currency, locale) : null;
  const heading = doc ? `${t('regprint.title')} ${doc.number}` : null;
  // The title names the file the print dialog saves.
  useEffect(() => { if (heading) globalThis.document.title = heading; }, [heading]);

  return (
    <main className="print-page">
      <div className="print-toolbar no-print">
        <Link className="button secondary" href={data ? `/phase4?section=payroll&run=${encodeURIComponent(data.run.id)}` : '/phase4?section=payroll'}>
          <ArrowLeft size={16} aria-hidden="true" className="flip-rtl" /> {t('regprint.back')}
        </Link>
        <button className="button" type="button" disabled={!doc} onClick={() => globalThis.print()}>
          <Printer size={16} aria-hidden="true" /> {t('print.print')}
        </button>
      </div>

      {error && <p className="error" role="alert">{error}</p>}
      {runId === null && <p className="muted">{t('regprint.notFound')}</p>}
      {runId && !doc && !error && <p className="muted" role="status">{t('regprint.loading')}</p>}

      {doc && (
        <article className={`invoice-sheet${doc.stamp ? ' is-draft' : ''}`} aria-label={heading ?? undefined}>
          {doc.stamp && <div className="invoice-watermark" aria-hidden="true">{t(doc.stamp)}</div>}
          <header className="invoice-head">
            <div>
              <div className="invoice-seller">{doc.company.name}</div>
              {doc.company.details.map((line) => <div key={line} className="invoice-muted">{line}</div>)}
            </div>
            <h1 className="invoice-title">{t('regprint.title')}</h1>
          </header>

          <section className="invoice-parties">
            <div>
              <div className="invoice-label">{t('pay.run.people')}</div>
              <div className="invoice-buyer">{doc.lines.length}</div>
            </div>
            <dl className="invoice-facts">
              <dt>{t('pay.run.number')}</dt><dd><bdi>{doc.number}</bdi></dd>
              <dt>{t('pay.run.date')}</dt><dd><bdi>{doc.date}</bdi></dd>
              <dt>{t('p4.col.status')}</dt><dd>{doc.status}</dd>
              {doc.journal && <><dt>{t('cash.col.journal')}</dt><dd><bdi>{doc.journal}</bdi></dd></>}
              {doc.paidOn && <><dt>{t('pay.run.payment')}</dt><dd>{t('pay.run.paidOn', { date: doc.paidOn })}</dd></>}
              <dt>{t('print.currency')}</dt><dd>{doc.currency}</dd>
            </dl>
          </section>

          <table className="invoice-lines register-lines">
            <thead>
              <tr>
                <th>{t('pay.emp.number')}</th><th>{t('pay.emp.name')}</th>
                <th className="number">{t('pay.run.gross')}</th><th className="number">{t('pay.run.deductions')}</th>
                <th className="number">{t('pay.run.contributions')}</th><th className="number">{t('pay.run.net')}</th>
                {doc.recovers && <><th className="number">{t('pr.rec.column')}</th><th className="number">{t('regprint.toPay')}</th></>}
              </tr>
            </thead>
            <tbody>
              {doc.lines.map((l) => (
                <tr key={l.number}>
                  <td><bdi>{l.number}</bdi></td>
                  <td><bdi>{l.name}</bdi>{l.jobTitle && <div className="invoice-muted">{l.jobTitle}</div>}</td>
                  <td className="number">{l.gross}</td><td className="number">{l.deductions}</td>
                  <td className="number">{l.contributions}</td><td className="number">{l.net}</td>
                  {doc.recovers && <><td className="number">{l.recovered}</td><td className="number">{l.toPay}</td></>}
                </tr>
              ))}
            </tbody>
            <tfoot>
              <tr>
                <th colSpan={2} scope="row">{t('pay.run.total')}</th>
                <th className="number">{doc.totals.gross}</th><th className="number">{doc.totals.deductions}</th>
                <th className="number">{doc.totals.contributions}</th><th className="number">{doc.totals.net}</th>
                {doc.recovers && <><th className="number">{doc.totals.recovered}</th><th className="number">{doc.totals.toPay}</th></>}
              </tr>
            </tfoot>
          </table>
          <p className="invoice-muted">{t('regprint.amountsIn', { currency: doc.currency })}</p>
          <p className="register-total">
            <span className="invoice-label">{t('regprint.totalToPay')}</span> <bdi dir="ltr">{doc.totals.toPay} {doc.currency}</bdi>
          </p>
          {doc.inWords && <p className="amount-words">{doc.inWords}</p>}

          {doc.steps.length > 0 && (
            <div className="voucher-steps">
              {doc.steps.map((s) => (
                <p key={s.label}>
                  <span className="invoice-label">{t(s.label)}</span> <bdi>{s.name}</bdi>{s.on && <> · <bdi dir="ltr">{s.on}</bdi></>}
                </p>
              ))}
            </div>
          )}

          <div className="receipt-signatures clearance-signatures">
            <div><span>{t('regprint.preparedBy')}</span></div>
            <div><span>{t('regprint.approvedBy')}</span></div>
            <div><span>{t('regprint.paidBy')}</span></div>
          </div>
        </article>
      )}
    </main>
  );
}
