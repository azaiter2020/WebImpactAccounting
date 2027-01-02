'use client';

import { ArrowLeft, Printer } from 'lucide-react';
import Link from 'next/link';
import { Fragment, useEffect, useState } from 'react';
import { useLocale } from '../../../components/LocaleProvider';
import { useSession } from '../../../components/SessionProvider';
import { errorText } from '../../../lib/api-error';
import { assetRegisterDocument, type RegisterFigures } from '../../../lib/asset-register-print';
import { loadAssetSchedule, type AssetSchedule } from '../../../lib/assets';
import { loadSeller, type PrintSeller } from '../../../lib/invoice-print';

const DAY = /^\d{4}-\d{2}-\d{2}$/;

/** The movement schedule and each asset over a window, as the fixed asset register for the file, on a landscape page. */
export default function PrintAssetRegisterPage() {
  const { token, entityId } = useSession();
  const { locale, t } = useLocale();
  const [query, setQuery] = useState<{ from: string; to: string } | null | undefined>(undefined);
  const [loaded, setLoaded] = useState<{ s: AssetSchedule; company: PrintSeller } | null>(null);
  const [error, setError] = useState('');

  useEffect(() => {
    const p = new globalThis.URLSearchParams(globalThis.location.search);
    const from = p.get('from'); const to = p.get('to');
    setQuery(from && to && DAY.test(from) && DAY.test(to) ? { from, to } : null);
  }, []);

  useEffect(() => {
    if (!token || !entityId || !query) return;
    let current = true;
    Promise.all([loadAssetSchedule(token, entityId, query.from, query.to), loadSeller(token, entityId)])
      .then(([s, { seller }]) => { if (current) setLoaded({ s, company: seller }); })
      .catch((e: unknown) => { if (current) setError(errorText(e, t, t('fail.loadTheAssetSchedule'))); });
    return () => { current = false; };
  }, [token, entityId, query, t]);

  const doc = loaded ? assetRegisterDocument(loaded.s, loaded.company, locale) : null;
  const heading = doc ? `${t('farprint.title')} ${doc.fromDate} ${doc.toDate}` : null;
  // The title names the file the print dialog saves.
  useEffect(() => { if (heading) globalThis.document.title = heading; }, [heading]);
  const figures = (f: RegisterFigures) => (
    <>
      <td className="number">{f.opening}</td><td className="number">{f.additions}</td><td className="number">{f.charge}</td>
      <td className="number">{f.disposed}</td><td className="number"><strong>{f.closing}</strong></td>
    </>
  );

  return (
    <main className="print-page landscape-page">
      <div className="print-toolbar no-print">
        <Link className="button secondary" href="/assets"><ArrowLeft size={16} aria-hidden="true" className="flip-rtl" /> {t('farprint.back')}</Link>
        <button className="button" type="button" disabled={!doc} onClick={() => globalThis.print()}>
          <Printer size={16} aria-hidden="true" /> {t('valprint.print')}
        </button>
      </div>

      {error && <p className="error" role="alert">{error}</p>}
      {query === null && <p className="muted">{t('farprint.notFound')}</p>}
      {query && !doc && !error && <p className="muted" role="status">{t('farprint.loading')}</p>}

      {doc && (
        <article className="invoice-sheet landscape-sheet" aria-label={heading ?? undefined}>
          <header className="invoice-head">
            <div>
              <div className="invoice-seller">{doc.company.name}</div>
              {doc.company.details.map((line) => <div key={line} className="invoice-muted">{line}</div>)}
            </div>
            <div className="receipt-title">
              <h1 className="invoice-title">{t('farprint.title')}</h1>
              <div className="invoice-muted">
                {t('rep.from')} <bdi dir="ltr">{doc.fromDate}</bdi> {t('rep.to')} <bdi dir="ltr">{doc.toDate}</bdi> · {doc.currency}
              </div>
            </div>
          </header>
          {doc.groups.length === 0 ? <p className="invoice-muted">{t('p4.sch.empty')}</p> : <>
            <h2 className="invoice-label">{t('p4.sch.title')}</h2>
            <table className="invoice-lines">
              <thead>
                <tr><th />{doc.heads.map((h, i) => <th key={i} className="number"><bdi>{h}</bdi></th>)}</tr>
              </thead>
              <tbody>
                {doc.schedule.map((r) => r.kind === 'heading' ? (
                  <tr key={r.key} className="invoice-group"><td colSpan={doc.heads.length + 1}><strong>{t(r.label)}</strong></td></tr>
                ) : (
                  <tr key={r.key} className={r.kind === 'total' ? 'statement-carried' : undefined}>
                    <td>{t(r.label)}</td>
                    {r.values.map((v, i) => <td key={i} className="number">{v}</td>)}
                  </tr>
                ))}
              </tbody>
            </table>

            <h2 className="invoice-label">{t('farprint.assets')}</h2>
            <table className="invoice-lines">
              <thead>
                <tr>
                  <th>{t('p4.sch.asset')}</th><th>{t('farprint.acquired')}</th>
                  <th className="number">{t('p4.sch.carryingStart')}</th><th className="number">{t('p4.sch.additions')}</th>
                  <th className="number">{t('p4.sch.charge')}</th><th className="number">{t('p4.sch.disposedValue')}</th>
                  <th className="number">{t('p4.sch.carryingEnd')}</th>
                </tr>
              </thead>
              <tbody>
                {doc.groups.map((g) => (
                  <Fragment key={g.key}>
                    <tr className="invoice-group"><td colSpan={7}><strong><bdi>{g.title}</bdi></strong></td></tr>
                    {g.assets.map((a) => (
                      <tr key={a.key}>
                        <td>
                          <bdi>{a.number} {a.name}</bdi>
                          {a.disposedOn && <div className="invoice-muted">{t('p4.sch.disposedOn', { day: a.disposedOn })}</div>}
                        </td>
                        <td className="nowrap"><bdi dir="ltr">{a.acquired}</bdi></td>
                        {figures(a)}
                      </tr>
                    ))}
                    <tr className="statement-carried"><td colSpan={2}>{t('farprint.subtotal', { category: g.title })}</td>{figures(g.subtotal)}</tr>
                  </Fragment>
                ))}
              </tbody>
              <tfoot>
                <tr className="statement-closing"><td colSpan={2}>{t('p4.sch.total')}</td>{figures(doc.total)}</tr>
              </tfoot>
            </table>
          </>}
          <div className="receipt-signatures">
            {doc.signatures.map((key) => <div key={key}><span>{t(key)}</span></div>)}
          </div>
        </article>
      )}
    </main>
  );
}
