'use client';

import { ArrowLeft, LoaderCircle, MailCheck, Send } from 'lucide-react';
import { FormEvent, useState } from 'react';
import { AuthFrame } from '../../components/AuthFrame';
import { useLocale } from '../../components/LocaleProvider';
import { askForResetLink, type LinkRequestOutcome } from '../../lib/password-reset';

/** "Forgot your password?": asks for a link by email. The answer is the same whether or not the address has an account. */
export default function ForgotPasswordPage() {
  const { t } = useLocale();
  const [email, setEmail] = useState('');
  const [busy, setBusy] = useState(false);
  const [outcome, setOutcome] = useState<LinkRequestOutcome | null>(null);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    // From the field itself: text typed before the page finished loading is not in the state.
    const typed = String(new globalThis.FormData(event.currentTarget).get('email') ?? '');
    setEmail(typed);
    setBusy(true);
    setOutcome(null);
    setOutcome(await askForResetLink(typed));
    setBusy(false);
  }

  return (
    <AuthFrame>
      <h1>{t('reset.forgotTitle')}</h1>
      {outcome === 'sent' ? (
        <>
          <p className="success" role="status"><MailCheck size={18} aria-hidden="true" /> {t('reset.sent', { email: email.trim() })}</p>
          <p className="muted">{t('reset.sentHint')}</p>
        </>
      ) : (
        <>
          <p className="lead">{t('reset.forgotLead')}</p>
          {outcome === 'too-many' && <p className="error" role="alert">{t('reset.tooMany')}</p>}
          {outcome === 'failed' && <p className="error" role="alert">{t('reset.askFailed')}</p>}
          {/* method=post: a submit before the page has loaded must not put the password in the address. */}
          <form className="form single" method="post" onSubmit={submit}>
            <div className="field">
              <label htmlFor="fp-email">{t('signIn.email')}</label>
              <input id="fp-email" name="email" type="email" autoComplete="username" required autoFocus placeholder="you@company.com" value={email}
                onChange={(e) => setEmail(e.target.value)} />
            </div>
            <button className="button block" type="submit" disabled={busy}>
              {busy
                ? <><LoaderCircle size={18} className="spin" aria-hidden="true" /> {t('reset.sending')}</>
                : <><Send size={18} aria-hidden="true" className="flip-rtl" /> {t('reset.send')}</>}
            </button>
          </form>
        </>
      )}
      <a className="back-link" href="/sign-in"><ArrowLeft size={16} aria-hidden="true" className="flip-rtl" /> {t('reset.backToSignIn')}</a>
    </AuthFrame>
  );
}
