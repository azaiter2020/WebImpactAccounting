'use client';

import { ArrowLeft, Printer } from 'lucide-react';
import Link from 'next/link';
import { useEffect, useState } from 'react';
import { useLocale } from '../../../../components/LocaleProvider';
import { useSession } from '../../../../components/SessionProvider';
import { errorText } from '../../../../lib/api-error';
import { claimDocument } from '../../../../lib/claim-print';
import { getClaim, type Claim } from '../../../../lib/expense-claims';
import { loadSeller, type PrintSeller } from '../../../../lib/invoice-print';

/** One expense claim laid out to sign and file with its receipts: print it or save it as a PDF. */
export default function PrintClaimPage() {
  const { token, entityId } = useSession();
  const { locale, t } = useLocale();
  const [claimId, setClaimId] = useState<string | null | undefined>(undefined);
  const [claim, setClaim] = useState<Claim | null>(null);
  const [company, setCompany] = useState<{ seller: PrintSeller; baseCurrency: string | null } | null>(null);
  const [error, setError] = useState('');

  useEffect(() => { setClaimId(new globalThis.URLSearchParams(globalThis.location.search).get('id')); }, []);

  useEffect(() => {
    if (!token || !entityId || !claimId) return;
    let current = true;
    Promise.all([getClaim(token, entityId, claimId), loadSeller(token, entityId)])
      .then(([c, seller]) => { if (current) { setClaim(c); setCompany(seller); } })
      .catch((e: unknown) => { if (current) setError(errorText(e, t, t('ecprint.loadFailed'))); });
    return () => { current = false; };
  }, [token, entityId, claimId, t]);

  const doc = claim && company ? claimDocument(claim, company.seller, company.baseCurrency ?? '', locale) : null;
  const heading = doc ? `${t('ecprint.title')} ${doc.number}` : null;
  // The title names the file the print dialog saves.
  useEffect(() => { if (heading) globalThis.document.title = heading; }, [heading]);

  return (
    <main className="print-page">
      <div className="print-toolbar no-print">
        <Link className="button secondary" href={claim ? `/ap/expense-claims?id=${encodeURIComponent(claim.id)}` : '/ap/expense-claims'}>
          <ArrowLeft size={16} aria-hidden="true" className="flip-rtl" /> {t('ecprint.back')}
        </Link>
        <button className="button" type="button" disabled={!doc} onClick={() => globalThis.print()}>
          <Printer size={16} aria-hidden="true" /> {t('print.print')}
        </button>
      </div>

      {error && <p className="error" role="alert">{error}</p>}
      {claimId === null && <p className="muted">{t('ecprint.notFound')}</p>}
      {claimId && !doc && !error && <p className="muted" role="status">{t('ecprint.loading')}</p>}

      {doc && (
        <article className={`invoice-sheet${doc.stamp ? ' is-draft' : ''}`} aria-label={heading ?? undefined}>
          {doc.stamp && <div className="invoice-watermark" aria-hidden="true">{t(doc.stamp)}</div>}
          <header className="invoice-head">
            <div>
              <div className="invoice-seller">{doc.company.name}</div>
              {doc.company.details.map((line) => <div key={line} className="invoice-muted">{line}</div>)}
            </div>
            <h1 className="invoice-title">{t('ecprint.title')}</h1>
          </header>

          <section className="invoice-parties">
            <div>
              <div className="invoice-label">{t('ec.col.employee')}</div>
              <div className="invoice-buyer"><bdi>{doc.employee}</bdi></div>
              {doc.description && <div className="invoice-muted">{doc.description}</div>}
            </div>
            <dl className="invoice-facts">
              <dt>{t('ec.col.number')}</dt><dd><bdi>{doc.number}</bdi></dd>
              <dt>{t('ec.col.date')}</dt><dd><bdi>{doc.date}</bdi></dd>
              <dt>{t('ecprint.status')}</dt><dd>{doc.status}</dd>
              {doc.currency && <><dt>{t('print.currency')}</dt><dd>{doc.currency}</dd></>}
              <dt>{t('ec.payable')}</dt><dd><bdi>{doc.payableAccount}</bdi></dd>
            </dl>
          </section>

          {doc.sentBack && <p className="voucher-returned" role="note">{doc.sentBack}</p>}

          <table className="invoice-lines">
            <thead>
              <tr>
                <th>#</th><th>{t('ec.col.date')}</th><th>{t('ec.col.account')}</th><th>{t('ec.col.description')}</th><th>{t('ec.col.project')}</th>
                <th className="number">{t('ec.col.amount')}</th>
              </tr>
            </thead>
            <tbody>
              {doc.lines.map((l) => (
                <tr key={l.number}>
                  <td>{l.number}</td><td className="nowrap"><bdi>{l.date}</bdi></td><td><bdi>{l.account}</bdi></td><td>{l.description}</td><td><bdi>{l.project}</bdi></td>
                  <td className="number">{l.amount}</td>
                </tr>
              ))}
            </tbody>
          </table>

          <dl className="invoice-totals">
            <dt className="invoice-grand">{t('ec.col.total')}</dt><dd className="invoice-grand"><bdi>{doc.total} {doc.currency}</bdi></dd>
          </dl>
          {doc.inWords && <p className="invoice-words"><span className="amount-words">{doc.inWords}</span></p>}

          <div className="voucher-steps">
            {doc.steps.map((s) => (
              <p key={s.label}>
                <span className="invoice-label">{t(s.label)}</span> <bdi>{s.name}</bdi>{s.on && <> · <bdi>{s.on}</bdi></>}
              </p>
            ))}
          </div>

          <div className="receipt-signatures">
            <div><span>{t('ecprint.employeeSigns')}</span></div>
            <div><span>{t('ec.approvedBy')}</span></div>
          </div>
        </article>
      )}
    </main>
  );
}
