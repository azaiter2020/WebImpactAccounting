'use client';

import { ArrowLeft, Printer } from 'lucide-react';
import Link from 'next/link';
import { useEffect, useState } from 'react';
import { useLocale } from '../../../components/LocaleProvider';
import { useSession } from '../../../components/SessionProvider';
import { errorText } from '../../../lib/api-error';
import { chequeRegisterDocument } from '../../../lib/cheque-register-print';
import { getCheques, type ChequeKind, type ChequeRegister } from '../../../lib/cheques';
import { loadSeller, type PrintSeller } from '../../../lib/invoice-print';
import { localToday } from '../../../lib/periods';

const DAY = /^\d{4}-\d{2}-\d{2}$/;

/** The cheques received or issued in a window, as a register to check against the cheques in hand, on a landscape page. */
export default function PrintChequeRegisterPage() {
  const { token, entityId } = useSession();
  const { locale, t } = useLocale();
  const [query, setQuery] = useState<{ kind: ChequeKind; from: string; to: string; outstanding: boolean; today: string } | null | undefined>(undefined);
  const [loaded, setLoaded] = useState<{ register: ChequeRegister; company: PrintSeller } | null>(null);
  const [error, setError] = useState('');

  useEffect(() => {
    const p = new globalThis.URLSearchParams(globalThis.location.search);
    const kind = p.get('kind'); const from = p.get('from'); const to = p.get('to');
    setQuery((kind === 'received' || kind === 'issued') && from && to && DAY.test(from) && DAY.test(to)
      ? { kind, from, to, outstanding: p.get('outstanding') === '1', today: localToday(new Date()) } : null);
  }, []);

  useEffect(() => {
    if (!token || !entityId || !query) return;
    let current = true;
    Promise.all([getCheques(token, entityId, query.kind, query.from, query.to), loadSeller(token, entityId)])
      .then(([register, { seller }]) => { if (current) setLoaded({ register, company: seller }); })
      .catch((e: unknown) => { if (current) setError(errorText(e, t, t('chq.failed'))); });
    return () => { current = false; };
  }, [token, entityId, query, t]);

  const doc = loaded && query ? chequeRegisterDocument(loaded.register, query.outstanding, query.today, loaded.company, locale) : null;
  const title = doc ? t(doc.kind === 'received' ? 'chqprint.titleReceived' : 'chqprint.titleIssued') : '';
  const heading = doc ? `${title} ${doc.from} ${doc.to}` : null;
  // The title names the file the print dialog saves.
  useEffect(() => { if (heading) globalThis.document.title = heading; }, [heading]);

  return (
    <main className="print-page landscape-page">
      <div className="print-toolbar no-print">
        <Link className="button secondary" href="/cash"><ArrowLeft size={16} aria-hidden="true" className="flip-rtl" /> {t('chqprint.back')}</Link>
        <button className="button" type="button" disabled={!doc} onClick={() => globalThis.print()}>
          <Printer size={16} aria-hidden="true" /> {t('valprint.print')}
        </button>
      </div>

      {error && <p className="error" role="alert">{error}</p>}
      {query === null && <p className="muted">{t('chqprint.notFound')}</p>}
      {query && !doc && !error && <p className="muted" role="status">{t('chqprint.loading')}</p>}

      {doc && (
        <article className="invoice-sheet landscape-sheet" aria-label={heading ?? undefined}>
          <header className="invoice-head">
            <div>
              <div className="invoice-seller">{doc.company.name}</div>
              {doc.company.details.map((line) => <div key={line} className="invoice-muted">{line}</div>)}
            </div>
            <div className="receipt-title">
              <h1 className="invoice-title">{title}</h1>
              <div className="invoice-muted">
                {t('chq.from')} <bdi dir="ltr">{doc.from}</bdi> {t('chq.to')} <bdi dir="ltr">{doc.to}</bdi>
                {doc.outstandingOnly && <> · {t('chqprint.outstandingOnly')}</>}
              </div>
            </div>
          </header>
          <p className="invoice-muted">{t('chqprint.intro')}</p>
          {doc.rows.length === 0 ? <p className="invoice-muted">{t('chq.none')}</p> : (
            <table className="invoice-lines">
              <thead>
                <tr>
                  <th>{t('chq.colDue')}</th><th>{t('chq.colNumber')}</th><th>{t('chq.colBank')}</th>
                  <th>{t(doc.kind === 'received' ? 'chq.colCustomer' : 'chq.colSupplier')}</th>
                  <th>{t(doc.kind === 'received' ? 'chq.colReceipt' : 'chq.colPayment')}</th>
                  <th className="number">{t('chq.colAmount')}</th><th>{t('chq.colAccount')}</th><th>{t('chqprint.status')}</th>
                </tr>
              </thead>
              <tbody>
                {doc.rows.map((r) => (
                  <tr key={r.key}>
                    <td className="nowrap"><bdi dir="ltr">{r.due}</bdi></td><td><bdi>{r.number}</bdi></td><td><bdi>{r.bank}</bdi></td>
                    <td><bdi>{r.party}</bdi></td>
                    <td className="nowrap"><bdi>{r.document}</bdi><div className="invoice-muted"><bdi dir="ltr">{r.documentDate}</bdi></div></td>
                    <td className="number"><bdi dir="ltr">{r.amount} {r.currency}</bdi></td>
                    <td><bdi>{r.account}</bdi></td>
                    <td>{r.settled ? r.status : <strong>{r.status}</strong>}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
          {doc.totals.length > 0 && (
            <div className="invoice-totals" style={{ display: 'block' }}>
              {doc.totals.map((x) => (
                <p key={x.currency} style={{ margin: '4px 0', textAlign: 'end' }}>
                  <strong>{t('chqprint.total', { currency: x.currency, count: String(x.count), amount: x.amount })}</strong>
                  {' · '}{t('chqprint.totalOutstanding', { count: String(x.outstandingCount), amount: x.outstanding })}
                </p>
              ))}
            </div>
          )}
          <div className="receipt-signatures">
            {doc.signatures.map((key) => <div key={key}><span>{t(key)}</span></div>)}
          </div>
        </article>
      )}
    </main>
  );
}
