'use client';

import { FormEvent, useEffect, useState } from 'react';
import { ChangePasswordForm } from '../../components/ChangePasswordForm';
import { useSession } from '../../components/SessionProvider';
import {
  SignInError, afterSignIn, changePasswordAndSignIn, listCompanies, listEntities, signIn, switchCompany, userName, withCompanyName,
  type Company, type Entity,
} from '../../lib/session';
import { endedMessage } from '../../lib/session-ended';

const message = (e: unknown, fallback: string) => (e instanceof Error ? e.message : fallback);

/**
 * Sign in, choose a new password if an administrator reset it, then choose the
 * company (when the user belongs to more than one) and the legal entity the
 * screens work on. Also where "Switch entity" and "Switch company" lead.
 */
export default function SignInPage() {
  const { ready, session, setSession, signOut } = useSession();
  const [form, setForm] = useState({ email: '', password: '', mfaCode: '' });
  const [mfaRequired, setMfaRequired] = useState(false);
  const [entities, setEntities] = useState<Entity[] | null>(null);
  const [companies, setCompanies] = useState<Company[] | null>(null);
  // The user picked a company on this page: an only entity there may be chosen for them.
  const [companyChosen, setCompanyChosen] = useState(false);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState('');
  // Why the user was signed out, when the API ended their session (?ended=...).
  const [ended, setEnded] = useState<string | null>(null);
  useEffect(() => { setEnded(endedMessage(globalThis.location.search)); }, []);
  // The temporary password just typed, so the change form need not ask for it again. Never stored.
  const [typedPassword, setTypedPassword] = useState<string | null>(null);

  const mustChange = Boolean(session?.user?.passwordChangeRequired);
  const signedIn = Boolean(session?.user) && !mustChange;
  const token = session?.accessToken ?? '';

  // Signed in: load the companies and the entities to choose from (again after switching company).
  useEffect(() => {
    if (!signedIn || !token) return;
    let current = true;
    setEntities(null);
    setCompanies(null);
    // Without the list there is just no company choice; the entities still load.
    listCompanies(token).then(
      (loaded) => { if (current) setCompanies(loaded); },
      () => { if (current) setCompanies([]); },
    );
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
      const outcome = await changePasswordAndSignIn(session, currentPassword, newPassword);
      setTypedPassword(null);
      setSession(outcome.session);
      if (outcome.session) {
        setNotice('Your password was changed.');
      } else {
        setForm({ email, password: '', mfaCode: '' });
        setNotice('Your password was changed. Sign in with your new password.');
      }
    } catch (e) {
      setError(message(e, 'Unable to change the password'));
    } finally {
      setBusy(false);
    }
  }

  // Keep the company's name on the session for the menu (only when there are several).
  useEffect(() => {
    if (!session || !companies) return;
    const named = withCompanyName(session, companies);
    if (named !== session) setSession(named);
  }, [session, companies, setSession]);

  async function chooseCompany(company: Company) {
    if (!session || company.current) return;
    setBusy(true);
    setError('');
    try {
      const next = await switchCompany(session, company);
      setCompanyChosen(true);
      setSession(next);
    } catch (e) {
      setError(message(e, 'Unable to switch company'));
    } finally {
      setBusy(false);
    }
  }

  function choose(entity: Entity) {
    if (!session) return;
    setSession({ ...session, entityId: entity.id, entityName: entity.name });
    proceed();
  }

  // One entity: nothing to choose, unless the company is still to be chosen.
  const companyToChoose = companies !== null && companies.length > 1 && !companyChosen;
  useEffect(() => {
    if (companies === null || companyToChoose) return;
    if (entities?.length === 1 && session && !session.entityId) choose(entities[0]!);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [entities, companies, companyToChoose]);

  return (
    <main className="sign-in">
      <section className="panel">
        <h1>Impact ERP</h1>
        {ended && !session?.user && <p className="warning-text" role="status">{ended}</p>}
        {error && <p className="error" role="alert">{error}</p>}
        {notice && <p className="success" role="status">{notice}</p>}

        {ready && mustChange && session?.user && (
          <ChangePasswordForm email={session.user.email} knownCurrent={typedPassword} busy={busy} title="Choose a new password"
            intro={<>An administrator reset the password of <strong>{session.user.email}</strong>. Choose your own to continue; nobody else will know it.</>}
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
            {companies && companies.length > 1 && (
              <>
                <h2>Company</h2>
                <ul className="entity-list">
                  {companies.map((company) => (
                    <li key={company.id}>
                      <button type="button" className={company.current ? 'button' : 'button secondary'} disabled={busy}
                        aria-pressed={company.current} onClick={() => void chooseCompany(company)}>
                        {company.name}
                      </button>
                      {company.current && <span className="muted">Signed in to this company</span>}
                    </li>
                  ))}
                </ul>
              </>
            )}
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
