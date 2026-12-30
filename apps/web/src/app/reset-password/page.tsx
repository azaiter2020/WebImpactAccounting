'use client';

import { ArrowLeft, ArrowRight, CircleCheck, LoaderCircle } from 'lucide-react';
import { FormEvent, useEffect, useState } from 'react';
import { AuthFrame } from '../../components/AuthFrame';
import { useLocale } from '../../components/LocaleProvider';
import { chooseNewPassword, tokenFromHash, welcomeFromHash, type ResetOutcome } from '../../lib/password-reset';
import { MIN_PASSWORD_LENGTH, newPasswordProblem } from '../../lib/session';

/**
 * The page a reset email links to (/reset-password#token=...): choose a new password.
 * The token is taken from the address bar at once, so it stays out of the history.
 */
export default function ResetPasswordPage() {
  const { locale, t } = useLocale();
  // undefined until the address has been read; null when it holds no token.
  const [token, setToken] = useState<string | null | undefined>(undefined);
  const [next, setNext] = useState('');
  const [confirm, setConfirm] = useState('');
  const [busy, setBusy] = useState(false);
  const [outcome, setOutcome] = useState<ResetOutcome | null>(null);
  // An invitation link: a newcomer choosing their first password.
  const [welcome, setWelcome] = useState(false);

  useEffect(() => {
    const location = globalThis.location;
    const found = tokenFromHash(location.hash);
    // Keep a token already taken: the address bar no longer has it when this runs again.
    setToken((taken) => taken ?? found);
    if (welcomeFromHash(location.hash)) setWelcome(true);
    if (location.hash) globalThis.history.replaceState(null, '', location.pathname);
  }, []);

  const problem = newPasswordProblem(null, next, confirm, locale);
  const showProblem = next.length > 0 && confirm.length > 0 && problem;

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!token || problem) return;
    setBusy(true);
    setOutcome(null);
    const result = await chooseNewPassword(token, next);
    setOutcome(result);
    if (result === 'done') { setNext(''); setConfirm(''); }
    setBusy(false);
  }

  const linkUnusable = token === null || outcome === 'invalid';

  return (
    <AuthFrame>
      <h1>{t(welcome ? 'reset.welcomeTitle' : 'reset.chooseTitle')}</h1>
      {token === undefined && <p className="muted"><LoaderCircle size={16} className="spin" aria-hidden="true" /> {t('signIn.loading')}</p>}

      {outcome === 'done' && (
        <>
          <p className="success" role="status"><CircleCheck size={18} aria-hidden="true" /> {t('reset.done')}</p>
          <a className="button block" href="/sign-in">{t('signIn.submit')} <ArrowRight size={18} aria-hidden="true" className="flip-rtl" /></a>
        </>
      )}

      {linkUnusable && (
        <>
          <p className="error" role="alert">{t('reset.invalid')}</p>
          <a className="button block" href="/forgot-password">{t('reset.askAgain')}</a>
        </>
      )}

      {token && outcome !== 'done' && outcome !== 'invalid' && (
        <>
          <p className="lead">{t(welcome ? 'reset.welcomeLead' : 'reset.chooseLead')}</p>
          {outcome === 'too-many' && <p className="error" role="alert">{t('reset.tooMany')}</p>}
          {outcome === 'failed' && <p className="error" role="alert">{t('reset.failed')}</p>}
          {(outcome === 'password_from_email' || outcome === 'password_common_word' || outcome === 'password_pattern') && <p className="error" role="alert">{t(`err.${outcome}`)}</p>}
          {/* method=post: a submit before the page has loaded must not put the password in the address. */}
          <form className="form single" method="post" onSubmit={submit}>
            <div className="field">
              <label htmlFor="rp-new">{t('pw.new')}</label>
              <input id="rp-new" type="password" autoComplete="new-password" required minLength={MIN_PASSWORD_LENGTH} autoFocus value={next}
                placeholder={t('pw.atLeast', { n: MIN_PASSWORD_LENGTH })} onChange={(e) => setNext(e.target.value)} />
            </div>
            <div className="field">
              <label htmlFor="rp-confirm">{t('pw.again')}</label>
              <input id="rp-confirm" type="password" autoComplete="new-password" required value={confirm}
                onChange={(e) => setConfirm(e.target.value)} aria-describedby={showProblem ? 'rp-problem' : undefined} />
              {showProblem && <p id="rp-problem" className="warning-text" aria-live="polite">{problem?.text}</p>}
            </div>
            <button className="button block" type="submit" disabled={busy || Boolean(problem)}>
              {busy ? <><LoaderCircle size={18} className="spin" aria-hidden="true" /> {t('reset.saving')}</> : t('reset.save')}
            </button>
          </form>
        </>
      )}
      <a className="back-link" href="/sign-in"><ArrowLeft size={16} aria-hidden="true" className="flip-rtl" /> {t('reset.backToSignIn')}</a>
    </AuthFrame>
  );
}
