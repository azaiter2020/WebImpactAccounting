'use client';

import { ArrowLeft, Printer } from 'lucide-react';
import Link from 'next/link';
import { useEffect, useState } from 'react';
import { useLocale } from '../../../components/LocaleProvider';
import { useSession } from '../../../components/SessionProvider';
import { errorText } from '../../../lib/api-error';
import { localToday } from '../../../lib/periods';
import { listCompanies } from '../../../lib/session';
import { userAccessDocument } from '../../../lib/user-access-print';
import { listRoles, listUsers, type Role, type User } from '../../../lib/users';

/** Everyone who can sign in to the company, with their status and roles, for a periodic access review. */
export default function PrintUserAccessPage() {
  const { token } = useSession();
  const { locale, t } = useLocale();
  const [loaded, setLoaded] = useState<{ users: User[]; roles: Role[]; company: string; asOf: string } | null>(null);
  const [error, setError] = useState('');

  useEffect(() => {
    if (!token) return;
    let current = true;
    // The company name only heads the page: the review still prints without it.
    Promise.all([listUsers(token), listRoles(token), listCompanies(token).catch(() => [])])
      .then(([users, roles, companies]) => {
        if (current) setLoaded({ users, roles, company: companies.find((c) => c.current)?.name ?? '', asOf: localToday(new Date()) });
      })
      .catch((e: unknown) => { if (current) setError(errorText(e, t, t('uaprint.failed'))); });
    return () => { current = false; };
  }, [token, t]);

  const doc = loaded ? userAccessDocument(loaded.users, loaded.roles, loaded.company, loaded.asOf, locale) : null;
  const heading = doc ? `${t('uaprint.title')} ${doc.asOf}` : null;
  // The title names the file the print dialog saves.
  useEffect(() => { if (heading) globalThis.document.title = heading; }, [heading]);

  return (
    <main className="print-page landscape-page">
      <div className="print-toolbar no-print">
        <Link className="button secondary" href="/users"><ArrowLeft size={16} aria-hidden="true" className="flip-rtl" /> {t('uaprint.back')}</Link>
        <button className="button" type="button" disabled={!doc} onClick={() => globalThis.print()}>
          <Printer size={16} aria-hidden="true" /> {t('valprint.print')}
        </button>
      </div>

      {error && <p className="error" role="alert">{error}</p>}
      {!doc && !error && <p className="muted" role="status">{t('uaprint.loading')}</p>}

      {doc && (
        <article className="invoice-sheet landscape-sheet" aria-label={heading ?? undefined}>
          <header className="invoice-head">
            <div>{doc.company && <div className="invoice-seller">{doc.company}</div>}</div>
            <div className="receipt-title">
              <h1 className="invoice-title">{t('uaprint.title')}</h1>
              <div className="invoice-muted">{t('uaprint.asOf')} <bdi dir="ltr">{doc.asOf}</bdi></div>
            </div>
          </header>
          <p className="invoice-muted">{t('uaprint.intro')}</p>
          <table className="invoice-lines">
            <thead>
              <tr>
                <th>{t('usr.col.user')}</th><th>{t('usr.email')}</th><th>{t('usr.col.status')}</th><th>{t('usr.col.roles')}</th>
                <th>{t('uaprint.added')}</th><th>{t('uaprint.check')}</th>
              </tr>
            </thead>
            <tbody>
              {doc.rows.map((r) => (
                <tr key={r.key}>
                  <td><strong><bdi>{r.name}</bdi></strong></td>
                  <td><bdi dir="ltr">{r.email}</bdi></td>
                  <td>{r.active ? r.status : <strong>{r.status}</strong>}{r.notes.map((n) => <div key={n} className="invoice-muted">{n}</div>)}</td>
                  <td>{r.roles || <span className="invoice-muted">{t('usr.noRole')}</span>}</td>
                  <td className="nowrap"><bdi dir="ltr">{r.added}</bdi></td>
                  <td className="review-cell" />
                </tr>
              ))}
            </tbody>
          </table>
          <dl className="invoice-totals">
            <dt>{t('uaprint.active')}</dt><dd>{doc.active}</dd>
            <dt>{t('uaprint.inactive')}</dt><dd>{doc.inactive}</dd>
            <dt>{t('uaprint.noRole')}</dt><dd>{doc.noRole}</dd>
          </dl>
          <div className="receipt-signatures">
            {doc.signatures.map((key) => <div key={key}><span>{t(key)}</span></div>)}
          </div>
        </article>
      )}
    </main>
  );
}
