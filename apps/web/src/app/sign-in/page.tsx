'use client';

import { FormEvent, useEffect, useState } from 'react';
import { useSession } from '../../components/SessionProvider';
import { SignInError, afterSignIn, listEntities, signIn, userName, type Entity } from '../../lib/session';

const message = (e: unknown, fallback: string) => (e instanceof Error ? e.message : fallback);

/** Sign in, then choose the legal entity the screens work on. Also where "Switch entity" leads. */
export default function SignInPage() {
  const { ready, session, setSession, signOut } = useSession();
  const [form, setForm] = useState({ email: '', password: '', mfaCode: '' });
  const [mfaRequired, setMfaRequired] = useState(false);
  const [entities, setEntities] = useState<Entity[] | null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  const signedIn = Boolean(session?.user);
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
      setForm({ email: '', password: '', mfaCode: '' });
      setMfaRequired(false);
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

        {ready && !signedIn && (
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
