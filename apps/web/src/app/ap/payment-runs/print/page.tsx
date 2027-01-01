'use client';

import { ArrowLeft, Printer } from 'lucide-react';
import Link from 'next/link';
import { Fragment, useEffect, useState } from 'react';
import { useLocale } from '../../../../components/LocaleProvider';
import { useSession } from '../../../../components/SessionProvider';
import { errorText } from '../../../../lib/api-error';
import { loadSeller, type PrintSeller } from '../../../../lib/invoice-print';
import { getPaymentRun, type PaymentRunDetail } from '../../../../lib/payment-runs';
import { can } from '../../../../lib/access';
import { runDocument } from '../../../../lib/run-print';

/** One supplier payment run laid out for whoever approves it to check and sign: print it or save it as a PDF. */
export default function PrintPaymentRunPage() {
  const { token, entityId, access } = useSession();
  const { locale, t } = useLocale();
  const [runId, setRunId] = useState<string | null | undefined>(undefined);
  const [run, setRun] = useState<PaymentRunDetail | null>(null);
  const [company, setCompany] = useState<PrintSeller | null>(null);
  const [error, setError] = useState('');

  useEffect(() => { setRunId(new globalThis.URLSearchParams(globalThis.location.search).get('id')); }, []);

  useEffect(() => {
    if (!token || !entityId || !runId) return;
    let current = true;
    Promise.all([getPaymentRun(token, entityId, runId), loadSeller(token, entityId)])
      .then(([r, seller]) => { if (current) { setRun(r); setCompany(seller.seller); } })
      .catch((e: unknown) => { if (current) setError(errorText(e, t, t('runprint.loadFailed'))); });
    return () => { current = false; };
  }, [token, entityId, runId, t]);

  const doc = run && company ? runDocument(run, company, locale, can(access, 'seeBankDetails')) : null;
  const heading = doc ? `${t('runprint.title')} ${doc.number}` : null;
  // The title names the file the print dialog saves.
  useEffect(() => { if (heading) globalThis.document.title = heading; }, [heading]);

  return (
    <main className="print-page">
      <div className="print-toolbar no-print">
        <Link className="button secondary" href={run ? `/ap/payment-runs?id=${encodeURIComponent(run.id)}` : '/ap/payment-runs'}>
          <ArrowLeft size={16} aria-hidden="true" className="flip-rtl" /> {t('runprint.back')}
        </Link>
        <button className="button" type="button" disabled={!doc} onClick={() => globalThis.print()}>
          <Printer size={16} aria-hidden="true" /> {t('print.print')}
        </button>
      </div>

      {error && <p className="error" role="alert">{error}</p>}
      {runId === null && <p className="muted">{t('runprint.notFound')}</p>}
      {runId && !doc && !error && <p className="muted" role="status">{t('runprint.loading')}</p>}

      {doc && (
        <article className={`invoice-sheet${doc.stamp ? ' is-draft' : ''}`} aria-label={heading ?? undefined}>
          {doc.stamp && <div className="invoice-watermark" aria-hidden="true">{t(doc.stamp)}</div>}
          <header className="invoice-head">
            <div>
              <div className="invoice-seller">{doc.company.name}</div>
              {doc.company.details.map((line) => <div key={line} className="invoice-muted">{line}</div>)}
            </div>
            <h1 className="invoice-title">{t('runprint.title')}</h1>
          </header>

          <section className="invoice-parties">
            <div>
              <div className="invoice-label">{t('prun.account')}</div>
              <div className="invoice-buyer"><bdi>{doc.account}</bdi></div>
              <div className="invoice-muted">{t('runprint.count', { invoices: String(doc.invoices), suppliers: String(doc.suppliers.length) })}</div>
              {doc.note && <div className="invoice-muted">{t('prun.note')}: {doc.note}</div>}
            </div>
            <dl className="invoice-facts">
              <dt>{t('prun.col.number')}</dt><dd><bdi>{doc.number}</bdi></dd>
              <dt>{t('prun.col.date')}</dt><dd><bdi>{doc.date}</bdi></dd>
              {doc.dueBy && <><dt>{t('prun.dueBy')}</dt><dd><bdi>{doc.dueBy}</bdi></dd></>}
              <dt>{t('prun.method')}</dt><dd>{doc.method}</dd>
              <dt>{t('prun.col.status')}</dt><dd>{doc.status}</dd>
              <dt>{t('print.currency')}</dt><dd>{doc.currency}</dd>
              {doc.rate && <><dt>{t('prun.rate')}</dt><dd><bdi>{doc.rate}</bdi></dd></>}
            </dl>
          </section>

          <table className="invoice-lines">
            <thead>
              <tr>
                <th>{t('prun.col.invoice')}</th><th>{t('runprint.invoiceDate')}</th><th>{t('prun.col.due')}</th>
                <th className="number">{t('prun.col.pay')}</th>
              </tr>
            </thead>
            <tbody>
              {doc.suppliers.map((s) => (
                <Fragment key={s.name}>
                  <tr className="invoice-group">
                    <th colSpan={4} scope="colgroup"><bdi>{s.name}</bdi>{s.payment && <> · <bdi>{s.payment}</bdi></>}</th>
                  </tr>
                  {s.lines.map((l) => (
                    <tr key={l.invoice}>
                      <td><bdi>{l.invoice}</bdi></td><td><bdi>{l.invoiceDate}</bdi></td><td><bdi>{l.dueDate}</bdi></td>
                      <td className="number">{l.amount}</td>
                    </tr>
                  ))}
                  {s.lines.length > 1 && (
                    <tr>
                      <td colSpan={3} className="invoice-muted">{t('runprint.supplierTotal', { name: s.name })}</td>
                      <td className="number"><strong>{s.total}</strong></td>
                    </tr>
                  )}
                </Fragment>
              ))}
            </tbody>
            <tfoot>
              <tr>
                <th colSpan={3}>{t('prun.col.total')}</th>
                <th className="number"><bdi dir="ltr">{doc.total} {doc.currency}</bdi></th>
              </tr>
            </tfoot>
          </table>
          {doc.inWords && <p className="amount-words">{doc.inWords}</p>}
          <p className="invoice-muted">{t('runprint.amountsIn', { currency: doc.currency })}</p>

          {doc.payees.length > 0 && <>
            <h2 className="invoice-label">{t('prun.payees')}</h2>
            <table className="invoice-lines">
              <thead>
                <tr>
                  <th>{t('prun.col.supplier')}</th><th>{t('prun.col.bank')}</th><th>{t('prun.col.account')}</th>
                  <th className="number">{t('prun.col.pay')}</th>
                </tr>
              </thead>
              <tbody>
                {doc.payees.map((p) => (
                  <tr key={p.name}>
                    <td><bdi>{p.name}</bdi>{p.holder && <div className="invoice-muted">{t('runprint.holder')}: <bdi>{p.holder}</bdi></div>}</td>
                    <td><bdi dir="ltr">{p.bank || '—'}</bdi></td>
                    <td>{p.missing ? <strong>{t('runprint.noBank')}</strong> : <bdi dir="ltr">{p.account}</bdi>}</td>
                    <td className="number">{p.amount}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </>}

          <div className="voucher-steps">
            {doc.steps.map((s) => (
              <p key={s.label}>
                <span className="invoice-label">{t(s.label)}</span> <bdi>{s.name}</bdi>{s.on && <> · <bdi>{s.on}</bdi></>}
              </p>
            ))}
          </div>

          <div className="receipt-signatures">
            <div><span>{t('prun.preparedBy')}</span></div>
            <div><span>{t('runprint.approvedBy')}</span></div>
          </div>
        </article>
      )}
    </main>
  );
}
