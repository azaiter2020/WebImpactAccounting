'use client';

import { BellRing, Printer } from 'lucide-react';
import Link from 'next/link';
import { useCallback, useEffect, useState } from 'react';
import { EmptyState } from './EmptyState';
import { useLocale } from './LocaleProvider';
import { PageHeader } from './PageHeader';
import { Sidebar } from './Sidebar';
import { useSession } from './SessionProvider';
import { SessionNotice } from './SessionNotice';
import { errorText } from '../lib/api-error';
import { can, canOpen } from '../lib/access';
import { formatAmount } from '../lib/amounts';
import { localToday } from '../lib/periods';
import { statementHref } from '../lib/statements';
import {
  emailStatusKey, getDueReminders, levelKey, listReminders, parseMinDays, recordReminder, reminderPrintHref,
  type CurrencyTotal, type DueList, type Reminder,
} from '../lib/payment-reminders';
import { useLatest } from '../lib/use-loads';

const LEVEL_TONE = ['tone-neutral', 'tone-info', 'tone-warning', 'tone-danger'];

/** Customers with invoices past due: record a reminder (first, second, final notice) and print the letter. */
export function PaymentRemindersScreen() {
  const { token, entityId, access } = useSession();
  const { locale, t } = useLocale();
  const maySend = can(access, 'sendReminders');
  const [asOf, setAsOf] = useState(() => localToday(new Date()));
  const [minDaysText, setMinDaysText] = useState('1');
  const [due, setDue] = useState<DueList | null>(null);
  const [history, setHistory] = useState<Reminder[] | null>(null);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [busy, setBusy] = useState<string | null>(null);
  const minDays = parseMinDays(minDaysText);

  const begin = useLatest();
  const load = useCallback(async () => {
    if (!entityId || minDays === null || !asOf) return;
    const latest = begin();
    const [list, recorded] = await Promise.all([getDueReminders(token, entityId, asOf, minDays), listReminders(token, entityId)]);
    if (!latest()) return;
    setDue(list);
    setHistory(recorded);
  }, [token, entityId, asOf, minDays, begin]);

  useEffect(() => {
    if (!entityId || !canOpen('/ar/reminders', access)) return;
    setError('');
    load().catch((e: unknown) => setError(errorText(e, t, t('rem.loadFailed'))));
  }, [entityId, access, load, t]);

  async function record(customerId: string, code: string) {
    if (minDays === null) return;
    setBusy(customerId);
    setError('');
    setNotice('');
    try {
      const reminder = await recordReminder(token, entityId, customerId, asOf, minDays);
      setNotice(t('rem.recorded', { level: t(levelKey(reminder.level)), code }));
      await load();
      globalThis.open(reminderPrintHref(reminder.id), '_blank', 'noopener');
    } catch (e) {
      setError(errorText(e, t, t('rem.recordFailed')));
    } finally {
      setBusy(null);
    }
  }

  const name = (c: { name: string; nameAr: string | null }) => (locale === 'ar' && c.nameAr ? c.nameAr : c.name);
  const totals = (list: CurrencyTotal[]) => list.map((x) => `${formatAmount(x.amount)} ${x.currency}`).join(' · ');
  const level = (n: number) => <span className={`state ${LEVEL_TONE[Math.min(n, 3)]}`}>{t(levelKey(n))}</span>;

  if (!canOpen('/ar/reminders', access)) {
    return (
      <div className="shell">
        <Sidebar active="ar-reminders" />
        <main className="main"><PageHeader screen="ar-reminders" title="Payment reminders" /></main>
      </div>
    );
  }

  return (
    <div className="shell">
      <Sidebar active="ar-reminders" />
      <main className="main">
        <PageHeader screen="ar-reminders" title="Payment reminders" actions={<Link className="button secondary" href="/ar/ageing">{t('rem.ageing')}</Link>} />
        <SessionNotice />
        {error && <p className="error" role="alert">{error}</p>}
        {notice && <p className="success" role="status">{notice}</p>}

        <section className="panel">
          <div className="panel-head">
            <h2>{t('rem.dueTitle')} {due && <span className="tab-count">{due.customers.length}</span>}</h2>
            <form className="inline-form" onSubmit={(e) => e.preventDefault()}>
              <label htmlFor="rem-as-of">{t('rem.asOf')}</label>
              <input id="rem-as-of" type="date" value={asOf} onChange={(e) => setAsOf(e.target.value)} />
              <label htmlFor="rem-days">{t('rem.minDays')}</label>
              <input id="rem-days" className="number narrow" inputMode="numeric" value={minDaysText} onChange={(e) => setMinDaysText(e.target.value)} />
            </form>
          </div>
          {minDays === null && <p className="error" role="alert">{t('rem.daysProblem')}</p>}
          <p className="muted">{t('rem.intro')}</p>
          {!due && !error && <p className="empty">{t('rem.loading')}</p>}
          {due && due.customers.length === 0 && (
            <EmptyState icon={BellRing} title={t('rem.noneTitle')}>{t('rem.noneBody', { date: due.asOf, days: due.minDays })}</EmptyState>
          )}
          {due && due.customers.length > 0 && (
            <div className="table-wrap">
              <table>
                <thead>
                  <tr>
                    <th>{t('rem.col.customer')}</th><th className="number">{t('rem.col.invoices')}</th><th className="number">{t('rem.col.overdue')}</th>
                    <th className="number">{t('rem.col.oldest')}</th><th>{t('rem.col.last')}</th><th>{t('rem.col.next')}</th><th aria-label={t('rem.col.actions')} />
                  </tr>
                </thead>
                <tbody>
                  {due.customers.map((c) => (
                    <tr key={c.customer.id}>
                      <td>
                        <bdi>{c.customer.code}</bdi> {name(c.customer)}
                        {c.customer.email && <div className="muted"><bdi>{c.customer.email}</bdi></div>}
                      </td>
                      <td className="number">{c.invoices.length}</td>
                      <td className="number nowrap"><bdi dir="ltr">{totals(c.totals)}</bdi></td>
                      <td className="number nowrap">{t('rem.days', { days: c.oldestDays })}</td>
                      <td>{c.lastReminder ? <>{level(c.lastReminder.level)} <bdi>{c.lastReminder.date}</bdi></> : <span className="muted">{t('rem.never')}</span>}</td>
                      <td>{level(c.nextLevel)}</td>
                      <td className="row-actions">
                        {c.remindedOn ? (
                          <Link className="button secondary" href={reminderPrintHref(c.remindedOn)} target="_blank">
                            <Printer size={16} aria-hidden="true" /> {t('rem.printAgain')}
                          </Link>
                        ) : maySend && (
                          <button className="button" type="button" disabled={busy !== null || minDays === null}
                            onClick={() => void record(c.customer.id, c.customer.code)}>
                            <Printer size={16} aria-hidden="true" /> {t('rem.record')}
                          </button>
                        )}
                        <Link className="button secondary" href={statementHref('ar', c.customer.id)}>{t('rem.statement')}</Link>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          {!maySend && due && due.customers.length > 0 && <p className="muted">{t('rem.cannotSend')}</p>}
        </section>

        <section className="panel">
          <h2>{t('rem.historyTitle')} {history && <span className="tab-count">{history.length}</span>}</h2>
          {history && history.length === 0 && <p className="empty">{t('rem.noHistory')}</p>}
          {history && history.length > 0 && (
            <div className="table-wrap">
              <table>
                <thead>
                  <tr>
                    <th>{t('rem.col.date')}</th><th>{t('rem.col.customer')}</th><th>{t('rem.col.level')}</th>
                    <th className="number">{t('rem.col.overdue')}</th><th>{t('rem.col.by')}</th><th aria-label={t('rem.col.actions')} />
                  </tr>
                </thead>
                <tbody>
                  {history.map((r) => (
                    <tr key={r.id}>
                      <td className="nowrap"><bdi>{r.date}</bdi></td>
                      <td><bdi>{r.customer.code}</bdi> {name(r.customer)}</td>
                      <td>{level(r.level)}</td>
                      <td className="number nowrap"><bdi dir="ltr">{totals(r.totals)}</bdi></td>
                      <td>
                        {r.createdBy.name}
                        {r.email && <div><span className={r.email.status === 'FAILED' || r.email.status === 'CANCELLED' ? 'tag warn' : 'tag'}>{t('rem.mail.tag', { status: t(emailStatusKey(r.email.status)) })}</span></div>}
                      </td>
                      <td className="row-actions">
                        <Link className="button secondary" href={reminderPrintHref(r.id)} target="_blank"><Printer size={16} aria-hidden="true" /> {t('rem.print')}</Link>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>
      </main>
    </div>
  );
}
