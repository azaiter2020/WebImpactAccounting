'use client';

import { useState, type ReactNode } from 'react';
import { MIN_PASSWORD_LENGTH, newPasswordProblem } from '../lib/session';
import { useLocale } from './LocaleProvider';

/** New password twice (and the current one unless already known), checked before it is sent. */
export function ChangePasswordForm({ email, knownCurrent, busy, title, intro, currentLabel, cancelLabel, onSubmit, onCancel }: {
  email: string;
  title: string;
  intro: ReactNode;
  currentLabel?: string;
  cancelLabel?: string;
  /** The temporary password typed a moment ago, or null to ask for it. */
  knownCurrent: string | null;
  busy: boolean;
  onSubmit: (currentPassword: string, newPassword: string) => void;
  onCancel: () => void;
}) {
  const { locale, t } = useLocale();
  const [current, setCurrent] = useState('');
  const [next, setNext] = useState('');
  const [confirm, setConfirm] = useState('');
  const currentPassword = knownCurrent ?? current;
  const problem = newPasswordProblem(knownCurrent === null ? current : currentPassword, next, confirm, locale);
  const show = next.length > 0 && confirm.length > 0;
  const about = (field: string) => (show && problem?.field === field ? 'cp-problem' : undefined);

  return (
    <form className="form single" onSubmit={(e) => { e.preventDefault(); if (!problem) onSubmit(currentPassword, next); }}>
      <h2>{title}</h2>
      <p className="muted">{intro}</p>
      {/* Lets password managers file the new password under the right account. */}
      <input type="email" autoComplete="username" value={email} readOnly hidden />
      {knownCurrent === null && (
        <div className="field">
          <label htmlFor="cp-current">{currentLabel ?? t('pw.temporary')}</label>
          <input id="cp-current" type="password" autoComplete="current-password" required value={current} aria-describedby={about('current')} onChange={(e) => setCurrent(e.target.value)} />
        </div>
      )}
      <div className="field">
        <label htmlFor="cp-new">{t('pw.new')}</label>
        <input id="cp-new" type="password" autoComplete="new-password" required minLength={MIN_PASSWORD_LENGTH} autoFocus value={next}
          placeholder={t('pw.atLeast', { n: MIN_PASSWORD_LENGTH })} aria-describedby={about('new')} onChange={(e) => setNext(e.target.value)} />
      </div>
      <div className="field">
        <label htmlFor="cp-confirm">{t('pw.again')}</label>
        <input id="cp-confirm" type="password" autoComplete="new-password" required value={confirm} aria-describedby={about('confirm')} onChange={(e) => setConfirm(e.target.value)} />
      </div>
      {show && problem && <p id="cp-problem" className="warning-text" aria-live="polite">{problem.text}</p>}
      <div className="actions">
        <button className="button" type="submit" disabled={busy || Boolean(problem)}>{t('pw.change')}</button>
        <button className="button secondary" type="button" onClick={onCancel}>{cancelLabel ?? t('pw.signOut')}</button>
      </div>
    </form>
  );
}
