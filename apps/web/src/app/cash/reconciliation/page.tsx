'use client';

import { ArrowLeft, Printer } from 'lucide-react';
import Link from 'next/link';
import { Fragment, useEffect, useState } from 'react';
import { useLocale } from '../../../components/LocaleProvider';
import { useSession } from '../../../components/SessionProvider';
import { loadSeller, type PrintSeller } from '../../../lib/invoice-print';
import { loadReconciliation, type Reconciliation } from '../../../lib/reconciliation';
import { subledgerReconciliationDocument } from '../../../lib/subledger-reconciliation-print';

const DAY = /^\d{4}-\d{2}-\d{2}$/;

/** Receivables and payables reconciled to their control accounts as of a date, as a working paper to file. */
export default function PrintSubledgerReconciliationPage() {
  const { token, entityId } = useSession();
  const { locale, t } = useLocale();
  const [asOf, setAsOf] = useState<string | null | undefined>(undefined);
  const [loaded, setLoaded] = useState<{ reconciliation: Reconciliation; company: PrintSeller } | null>(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    const value = new globalThis.URLSearchParams(globalThis.location.search).get('asOf');
    setAsOf(value && DAY.test(value) ? value : null);
  }, []);

  useEffect(() => {
    if (!token || !entityId || !asOf) return;
    let current = true;
    Promise.all([loadReconciliation(token, entityId, asOf), loadSeller(token, entityId)])
      .then(([reconciliation, { seller }]) => {
        if (!current) return;
        if (reconciliation) setLoaded({ reconciliation, company: seller }); else setFailed(true);
      })
      .catch(() => { if (current) setFailed(true); });
    return () => { current = false; };
  }, [token, entityId, asOf]);

  const doc = loaded ? subledgerReconciliationDocument(loaded.reconciliation, loaded.company, locale) : null;
  const heading = doc ? `${t('cash.title')} ${doc.asOf}` : null;
  // The title names the file the print dialog saves.
  useEffect(() => { if (heading) globalThis.document.title = heading; }, [heading]);

  return (
    <main className="print-page">
      <div className="print-toolbar no-print">
        <Link className="button secondary" href="/cash"><ArrowLeft size={16} aria-hidden="true" className="flip-rtl" /> {t('srprint.back')}</Link>
        <button className="button" type="button" disabled={!doc} onClick={() => globalThis.print()}>
          <Printer size={16} aria-hidden="true" /> {t('valprint.print')}
        </button>
      </div>

      {failed && <p className="error" role="alert">{t('cash.failed')}</p>}
      {asOf === null && <p className="muted">{t('srprint.noDate')}</p>}
      {asOf && !doc && !failed && <p className="muted" role="status">{t('srprint.loading')}</p>}

      {doc && (
        <article className="invoice-sheet" aria-label={heading ?? undefined}>
          <header className="invoice-head">
            <div>
              <div className="invoice-seller">{doc.company.name}</div>
              {doc.company.details.map((line) => <div key={line} className="invoice-muted">{line}</div>)}
            </div>
            <div className="receipt-title">
              <h1 className="invoice-title">{t('cash.title')}</h1>
              <div className="invoice-muted">{t('cash.asOf')} <bdi dir="ltr">{doc.asOf}</bdi> · {t('srprint.currency', { currency: doc.currency })}</div>
            </div>
          </header>

          {doc.sides.map((s) => (
            <section key={s.title} className="invoice-group" style={{ marginTop: 20 }}>
              <div className="invoice-label">{t(s.title)} · {s.attention ? <strong>{t(s.state)}</strong> : t(s.state)}</div>
              <dl className="receipt-facts">
                <dt>{t('srprint.documents')}</dt><dd>{s.invoices}</dd>
                {s.totals.map((x) => (
                  <Fragment key={x.label}>
                    <dt>{t(x.label)}</dt><dd><bdi dir="ltr">{x.strong ? <strong>{x.amount}</strong> : x.amount}</bdi></dd>
                  </Fragment>
                ))}
              </dl>
              {s.accounts.length > 0 && (
                <table className="invoice-lines">
                  <thead>
                    <tr>
                      <th>{t('cash.col.account')}</th><th className="number">{t('cash.subledger')}</th>
                      <th className="number">{t('cash.ledger')}</th><th className="number">{t('cash.difference')}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {s.accounts.map((a) => (
                      <tr key={a.key}>
                        <td><bdi>{a.account}</bdi></td><td className="number"><bdi dir="ltr">{a.subledger}</bdi></td>
                        <td className="number"><bdi dir="ltr">{a.ledger}</bdi></td><td className="number"><bdi dir="ltr">{a.difference}</bdi></td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}
              <div className="invoice-label" style={{ marginTop: 12 }}>{t('cash.otherEntries')}</div>
              {s.entries.length === 0 ? <p className="invoice-muted">{t('cash.noOther')}</p> : (
                <table className="invoice-lines">
                  <thead>
                    <tr>
                      <th>{t('cash.col.date')}</th><th>{t('cash.col.journal')}</th><th>{t('cash.col.source')}</th>
                      <th>{t('cash.col.description')}</th><th>{t('cash.col.account')}</th><th className="number">{t('cash.col.amount')}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {s.entries.map((e) => (
                      <tr key={e.key}>
                        <td className="nowrap"><bdi dir="ltr">{e.date}</bdi></td><td><bdi>{e.journal}</bdi></td><td>{e.source}</td>
                        <td><bdi>{e.description}</bdi></td><td><bdi>{e.account}</bdi></td><td className="number"><bdi dir="ltr">{e.amount}</bdi></td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}
            </section>
          ))}

          <div className="receipt-signatures">
            {doc.signatures.map((key) => <div key={key}><span>{t(key)}</span></div>)}
          </div>
        </article>
      )}
    </main>
  );
}
