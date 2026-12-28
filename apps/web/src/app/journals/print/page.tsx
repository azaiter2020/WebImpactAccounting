'use client';

import { ArrowLeft, Printer } from 'lucide-react';
import Link from 'next/link';
import { useEffect, useState } from 'react';
import { useLocale } from '../../../components/LocaleProvider';
import { useSession } from '../../../components/SessionProvider';
import { errorText } from '../../../lib/api-error';
import { listAccounts, type Account } from '../../../lib/fx-revaluation';
import { loadSeller, type PrintSeller } from '../../../lib/invoice-print';
import { journalVoucher } from '../../../lib/journal-print';
import { getJournal, type Journal } from '../../../lib/journals';

/** One journal laid out as a voucher to file and sign: print it or save it as a PDF. */
export default function PrintJournalPage() {
  const { token, entityId } = useSession();
  const { locale, t } = useLocale();
  const [journalId, setJournalId] = useState<string | null | undefined>(undefined);
  const [journal, setJournal] = useState<Journal | null>(null);
  const [company, setCompany] = useState<PrintSeller | null>(null);
  const [accounts, setAccounts] = useState<Account[]>([]);
  const [error, setError] = useState('');

  useEffect(() => { setJournalId(new globalThis.URLSearchParams(globalThis.location.search).get('id')); }, []);

  useEffect(() => {
    if (!token || !entityId || !journalId) return;
    let current = true;
    Promise.all([getJournal(token, journalId), loadSeller(token, entityId)])
      .then(([j, { seller }]) => { if (current) { setJournal(j); setCompany(seller); } })
      .catch((e: unknown) => { if (current) setError(errorText(e, t, t('jvprint.loadFailed'))); });
    return () => { current = false; };
  }, [token, entityId, journalId, t]);

  // In Arabic, the lines show their accounts' Arabic names: load the chart (else the English names stay).
  useEffect(() => {
    if (locale !== 'ar' || !token || !entityId) return;
    let current = true;
    listAccounts(token, entityId).then((list) => { if (current) setAccounts(list); }, () => { /* The English names stay. */ });
    return () => { current = false; };
  }, [locale, token, entityId]);

  const doc = journal && company ? journalVoucher(journal, company, locale, accounts) : null;
  const heading = doc ? `${t('jvprint.title')} ${doc.number}` : null;
  // The title names the file the print dialog saves.
  useEffect(() => { if (heading) globalThis.document.title = heading; }, [heading]);

  return (
    <main className="print-page">
      <div className="print-toolbar no-print">
        <Link className="button secondary" href={journal ? `/journals?id=${encodeURIComponent(journal.id)}` : '/journals'}>
          <ArrowLeft size={16} aria-hidden="true" className="flip-rtl" /> {t('jvprint.back')}
        </Link>
        <button className="button" type="button" disabled={!doc} onClick={() => globalThis.print()}>
          <Printer size={16} aria-hidden="true" /> {t('print.print')}
        </button>
      </div>

      {error && <p className="error" role="alert">{error}</p>}
      {journalId === null && <p className="muted">{t('jvprint.notFound')}</p>}
      {journalId && !doc && !error && <p className="muted" role="status">{t('jvprint.loading')}</p>}

      {doc && (
        <article className={`invoice-sheet${doc.stamp ? ' is-draft' : ''}`} aria-label={heading ?? undefined}>
          {doc.stamp && <div className="invoice-watermark" aria-hidden="true">{t(doc.stamp)}</div>}
          <header className="invoice-head">
            <div>
              <div className="invoice-seller">{doc.company.name}</div>
              {doc.company.details.map((line) => <div key={line} className="invoice-muted">{line}</div>)}
            </div>
            <h1 className="invoice-title">{t('jvprint.title')}</h1>
          </header>

          <section className="invoice-parties">
            <div>
              {doc.description && <>
                <div className="invoice-label">{t('jr.description')}</div>
                <div className="invoice-buyer">{doc.description}</div>
              </>}
              <div className="invoice-muted">{t('jr.source')}: {doc.source}</div>
            </div>
            <dl className="invoice-facts">
              <dt>{t('jvprint.number')}</dt><dd><bdi>{doc.number}</bdi></dd>
              <dt>{t('jr.accountingDate')}</dt><dd><bdi>{doc.accountingDate}</bdi></dd>
              <dt>{t('jvprint.documentDate')}</dt><dd><bdi>{doc.documentDate}</bdi></dd>
              <dt>{t('jvprint.status')}</dt><dd>{doc.status}</dd>
              <dt>{t('print.currency')}</dt><dd>{doc.currency}</dd>
              {doc.foreign && <><dt>{t('jvprint.rate')}</dt><dd><bdi>{t('jr.atRate', { currency: doc.foreign.currency, rate: doc.foreign.rate, base: doc.currency })}</bdi></dd></>}
            </dl>
          </section>

          <table className="invoice-lines">
            <thead>
              <tr>
                <th>#</th><th>{t('jr.account')}</th><th>{t('jvprint.line')}</th>
                {doc.originals && <th className="number">{t('jvprint.original')}</th>}
                <th className="number">{t('jr.debit')}</th><th className="number">{t('jr.credit')}</th>
              </tr>
            </thead>
            <tbody>
              {doc.lines.map((l) => (
                <tr key={l.number}>
                  <td>{l.number}</td><td><bdi>{l.account}</bdi></td><td>{l.description}</td>
                  {doc.originals && <td className="number"><bdi>{l.original}</bdi></td>}
                  <td className="number">{l.debit}</td><td className="number">{l.credit}</td>
                </tr>
              ))}
            </tbody>
            <tfoot>
              <tr>
                <th colSpan={doc.originals ? 4 : 3}>{t('jr.total')}</th>
                <th className="number"><bdi>{doc.totalDebit}</bdi></th><th className="number"><bdi>{doc.totalCredit}</bdi></th>
              </tr>
            </tfoot>
          </table>
          <p className="invoice-muted">{t('jvprint.amountsIn', { currency: doc.currency })}</p>

          <div className="voucher-steps">
            {doc.steps.map((s) => (
              <p key={s.label}>
                <span className="invoice-label">{t(s.label)}</span> {s.name && <><bdi>{s.name}</bdi> · </>}<bdi>{s.on}</bdi>
              </p>
            ))}
          </div>

          <div className="receipt-signatures">
            <div><span>{t('jvprint.preparedBy')}</span></div>
            <div><span>{t('jvprint.approvedBy')}</span></div>
          </div>
        </article>
      )}
    </main>
  );
}
