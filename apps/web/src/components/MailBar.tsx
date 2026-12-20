'use client';

import { Mail } from 'lucide-react';
import { useState } from 'react';
import { useLocale } from './LocaleProvider';
import { errorText } from '../lib/api-error';
import type { MessageKey } from '../lib/i18n';
import type { InvoiceEmail } from '../lib/ar-ap';
import { emailStatusKey } from '../lib/payment-reminders';

/** Whether a document can be emailed now (see invoiceEmailState / receiptEmailState). */
export type MailState = 'draft' | 'noAddress' | 'pending' | 'ready';

/**
 * The bar above a printable customer document (invoice, receipt) that emails it to
 * the customer in English or Arabic, and says when it was last emailed and how
 * that email stands. Not printed.
 */
export function MailBar({ state, address, last, send, words }: {
  state: MailState;
  /** The customer's address now. */
  address: string | null;
  /** The document's latest email. */
  last: InvoiceEmail | null | undefined;
  /** Sends it; resolves to the email as recorded. */
  send: (language: 'en' | 'ar') => Promise<InvoiceEmail>;
  words: { queued: MessageKey; failed: MessageKey; noAddress: MessageKey; draft?: MessageKey };
}) {
  const { locale, t } = useLocale();
  const [language, setLanguage] = useState<'en' | 'ar' | null>(null);
  const [mailing, setMailing] = useState(false);
  const [message, setMessage] = useState<{ text: string; ok: boolean } | null>(null);

  async function sendNow() {
    setMailing(true);
    setMessage(null);
    try {
      const email = await send(language ?? locale);
      setMessage({ ok: true, text: t(words.queued, { email: email.to }) });
    } catch (e) {
      setMessage({ ok: false, text: errorText(e, t, t(words.failed)) });
    } finally {
      setMailing(false);
    }
  }

  return (
    <div className="print-toolbar no-print mail-bar">
      {state === 'ready' && (
        <>
          <label className="check-label" htmlFor="doc-mail-language">{t('print.mail.language')}</label>
          <select id="doc-mail-language" value={language ?? locale} onChange={(e) => setLanguage(e.target.value as 'en' | 'ar')}>
            <option value="en">English</option>
            <option value="ar">العربية</option>
          </select>
          <button className="button secondary" type="button" disabled={mailing} onClick={() => void sendNow()}>
            <Mail size={16} aria-hidden="true" /> {t(last ? 'print.mail.sendAgain' : 'print.mail.send', { email: address ?? '' })}
          </button>
        </>
      )}
      {state === 'noAddress' && <p className="muted">{t(words.noAddress)}</p>}
      {state === 'draft' && words.draft && <p className="muted">{t(words.draft)}</p>}
      {last && (
        <p className="muted" role="status">
          {t('print.mail.state', { email: last.to, date: last.at.slice(0, 10), name: last.by.name, status: t(emailStatusKey(last.status)) })}
        </p>
      )}
      {message && <p className={message.ok ? 'success' : 'error'} role={message.ok ? 'status' : 'alert'}>{message.text}</p>}
    </div>
  );
}
