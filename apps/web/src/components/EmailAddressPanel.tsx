'use client';

import { MailCheck, MailWarning } from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import { errorText } from '../lib/api-error';
import { askForConfirmation, emailStatus } from '../lib/email-confirmation';
import { useLocale } from './LocaleProvider';

/**
 * Security › Email address: whether the signed-in user has confirmed the address
 * they sign in with (the one reset links, invitations and scheduled reports go to),
 * and a way to be sent a confirmation link.
 */
export function EmailAddressPanel({ token }: Readonly<{ token: string }>) {
  const { t } = useLocale();
  const [state, setState] = useState<{ email: string; emailVerified: boolean } | null>(null);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    try {
      setState(await emailStatus(token));
    } catch (e) {
      setError(errorText(e, t, t('email.loadErr')));
    }
  }, [token, t]);
  useEffect(() => { void load(); }, [load]);

  async function send() {
    setBusy(true);
    setError('');
    setNotice('');
    try {
      const hours = await askForConfirmation(token);
      setNotice(t('email.sent', { email: state?.email ?? '', hours }));
    } catch (e) {
      setError(errorText(e, t, t('email.sendErr')));
      await load();
    } finally {
      setBusy(false);
    }
  }

  if (!state && !error) return null;
  return (
    <section className="panel narrow-panel" aria-labelledby="sec-email">
      <h2 id="sec-email" className="mfa-state">
        {state?.emailVerified
          ? <><MailCheck size={20} aria-hidden="true" className="ok" /> {t('email.confirmed')}</>
          : <><MailWarning size={20} aria-hidden="true" /> {t('email.unconfirmed')}</>}
      </h2>
      {state && <p><bdi dir="ltr">{state.email}</bdi></p>}
      {error && <p className="error" role="alert">{error}</p>}
      {notice && <p className="success" role="status">{notice}</p>}
      {state && !state.emailVerified && (
        <>
          <p className="muted">{t('email.why')}</p>
          <button className="button secondary" type="button" disabled={busy} onClick={() => void send()}>{t('email.send')}</button>
        </>
      )}
    </section>
  );
}
