'use client';

import { ArrowLeft, Printer } from 'lucide-react';
import Link from 'next/link';
import { Fragment, useEffect, useState } from 'react';
import { useLocale } from '../../../components/LocaleProvider';
import { useSession } from '../../../components/SessionProvider';
import { listAccounts, type Account } from '../../../lib/accounts';
import { errorText } from '../../../lib/api-error';
import { chartDocument } from '../../../lib/chart-print';
import { loadSeller, type PrintSeller } from '../../../lib/invoice-print';

/** The chart of accounts with both names, for the accounting manual and the audit file. Print it or save it as a PDF. */
export default function PrintChartPage() {
  const { token, entityId } = useSession();
  const { locale, t } = useLocale();
  const [inactive, setInactive] = useState<boolean | undefined>(undefined);
  const [loaded, setLoaded] = useState<{ accounts: Account[]; company: PrintSeller } | null>(null);
  const [error, setError] = useState('');

  useEffect(() => { setInactive(new globalThis.URLSearchParams(globalThis.location.search).get('inactive') === '1'); }, []);

  useEffect(() => {
    if (!token || !entityId || inactive === undefined) return;
    let current = true;
    Promise.all([listAccounts(token, entityId), loadSeller(token, entityId)])
      .then(([accounts, { seller }]) => { if (current) setLoaded({ accounts, company: seller }); })
      .catch((e: unknown) => { if (current) setError(errorText(e, t, t('coaprint.loading'))); });
    return () => { current = false; };
  }, [token, entityId, inactive, t]);

  const doc = loaded && inactive !== undefined ? chartDocument(loaded.accounts, loaded.company, inactive, locale) : null;
  // The title names the file the print dialog saves.
  const heading = doc ? `${t('coaprint.title')} ${doc.company.name}` : null;
  useEffect(() => { if (heading) globalThis.document.title = heading; }, [heading]);

  return (
    <main className="print-page">
      <div className="print-toolbar no-print">
        <Link className="button secondary" href="/accounts"><ArrowLeft size={16} aria-hidden="true" className="flip-rtl" /> {t('coaprint.back')}</Link>
        <button className="button" type="button" disabled={!doc} onClick={() => globalThis.print()}>
          <Printer size={16} aria-hidden="true" /> {t('valprint.print')}
        </button>
      </div>

      {error && <p className="error" role="alert">{error}</p>}
      {!doc && !error && <p className="muted" role="status">{t('coaprint.loading')}</p>}

      {doc && (
        <article className="invoice-sheet" aria-label={t('coaprint.title')}>
          <header className="invoice-head">
            <div>
              <div className="invoice-seller">{doc.company.name}</div>
              {doc.company.details.map((line) => <div key={line} className="invoice-muted">{line}</div>)}
            </div>
            <div className="receipt-title">
              <h1 className="invoice-title">{t('coaprint.title')}</h1>
              <div className="invoice-muted">{t('coaprint.count', { count: String(doc.count) })} · {t(doc.inactive ? 'coaprint.withInactive' : 'coaprint.activeOnly')}</div>
            </div>
          </header>
          <table className="invoice-lines chart-lines">
            <thead>
              <tr>
                <th>{t('ca.code')}</th><th>{t('coaprint.nameEn')}</th><th>{t('ca.nameAr')}</th>
                <th>{t('ca.normalBalance')}</th><th>{t('coaprint.flags')}</th>
              </tr>
            </thead>
            <tbody>
              {doc.sections.map((s) => (
                <Fragment key={s.type}>
                  <tr className="invoice-group"><td colSpan={5}><strong>{s.title}</strong></td></tr>
                  {s.rows.map((r) => (
                    <tr key={r.key}>
                      <td className="nowrap" style={{ paddingInlineStart: `${6 + r.depth * 14}px` }}>
                        <bdi dir="ltr">{r.heading ? <strong>{r.code}</strong> : r.code}</bdi>
                      </td>
                      <td dir="ltr">{r.heading ? <strong>{r.nameEn}</strong> : r.nameEn}</td>
                      <td dir="rtl">{r.heading ? <strong>{r.nameAr}</strong> : r.nameAr}</td>
                      <td>{r.normal}</td>
                      <td className="invoice-muted">{r.flags.join(t('per.sep'))}</td>
                    </tr>
                  ))}
                </Fragment>
              ))}
            </tbody>
          </table>
          <div className="receipt-signatures">
            {doc.signatures.map((key) => <div key={key}><span>{t(key)}</span></div>)}
          </div>
        </article>
      )}
    </main>
  );
}
