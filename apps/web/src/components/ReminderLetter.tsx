'use client';

import { ArrowLeft, Mail, Printer } from 'lucide-react';
import Link from 'next/link';
import { useEffect, useState } from 'react';
import { useLocale } from './LocaleProvider';
import { useSession } from './SessionProvider';
import { errorText } from '../lib/api-error';
import { formatAmount } from '../lib/amounts';
import { loadSeller, type PrintSeller } from '../lib/invoice-print';
import { can } from '../lib/access';
import { emailReminder, emailState, emailStatusKey, getReminder, letterKey, levelKey, readReminderId, type Reminder } from '../lib/payment-reminders';

/** A recorded payment reminder as a letter: print it, or save it as a PDF from the print dialog. */
export function ReminderLetter() {
  const { token, entityId, access } = useSession();
  const { locale, t } = useLocale();
  const [id, setId] = useState<string | null | undefined>(undefined);
  const [reminder, setReminder] = useState<Reminder | null>(null);
  const [seller, setSeller] = useState<PrintSeller | null>(null);
  const [error, setError] = useState('');
  const [language, setLanguage] = useState<'en' | 'ar' | null>(null);
  const [mailing, setMailing] = useState(false);
  const [mailMessage, setMailMessage] = useState<{ text: string; ok: boolean } | null>(null);
  const maySend = can(access, 'sendReminders');

  async function sendEmail(r: Reminder) {
    if (!token || !entityId) return;
    setMailing(true);
    setMailMessage(null);
    try {
      const updated = await emailReminder(token, entityId, r.id, language ?? locale);
      setReminder(updated);
      setMailMessage({ ok: true, text: t('rem.mail.queued', { email: updated.email?.to ?? '' }) });
    } catch (e) {
      setMailMessage({ ok: false, text: errorText(e, t, t('rem.mail.failedSend')) });
    } finally {
      setMailing(false);
    }
  }

  useEffect(() => { setId(readReminderId(globalThis.location.search)); }, []);

  useEffect(() => {
    if (!token || !entityId || !id) return;
    let current = true;
    getReminder(token, entityId, id).then((r) => { if (current) setReminder(r); }, (e: unknown) => { if (current) setError(errorText(e, t, t('rem.loadFailed'))); });
    loadSeller(token, entityId).then(({ seller: s }) => { if (current) setSeller(s); }, () => {});
    return () => { current = false; };
  }, [token, entityId, id, t]);

  const customerName = reminder ? (locale === 'ar' && reminder.customer.nameAr ? reminder.customer.nameAr : reminder.customer.name) : '';
  const heading = reminder ? `${t(levelKey(reminder.level))} ${customerName} ${reminder.date}` : null;
  useEffect(() => { if (heading) globalThis.document.title = heading; }, [heading]);
  const money = (value: string, currency: string) => <bdi dir="ltr">{formatAmount(value)} {currency}</bdi>;
  const sellerName = seller?.legalName || seller?.name || '';

  return (
    <main className="print-page">
      <div className="print-toolbar no-print">
        <Link className="button secondary" href="/ar/reminders"><ArrowLeft size={16} aria-hidden="true" className="flip-rtl" /> {t('rem.back')}</Link>
        <button className="button" type="button" disabled={!reminder} onClick={() => globalThis.print()}>
          <Printer size={16} aria-hidden="true" /> {t('print.print')}
        </button>
      </div>

      {reminder && maySend && (
        <div className="print-toolbar no-print mail-bar">
          {emailState(reminder) === 'ready' && (
            <>
              <label className="check-label" htmlFor="rem-mail-language">{t('rem.mail.language')}</label>
              <select id="rem-mail-language" value={language ?? locale} onChange={(e) => setLanguage(e.target.value as 'en' | 'ar')}>
                <option value="en">English</option>
                <option value="ar">العربية</option>
              </select>
              <button className="button secondary" type="button" disabled={mailing} onClick={() => void sendEmail(reminder)}>
                <Mail size={16} aria-hidden="true" /> {t('rem.mail.send', { email: reminder.customer.email ?? '' })}
              </button>
            </>
          )}
          {emailState(reminder) === 'noAddress' && <p className="muted">{t('rem.mail.noAddress')}</p>}
          {reminder.email && (
            <p className="muted" role="status">
              {t('rem.mail.state', { email: reminder.email.to, date: reminder.email.at.slice(0, 10), name: reminder.email.by.name, status: t(emailStatusKey(reminder.email.status)) })}
            </p>
          )}
          {mailMessage && <p className={mailMessage.ok ? 'success' : 'error'} role={mailMessage.ok ? 'status' : 'alert'}>{mailMessage.text}</p>}
        </div>
      )}

      {id === null && <p className="muted">{t('rem.noReminder')}</p>}
      {error && <p className="error" role="alert">{error}</p>}
      {id && !reminder && !error && <p className="muted" role="status">{t('rem.loading')}</p>}

      {reminder && (
        <article className="invoice-sheet" aria-label={heading ?? undefined}>
          <header className="invoice-head">
            <div>
              <div className="invoice-seller">{sellerName}</div>
              {seller?.taxId && <div className="invoice-muted">{t('print.taxId', { value: seller.taxId })}</div>}
            </div>
            <h1 className="invoice-title">{t(levelKey(reminder.level))}</h1>
          </header>

          <section className="invoice-parties">
            <div>
              <div className="invoice-label">{t('rem.to')}</div>
              <div className="invoice-buyer">{customerName}</div>
              {reminder.customer.email && <div className="invoice-muted"><bdi>{reminder.customer.email}</bdi></div>}
              {reminder.customer.phone && <div className="invoice-muted"><bdi>{reminder.customer.phone}</bdi></div>}
            </div>
            <dl className="invoice-facts">
              <dt>{t('rem.col.date')}</dt><dd><bdi>{reminder.date}</bdi></dd>
              <dt>{t('stmt.account')}</dt><dd><bdi>{reminder.customer.code}</bdi></dd>
            </dl>
          </section>

          <p className="letter-text">{t('rem.dear', { name: customerName })}</p>
          <p className="letter-text">{t(letterKey(reminder.level))}</p>

          <table className="invoice-lines">
            <thead>
              <tr>
                <th>{t('rem.col.invoice')}</th><th>{t('rem.col.invoiceDate')}</th><th>{t('rem.col.due')}</th>
                <th className="number">{t('rem.col.daysLate')}</th><th className="number">{t('rem.col.open')}</th>
              </tr>
            </thead>
            <tbody>
              {reminder.invoices.map((i) => (
                <tr key={i.invoiceId}>
                  <td><bdi>{i.invoiceNumber}</bdi></td>
                  <td><bdi>{i.invoiceDate}</bdi></td>
                  <td><bdi>{i.dueDate}</bdi></td>
                  <td className="number">{i.daysOverdue}</td>
                  <td className="number">{money(i.open, i.currency)}</td>
                </tr>
              ))}
              {reminder.totals.map((x) => (
                <tr key={x.currency} className="statement-closing">
                  <td colSpan={4}>{t('rem.totalDue')}</td>
                  <td className="number"><strong>{money(x.amount, x.currency)}</strong></td>
                </tr>
              ))}
            </tbody>
          </table>

          <p className="letter-text">{t('rem.alreadyPaid')}</p>
          <p className="letter-text">{t('rem.signOff')}<br />{sellerName}</p>
        </article>
      )}
    </main>
  );
}
