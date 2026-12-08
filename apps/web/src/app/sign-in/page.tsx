'use client';

import { FormEvent, useEffect, useState } from 'react';
import { useSession } from '../../components/SessionProvider';
import {
  MIN_PASSWORD_LENGTH, SignInError, afterSignIn, changePassword, listEntities, newPasswordProblem, signIn, userName, type Entity,
} from '../../lib/session';

const message = (e: unknown, fallback: string) => (e instanceof Error ? e.message : fallback);

/**
 * Sign in, choose a new password if an administrator reset it, then choose the
 * legal entity the screens work on. Also where "Switch entity" leads.
 */
export default function SignInPage() {
  const { ready, session, setSession, signOut } = useSession();
  const [form, setForm] = useState({ email: '', password: '', mfaCode: '' });
  const [mfaRequired, setMfaRequired] = useState(false);
  const [entities, setEntities] = useState<Entity[] | null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState('');
  // The temporary password just typed, so the change form need not ask for it again. Never stored.
  const [typedPassword, setTypedPassword] = useState<string | null>(null);

  const mustChange = Boolean(session?.user?.passwordChangeRequired);
  const signedIn = Boolean(session?.user) && !mustChange;
  const token = session?.accessToken ?? '';

  // Signed in: load the entities to choose from.
  useEffect(() => {
    if (!signedIn || !token) return;
    let current = true;
    listEntities(token).then(
      (loaded) => { if (current) setEntities(loaded); },
      (e: unknown) => { if (current) setError(message(e, 'Unable to load legal entities')); },
    );
    return () => { current = false; };
  }, [signedIn, token]);

  function proceed() {
    globalThis.location.assign(afterSignIn(new globalThis.URLSearchParams(globalThis.location.search).get('next')));
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setBusy(true);
    setError('');
    try {
      const next = await signIn({
        email: form.email.trim(), password: form.password, ...(mfaRequired && form.mfaCode ? { mfaCode: form.mfaCode.trim() } : {}),
      });
      setTypedPassword(next.user?.passwordChangeRequired ? form.password : null);
      setForm({ email: '', password: '', mfaCode: '' });
      setMfaRequired(false);
      setNotice('');
      setSession(next);
    } catch (e) {
      if (e instanceof SignInError && e.mfaRequired) {
        setMfaRequired(true);
        if (form.mfaCode) setError(e.message);
      } else {
        setError(message(e, 'Unable to sign in'));
      }
    } finally {
      setBusy(false);
    }
  }

  async function changeAndSignIn(currentPassword: string, newPassword: string) {
    if (!session?.user) return;
    const email = session.user.email;
    setBusy(true);
    setError('');
    try {
      await changePassword(session.accessToken, currentPassword, newPassword);
    } catch (e) {
      setError(message(e, 'Unable to change the password'));
      setBusy(false);
      return;
    }
    // The change ended every session: sign in again with the new password.
    setTypedPassword(null);
    try {
      setSession(await signIn({ email, password: newPassword }));
      setNotice('Your password was changed.');
    } catch {
      // E.g. an authenticator code is needed: sign in by hand.
      setSession(null);
      setForm({ email, password: '', mfaCode: '' });
      setNotice('Your password was changed. Sign in with your new password.');
    } finally {
      setBusy(false);
    }
  }

  function choose(entity: Entity) {
    if (!session) return;
    setSession({ ...session, entityId: entity.id, entityName: entity.name });
    proceed();
  }

  // One entity: nothing to choose.
  useEffect(() => {
    if (entities?.length === 1 && session && !session.entityId) choose(entities[0]!);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [entities]);

  return (
    <main className="sign-in">
      <section className="panel">
        <h1>Impact ERP</h1>
        {error && <p className="error" role="alert">{error}</p>}
        {notice && <p className="success" role="status">{notice}</p>}

        {ready && mustChange && session?.user && (
          <ChangePasswordForm email={session.user.email} knownCurrent={typedPassword} busy={busy}
            onSubmit={(current, next) => void changeAndSignIn(current, next)}
            onCancel={() => { setTypedPassword(null); void signOut(); }} />
        )}

        {ready && !signedIn && !mustChange && (
          <form className="form single" onSubmit={submit}>
            <div className="field">
              <label htmlFor="si-email">Email</label>
              <input id="si-email" type="email" autoComplete="username" required autoFocus value={form.email}
                onChange={(e) => setForm((f) => ({ ...f, email: e.target.value }))} />
            </div>
            <div className="field">
              <label htmlFor="si-password">Password</label>
              <input id="si-password" type="password" autoComplete="current-password" required value={form.password}
                onChange={(e) => setForm((f) => ({ ...f, password: e.target.value }))} />
            </div>
            {mfaRequired && (
              <div className="field">
                <label htmlFor="si-mfa">Authenticator code</label>
                <input id="si-mfa" inputMode="numeric" autoComplete="one-time-code" pattern="\d{6}" required autoFocus value={form.mfaCode}
                  onChange={(e) => setForm((f) => ({ ...f, mfaCode: e.target.value }))} />
              </div>
            )}
            <div className="actions">
              <button className="button" type="submit" disabled={busy}>Sign in</button>
            </div>
            {session && !session.user && (
              <p className="muted">Using the token from NEXT_PUBLIC_API_TOKEN until you sign in.</p>
            )}
          </form>
        )}

        {signedIn && session?.user && (
          <>
            <p>Signed in as <strong>{userName(session.user)}</strong> ({session.user.email}).</p>
            <h2>Choose a legal entity</h2>
            {!entities && !error && <p className="empty">Loading…</p>}
            {entities?.length === 0 && <p className="empty">This company has no active legal entity yet.</p>}
            {entities && entities.length > 0 && (
              <ul className="entity-list">
                {entities.map((entity) => (
                  <li key={entity.id}>
                    <button type="button" className={session.entityId === entity.id ? 'button' : 'button secondary'} onClick={() => choose(entity)}>
                      {entity.name}
                    </button>
                    <span className="muted">{entity.legalName} · {entity.baseCurrency}</span>
                  </li>
                ))}
              </ul>
            )}
            <div className="actions">
              {session.entityId && <button className="button secondary" type="button" onClick={proceed}>Continue with {session.entityName ?? 'the current entity'}</button>}
              <button className="button secondary" type="button" onClick={() => void signOut()}>Sign out</button>
            </div>
          </>
        )}
      </section>
    </main>
  );
}

function ChangePasswordForm({ email, knownCurrent, busy, onSubmit, onCancel }: {
  email: string;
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
      <h2>Choose a new password</h2>
      <p className="muted">
        An administrator reset the password of <strong>{email}</strong>. Choose your own to continue; nobody else will know it.
      </p>
      {/* Lets password managers file the new password under the right account. */}
      <input type="email" autoComplete="username" value={email} readOnly hidden />
      {knownCurrent === null && (
        <div className="field">
          <label htmlFor="cp-current">Temporary password</label>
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
        <button className="button secondary" type="button" onClick={onCancel}>Sign out</button>
      </div>
    </form>
  );
}
