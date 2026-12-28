'use client';

import { ArrowLeft, Printer } from 'lucide-react';
import Link from 'next/link';
import { Fragment, useEffect, useState } from 'react';
import { useLocale } from '../../../components/LocaleProvider';
import { useSession } from '../../../components/SessionProvider';
import { errorText } from '../../../lib/api-error';
import { getRun, listAccounts, type Account, type Run } from '../../../lib/fx-revaluation';
import { fxRunDocument } from '../../../lib/fx-run-print';
import { loadSeller, type PrintSeller } from '../../../lib/invoice-print';
import { listPeriods, type Period } from '../../../lib/periods';

/** One FX revaluation run as a working paper for the file and the auditor. Print it or save it as a PDF. */
export default function PrintFxRunPage() {
  const { token, entityId } = useSession();
  const { locale, t } = useLocale();
  const [id, setId] = useState<string | null | undefined>(undefined);
  const [loaded, setLoaded] = useState<{ run: Run; accounts: Account[]; period: Period | null; company: PrintSeller; baseCurrency: string } | null>(null);
  const [error, setError] = useState('');

  useEffect(() => { setId(new globalThis.URLSearchParams(globalThis.location.search).get('id') || null); }, []);

  useEffect(() => {
    if (!token || !entityId || !id) return;
    let current = true;
    // Accounts and periods only label the paper: without access to them it still prints, with ids.
    Promise.all([getRun(token, entityId, id), listAccounts(token, entityId).catch(() => []), listPeriods(token, entityId).catch(() => []), loadSeller(token, entityId)])
      .then(([run, accounts, periods, { seller, baseCurrency }]) => {
        if (current) setLoaded({ run, accounts, period: periods.find((p) => p.id === run.periodId) ?? null, company: seller, baseCurrency: baseCurrency ?? '' });
      })
      .catch((e: unknown) => { if (current) setError(errorText(e, t, t('fxprint.loading'))); });
    return () => { current = false; };
  }, [token, entityId, id, t]);

  const doc = loaded ? fxRunDocument(loaded.run, loaded.accounts, loaded.period, loaded.company, loaded.baseCurrency, locale) : null;
  const heading = doc ? `${t('fxprint.title')} ${doc.date}` : null;
  // The title names the file the print dialog saves.
  useEffect(() => { if (heading) globalThis.document.title = heading; }, [heading]);

  return (
    <main className="print-page">
      <div className="print-toolbar no-print">
        <Link className="button secondary" href="/fx-revaluation"><ArrowLeft size={16} aria-hidden="true" className="flip-rtl" /> {t('fxprint.back')}</Link>
        <button className="button" type="button" disabled={!doc} onClick={() => globalThis.print()}>
          <Printer size={16} aria-hidden="true" /> {t('valprint.print')}
        </button>
      </div>

      {error && <p className="error" role="alert">{error}</p>}
      {id === null && <p className="muted">{t('fxprint.notFound')}</p>}
      {id && !doc && !error && <p className="muted" role="status">{t('fxprint.loading')}</p>}

      {doc && (
        <article className="invoice-sheet" aria-label={heading ?? undefined}>
          <header className="invoice-head">
            <div>
              <div className="invoice-seller">{doc.company.name}</div>
              {doc.company.details.map((line) => <div key={line} className="invoice-muted">{line}</div>)}
            </div>
            <div className="receipt-title">
              <h1 className="invoice-title">{t('fxprint.title')}</h1>
              <div className="invoice-muted"><bdi dir="ltr">{doc.date}</bdi>{doc.period && <> · <bdi>{doc.period}</bdi></>}</div>
            </div>
          </header>
          <dl className="invoice-facts">
            {doc.facts.map((f) => <div key={f.label}><dt>{t(f.label)}</dt><dd><bdi>{f.value}</bdi></dd></div>)}
          </dl>
          <p className="invoice-muted">{t('fxprint.intro', { currency: doc.baseCurrency })}</p>
          {doc.groups.length === 0 ? <p className="invoice-muted">{t('fx.noLines')}</p> : (
            <table className="invoice-lines">
              <thead>
                <tr>
                  <th>{t('fx.l.account')}</th><th className="number">{t('fx.l.balance')}</th><th className="number">{t('fx.l.carrying')}</th>
                  <th className="number">{t('fx.l.rate')}</th><th className="number">{t('fx.l.revalued')}</th><th className="number">{t('fx.l.difference')}</th>
                </tr>
              </thead>
              <tbody>
                {doc.groups.map((g) => (
                  <Fragment key={g.currency}>
                    <tr className="invoice-group"><td colSpan={6}><strong>{g.currency}</strong></td></tr>
                    {g.rows.map((r) => (
                      <tr key={r.key}>
                        <td><bdi>{r.account}</bdi></td><td className="number">{r.balance}</td><td className="number">{r.carrying}</td>
                        <td className="number">{r.rate}</td><td className="number">{r.revalued}</td><td className="number">{r.difference}</td>
                      </tr>
                    ))}
                    <tr className="statement-carried">
                      <td colSpan={2}>{t('fxprint.subtotal', { currency: g.currency })}</td>
                      <td className="number">{g.carrying}</td><td /><td className="number">{g.revalued}</td><td className="number">{g.difference}</td>
                    </tr>
                  </Fragment>
                ))}
              </tbody>
            </table>
          )}
          <dl className="invoice-totals">
            <dt>{t('fx.col.gain')}</dt><dd>{doc.totalGain}</dd>
            <dt>{t('fx.col.loss')}</dt><dd>{doc.totalLoss}</dd>
            <dt className="invoice-grand">{t('fxprint.net')}</dt><dd className="invoice-grand"><bdi>{doc.net} {doc.baseCurrency}</bdi></dd>
          </dl>
          <div className="receipt-signatures">
            {doc.signatures.map((key) => <div key={key}><span>{t(key)}</span></div>)}
          </div>
        </article>
      )}
    </main>
  );
}
