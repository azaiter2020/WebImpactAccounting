'use client';

import { Mail, Printer, RotateCcw, Search } from 'lucide-react';
import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { EmptyState } from '../../../components/EmptyState';
import { useLocale } from '../../../components/LocaleProvider';
import { PageHeader } from '../../../components/PageHeader';
import { SessionNotice } from '../../../components/SessionNotice';
import { Sidebar } from '../../../components/Sidebar';
import { useSession } from '../../../components/SessionProvider';
import { can } from '../../../lib/access';
import { errorText } from '../../../lib/api-error';
import { localTime as when } from '../../../lib/devices';
import { localToday } from '../../../lib/periods';
import {
  EMAIL_STATUSES, KIND_LABEL, STATUS_CLASS, STATUS_LABEL, listEmails, replaceEmail, retryEmail,
  type EmailList, type EmailMessage, type EmailStatus,
} from '../../../lib/email-outbox';
import { useLatest } from '../../../lib/use-loads';

const PAGE = 100;

/**
 * Settings › Emails sent: every email the system sent or is sending for the
 * company (invoices, statements, receipts, reminders, payment advice,
 * invitations, reports), whether it arrived at the mail server, and why not.
 * A failed email can be sent again by an administrator; its text is never shown.
 */
export default function EmailsSentPage() {
  const { token, access } = useSession();
  const { t } = useLocale();
  const mayRetry = can(access, 'retryEmail');
  const [status, setStatus] = useState<EmailStatus | ''>('');
  const [kind, setKind] = useState('');
  const [typed, setTyped] = useState('');
  const [q, setQ] = useState('');
  const [list, setList] = useState<EmailList | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');

  const begin = useLatest();
  const load = useCallback(async () => {
    if (!token) return;
    const latest = begin();
    setError('');
    try {
      const found = await listEmails(token, { status, kind, q, limit: PAGE });
      if (latest()) setList(found);
    } catch (e) {
      if (!latest()) return;
      setError(errorText(e, t, t('outbox.err.load')));
    }
  }, [token, status, kind, q, t, begin]);
  useEffect(() => { void load(); }, [load]);

  async function more() {
    if (!list || list.emails.length === 0) return;
    const latest = begin();
    setBusy(true);
    try {
      const next = await listEmails(token, { status, kind, q, limit: PAGE, before: list.emails[list.emails.length - 1]!.id });
      if (!latest()) return;
      setList({ ...next, emails: [...list.emails, ...next.emails] });
    } catch (e) {
      setError(errorText(e, t, t('outbox.err.load')));
    } finally {
      setBusy(false);
    }
  }

  async function retry(email: EmailMessage) {
    setBusy(true);
    setError('');
    setNotice('');
    try {
      const changed = await retryEmail(token, email.id);
      setList((l) => (l ? { ...l, emails: replaceEmail(l.emails, changed) } : l));
      setNotice(t('outbox.retried', { email: email.to }));
    } catch (e) {
      setError(errorText(e, t, t('outbox.err.retry')));
    } finally {
      setBusy(false);
    }
  }

  function search(event: FormEvent) {
    event.preventDefault();
    setQ(typed.trim());
  }

  const kindName = (k: string) => (KIND_LABEL[k] ? t(KIND_LABEL[k]!) : k);
  const counts = list?.counts;

  return (
    <div className="shell">
      <Sidebar active="emails" />
      <main className="main">
        <PageHeader screen="emails" title="Emails sent" actionsClassName="no-print" actions={
          <button type="button" className="button secondary" disabled={!list || list.emails.length === 0} onClick={() => globalThis.print()}>
            <Printer size={16} aria-hidden="true" /> {t('report.print')}
          </button>
        } />

        <SessionNotice needsEntity={false} />
        {error && <p className="error" role="alert">{error}</p>}
        {notice && <p className="success" role="status">{notice}</p>}

        {counts && (
          <div className="outbox-counts" role="group" aria-label={t('outbox.byStatus')}>
            {EMAIL_STATUSES.map((s) => (
              <button key={s} type="button" className={`outbox-count${status === s ? ' selected' : ''}`} aria-pressed={status === s}
                onClick={() => setStatus(status === s ? '' : s)}>
                <span className={STATUS_CLASS[s]}>{t(STATUS_LABEL[s])}</span>
                <strong className="num">{counts[s]}</strong>
              </button>
            ))}
          </div>
        )}

        <section className="panel">
          <form className="filters audit-filters no-print" role="search" onSubmit={search}>
            <label>
              <span>{t('outbox.f.status')}</span>
              <select value={status} onChange={(e) => setStatus(e.target.value as EmailStatus | '')}>
                <option value="">{t('outbox.f.all')}</option>
                {EMAIL_STATUSES.map((s) => <option key={s} value={s}>{t(STATUS_LABEL[s])}</option>)}
              </select>
            </label>
            <label>
              <span>{t('outbox.f.kind')}</span>
              <select value={kind} onChange={(e) => setKind(e.target.value)}>
                <option value="">{t('outbox.f.all')}</option>
                {(list?.kinds ?? []).map((k) => <option key={k} value={k}>{kindName(k)}</option>)}
              </select>
            </label>
            <label>
              <span>{t('outbox.f.search')}</span>
              <input type="search" dir="auto" value={typed} maxLength={200} placeholder={t('outbox.f.searchHint')} onChange={(e) => setTyped(e.target.value)} />
            </label>
            <div className="outbox-search-button">
              <button type="submit" className="button secondary"><Search size={15} aria-hidden="true" /> {t('outbox.f.find')}</button>
            </div>
          </form>
          <p className="muted no-print">{t('outbox.intro')}</p>
          {list && list.emails.length > 0 && (
            <p className="print-only muted">
              {[
                t('lst.printAsOf', { date: localToday(new Date()) }),
                status ? `${t('outbox.f.status')}: ${t(STATUS_LABEL[status])}` : null,
                kind ? `${t('outbox.f.kind')}: ${kindName(kind)}` : null,
                q ? `${t('outbox.f.search')}: ${q}` : null,
                list.more ? t('outbox.printSomeCount', { count: String(list.emails.length) }) : t('lst.printCount', { count: String(list.emails.length) }),
              ].filter(Boolean).join(' · ')}
            </p>
          )}

          {list === null && !error && <p className="muted">{t('outbox.loading')}</p>}
          {list?.emails.length === 0 && (
            <EmptyState icon={Mail} title={status || kind || q ? t('outbox.noneFound') : t('outbox.none')}>
              {status || kind || q ? t('outbox.noneFoundBody') : t('outbox.noneBody')}
            </EmptyState>
          )}
          {list && list.emails.length > 0 && (
            <div className="table-wrap">
              <table className="outbox-table">
                <thead>
                  <tr>
                    <th>{t('outbox.col.when')}</th><th>{t('outbox.col.kind')}</th><th>{t('outbox.col.to')}</th>
                    <th>{t('outbox.col.subject')}</th><th>{t('outbox.col.status')}</th><th>{t('outbox.col.by')}</th>
                    <th className="no-print" aria-label={t('outbox.col.actions')} />
                  </tr>
                </thead>
                <tbody>
                  {list.emails.map((email) => (
                    <tr key={email.id}>
                      <td className="nowrap">{when(email.createdAt)}</td>
                      <td>{kindName(email.kind)}</td>
                      <td><bdi dir="ltr">{email.to}</bdi></td>
                      <td><bdi>{email.subject}</bdi></td>
                      <td>
                        <span className={STATUS_CLASS[email.status]}>{t(STATUS_LABEL[email.status])}</span>
                        {email.status === 'SENT' && email.sentAt && <span className="muted small"> {when(email.sentAt)}</span>}
                        {email.status === 'PENDING' && email.attempts > 0 && email.nextAttemptAt && (
                          <span className="muted small"> {t('outbox.nextTry', { count: email.attempts, when: when(email.nextAttemptAt) })}</span>
                        )}
                        {email.status === 'FAILED' && <span className="muted small"> {t('outbox.attempts', { count: email.attempts })}</span>}
                        {email.lastError && email.status !== 'SENT' && <span className={email.status === 'CANCELLED' ? 'outbox-error muted' : 'outbox-error'}><bdi dir="ltr">{email.lastError}</bdi></span>}
                      </td>
                      <td><bdi>{email.user.name}</bdi></td>
                      <td className="nowrap no-print">
                        {mayRetry && email.retriable && (
                          <button type="button" className="link-button" disabled={busy} onClick={() => void retry(email)}>
                            <RotateCcw size={14} aria-hidden="true" /> {t('outbox.retry')}
                          </button>
                        )}
                        {email.status === 'FAILED' && !email.retriable && <span className="muted small">{t('outbox.askAgain')}</span>}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          {list?.more && (
            <div className="actions no-print">
              <button type="button" className="button secondary" disabled={busy} onClick={() => void more()}>{t('outbox.more')}</button>
            </div>
          )}
        </section>
      </main>
    </div>
  );
}
