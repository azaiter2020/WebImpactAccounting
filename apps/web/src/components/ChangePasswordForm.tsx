'use client';

import { useState, type ReactNode } from 'react';
import { MIN_PASSWORD_LENGTH, newPasswordProblem } from '../lib/session';

/** New password twice (and the current one unless already known), checked before it is sent. */
export function ChangePasswordForm({ email, knownCurrent, busy, title, intro, currentLabel = 'Temporary password', cancelLabel = 'Sign out', onSubmit, onCancel }: {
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
  const [current, setCurrent] = useState('');
  const [next, setNext] = useState('');
  const [confirm, setConfirm] = useState('');
  const currentPassword = knownCurrent ?? current;
  const problem = newPasswordProblem(knownCurrent === null ? current : currentPassword, next, confirm);
  const show = next.length > 0 && confirm.length > 0;

  return (
    <form className="form single" onSubmit={(e) => { e.preventDefault(); if (!problem) onSubmit(currentPassword, next); }}>
      <h2>{title}</h2>
      <p className="muted">{intro}</p>
      {/* Lets password managers file the new password under the right account. */}
      <input type="email" autoComplete="username" value={email} readOnly hidden />
      {knownCurrent === null && (
        <div className="field">
          <label htmlFor="cp-current">{currentLabel}</label>
          <input id="cp-current" type="password" autoComplete="current-password" required value={current} onChange={(e) => setCurrent(e.target.value)} />
        </div>
      )}
      <div className="field">
        <label htmlFor="cp-new">New password</label>
        <input id="cp-new" type="password" autoComplete="new-password" required minLength={MIN_PASSWORD_LENGTH} autoFocus value={next}
          placeholder={`At least ${MIN_PASSWORD_LENGTH} characters`} onChange={(e) => setNext(e.target.value)} />
      </div>
      <div className="field">
        <label htmlFor="cp-confirm">New password again</label>
        <input id="cp-confirm" type="password" autoComplete="new-password" required value={confirm} onChange={(e) => setConfirm(e.target.value)} />
      </div>
      {show && problem && <p className="warning-text" aria-live="polite">{problem}</p>}
      <div className="actions">
        <button className="button" type="submit" disabled={busy || Boolean(problem)}>Change password</button>
        <button className="button secondary" type="button" onClick={onCancel}>{cancelLabel}</button>
      </div>
    </form>
  );
}
