'use client';

import { ArrowLeft, Printer } from 'lucide-react';
import Link from 'next/link';
import { useEffect, useState } from 'react';
import { useLocale } from '../../../components/LocaleProvider';
import { useSession } from '../../../components/SessionProvider';
import { errorText } from '../../../lib/api-error';
import { loadSeller, type PrintSeller } from '../../../lib/invoice-print';
import { collectJournals, journalRegisterDocument } from '../../../lib/journal-register-print';
import { JOURNAL_STATUSES, listJournals, type JournalFilter, type JournalSummary } from '../../../lib/journals';

const DAY = /^\d{4}-\d{2}-\d{2}$/;

/** The journals in a window of dates, oldest first, as a day book to file or check, on a landscape page. */
export default function PrintJournalRegisterPage() {
  const { token, entityId } = useSession();
  const { locale, t } = useLocale();
  const [filter, setFilter] = useState<JournalFilter | undefined>(undefined);
  const [loaded, setLoaded] = useState<{ journals: JournalSummary[]; more: boolean; company: PrintSeller; currency: string } | null>(null);
  const [error, setError] = useState('');

  useEffect(() => {
    const p = new globalThis.URLSearchParams(globalThis.location.search);
    const from = p.get('from'); const to = p.get('to'); const status = p.get('status'); const files = p.get('files');
    setFilter({
      ...(from && DAY.test(from) ? { from } : {}),
      ...(to && DAY.test(to) ? { to } : {}),
      ...(status && (JOURNAL_STATUSES as readonly string[]).includes(status) ? { status } : {}),
      ...(files === 'with' || files === 'without' ? { files } : {}),
    });
  }, []);

  useEffect(() => {
    if (!token || !entityId || !filter) return;
    let current = true;
    Promise.all([collectJournals((cursor) => listJournals(token, entityId, filter, cursor)), loadSeller(token, entityId)])
      .then(([{ journals, more }, { seller, baseCurrency }]) => { if (current) setLoaded({ journals, more, company: seller, currency: baseCurrency ?? '' }); })
      .catch((e: unknown) => { if (current) setError(errorText(e, t, t('fail.loadTheJournals'))); });
    return () => { current = false; };
  }, [token, entityId, filter, t]);

  const tooMany = loaded?.more === true;
  const doc = loaded && !loaded.more && filter ? journalRegisterDocument(loaded.journals, filter, loaded.company, loaded.currency, locale) : null;
  const title = t('jregprint.title');
  const heading = doc ? [title, doc.from, doc.to].filter(Boolean).join(' ') : null;
  // The title names the file the print dialog saves.
  useEffect(() => { if (heading) globalThis.document.title = heading; }, [heading]);

  return (
    <div className="print-page landscape-page">
      <div className="print-toolbar no-print">
        <Link className="button secondary" href="/journals"><ArrowLeft size={16} aria-hidden="true" className="flip-rtl" /> {t('jregprint.back')}</Link>
        <button className="button" type="button" disabled={!doc} onClick={() => globalThis.print()}>
          <Printer size={16} aria-hidden="true" /> {t('valprint.print')}
        </button>
      </div>

      {error && <p className="error" role="alert">{error}</p>}
      {tooMany && <p className="warning-text" role="alert">{t('jregprint.tooMany')}</p>}
      {filter && !doc && !error && !tooMany && <p className="muted" role="status">{t('jregprint.loading')}</p>}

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
                {doc.from || doc.to ? (
                  <>
                    {doc.from && <>{t('jr.from')} <bdi dir="ltr">{doc.from}</bdi> </>}
                    {doc.to && <>{t('jr.to')} <bdi dir="ltr">{doc.to}</bdi></>}
                  </>
                ) : t('jregprint.allDates')}
                {doc.status && <> · {doc.status}</>}
                {doc.files && <> · {doc.files}</>}
              </div>
            </div>
          </header>
          {doc.rows.length === 0 ? <p className="invoice-muted">{t('jr.noMatch')}</p> : (
            <table className="invoice-lines">
              <thead>
                <tr>
                  <th>{t('jr.date')}</th><th>{t('jr.number')}</th><th>{t('jr.source')}</th><th>{t('jr.description')}</th>
                  <th>{t('jr.status')}</th><th>{t('jregprint.currency')}</th>
                  <th className="number">{t('jregprint.amount', { currency: doc.currency })}</th><th>{t('jregprint.by')}</th>
                </tr>
              </thead>
              <tbody>
                {doc.rows.map((r) => (
                  <tr key={r.key}>
                    <td className="nowrap"><bdi dir="ltr">{r.date}</bdi></td><td className="nowrap"><bdi>{r.number}</bdi></td>
                    <td>{r.source}</td><td><bdi>{r.description}</bdi></td><td>{r.status}</td><td>{r.currency}</td>
                    <td className="number"><bdi dir="ltr">{r.total}</bdi></td><td><bdi>{r.by}</bdi></td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
          <dl className="invoice-totals">
            <dt>{t('jregprint.count')}</dt><dd>{doc.count}</dd>
            <dt className="invoice-grand">{t('jregprint.total', { currency: doc.currency })}</dt>
            <dd className="invoice-grand"><bdi dir="ltr">{doc.total}</bdi></dd>
          </dl>
          <div className="receipt-signatures">
            {doc.signatures.map((key) => <div key={key}><span>{t(key)}</span></div>)}
          </div>
        </article>
      )}
    </div>
  );
}
