'use client';

import {
  ArrowLeftRight, ArrowRight, BookOpen, Briefcase, Building2, Check, ChevronRight, Eye, EyeOff, LoaderCircle, Lock, ShieldCheck,
} from 'lucide-react';
import { FormEvent, useEffect, useState } from 'react';
import { ChangePasswordForm } from '../../components/ChangePasswordForm';
import { useSession } from '../../components/SessionProvider';
import {
  SignInError, afterSignIn, changePasswordAndSignIn, listCompanies, listEntities, signIn, switchCompany, userInitials, userName, withCompanyName,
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
  const [showPassword, setShowPassword] = useState(false);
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
    <main className="auth">
      <aside className="auth-aside" aria-hidden="true">
        <div className="brand">
          <span className="brand-mark">I</span>
          <span>Impact ERP<small>Finance &amp; accounting</small></span>
        </div>
        <div className="auth-pitch">
          <span className="auth-eyebrow">Enterprise finance platform</span>
          <h2>Your books, closed with confidence.</h2>
          <p>One place for ledgers, receivables, payables, multi-currency and the period close, with every change on the record.</p>
          {/* An illustration of the product, not data. */}
          <div className="auth-preview">
            <div className="auth-preview-head">
              <span className="dots"><i /><i /><i /></span>
              <span>Trial balance</span>
              <span className="auth-preview-pill"><Check size={12} /> Balanced</span>
            </div>
            {[['Assets', 82], ['Liabilities', 46], ['Equity', 36], ['Revenue', 64], ['Expenses', 41]].map(([label, width]) => (
              <div key={label} className="auth-preview-row">
                <span>{label}</span>
                <span className="bar"><span style={{ width: `${width}%` }} /></span>
              </div>
            ))}
          </div>
          <ul className="auth-features">
            <li><BookOpen size={18} /><span><strong>Double-entry at the core</strong>Balanced journals, approvals and reversals.</span></li>
            <li><ArrowLeftRight size={18} /><span><strong>Multi-currency</strong>Central-bank rates, revaluation and realized FX.</span></li>
            <li><ShieldCheck size={18} /><span><strong>Built for audit</strong>Separation of duties and a tamper-evident trail.</span></li>
          </ul>
        </div>
        <div className="auth-foot">© {new Date().getFullYear()} Impact ERP · Finance &amp; accounting</div>
      </aside>

      <section className="auth-main">
        <div className="auth-mobile-brand" aria-hidden="true">
          <span className="brand-mark">I</span>
          <strong>Impact ERP</strong>
        </div>
        <div className="auth-card">
          {!ready && <p className="muted"><LoaderCircle size={16} className="spin" aria-hidden="true" /> Loading…</p>}

          {ready && !signedIn && !mustChange && (
            <>
              <h1>Welcome back</h1>
              <p className="lead">Sign in to your Impact ERP account.</p>
            </>
          )}
          {ready && mustChange && (
            <>
              <h1>Secure your account</h1>
              <p className="lead">One more step before you continue.</p>
            </>
          )}
          {signedIn && (
            <>
              <h1>Choose where to work</h1>
              <p className="lead">Pick the {companies && companies.length > 1 ? 'company and ' : ''}legal entity for this session.</p>
            </>
          )}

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
                <input id="si-email" type="email" autoComplete="username" required autoFocus placeholder="you@company.com" value={form.email}
                  onChange={(e) => setForm((f) => ({ ...f, email: e.target.value }))} />
              </div>
              <div className="field">
                <label htmlFor="si-password">Password</label>
                <div className="password-input">
                  <input id="si-password" type={showPassword ? 'text' : 'password'} autoComplete="current-password" required value={form.password}
                    onChange={(e) => setForm((f) => ({ ...f, password: e.target.value }))} />
                  <button type="button" className="password-toggle" onClick={() => setShowPassword((shown) => !shown)}
                    aria-label={showPassword ? 'Hide password' : 'Show password'} aria-pressed={showPassword}>
                    {showPassword ? <EyeOff size={18} aria-hidden="true" /> : <Eye size={18} aria-hidden="true" />}
                  </button>
                </div>
              </div>
              {mfaRequired && (
                <div className="field">
                  <label htmlFor="si-mfa">Authenticator code</label>
                  <input id="si-mfa" inputMode="numeric" autoComplete="one-time-code" pattern="\d{6}" required autoFocus placeholder="6-digit code" value={form.mfaCode}
                    onChange={(e) => setForm((f) => ({ ...f, mfaCode: e.target.value }))} />
                </div>
              )}
              <button className="button block" type="submit" disabled={busy}>
                {busy ? <><LoaderCircle size={18} className="spin" aria-hidden="true" /> Signing in…</> : <>Sign in <ArrowRight size={18} aria-hidden="true" /></>}
              </button>
              {session && !session.user && (
                <p className="muted">Using the token from NEXT_PUBLIC_API_TOKEN until you sign in.</p>
              )}
            </form>
          )}
          {ready && !signedIn && !mustChange && (
            <p className="auth-trust"><Lock size={14} aria-hidden="true" /> Access is role-based, and every sign-in and change is recorded in the audit trail.</p>
          )}

          {signedIn && session?.user && (
            <>
              <div className="signed-in-as">
                <span className="avatar" aria-hidden="true">{userInitials(session.user)}</span>
                <div>
                  <strong>{userName(session.user)}</strong>
                  <span>{session.user.email}</span>
                </div>
              </div>

              {companies && companies.length > 1 && (
                <>
                  <h2>Company</h2>
                  <ul className="choice-list">
                    {companies.map((company) => (
                      <li key={company.id}>
                        <button type="button" className="choice-card" disabled={busy} aria-pressed={company.current}
                          onClick={() => void chooseCompany(company)}>
                          <span className="choice-icon"><Briefcase size={18} aria-hidden="true" /></span>
                          <span className="choice-text">
                            <strong>{company.name}</strong>
                            {company.current && <span>Signed in to this company</span>}
                          </span>
                          {company.current ? <Check size={18} aria-hidden="true" /> : <ChevronRight size={18} aria-hidden="true" />}
                        </button>
                      </li>
                    ))}
                  </ul>
                </>
              )}

              <h2>Legal entity</h2>
              {!entities && !error && <p className="muted"><LoaderCircle size={16} className="spin" aria-hidden="true" /> Loading…</p>}
              {entities?.length === 0 && <p className="empty">This company has no active legal entity yet.</p>}
              {entities && entities.length > 0 && (
                <ul className="choice-list">
                  {entities.map((entity) => (
                    <li key={entity.id}>
                      <button type="button" className="choice-card" aria-pressed={session.entityId === entity.id} onClick={() => choose(entity)}>
                        <span className="choice-icon"><Building2 size={18} aria-hidden="true" /></span>
                        <span className="choice-text">
                          <strong>{entity.name}</strong>
                          <span>{entity.legalName} · {entity.baseCurrency}</span>
                        </span>
                        <ChevronRight size={18} aria-hidden="true" />
                      </button>
                    </li>
                  ))}
                </ul>
              )}

              <div className="auth-secondary">
                {session.entityId
                  ? <button type="button" onClick={proceed}>Continue with {session.entityName ?? 'the current entity'} →</button>
                  : <span />}
                <button type="button" onClick={() => void signOut()}>Sign out</button>
              </div>
            </>
          )}
        </div>
      </section>
    </main>
  );
}
