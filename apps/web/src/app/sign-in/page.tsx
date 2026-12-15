'use client';

import {
  ArrowLeftRight, ArrowRight, BookOpen, Briefcase, Building2, Check, ChevronRight, Eye, EyeOff, Fingerprint, Languages, LoaderCircle, Lock, ShieldCheck,
} from 'lucide-react';
import { FormEvent, useEffect, useState } from 'react';
import { ChangePasswordForm } from '../../components/ChangePasswordForm';
import { useLocale } from '../../components/LocaleProvider';
import { useSession } from '../../components/SessionProvider';
import {
  SignInError, afterSignIn, changePasswordAndSignIn, listCompanies, listEntities, signIn, switchCompany, userInitials, userName, withCompanyName,
  type Company, type Entity,
} from '../../lib/session';
import { endedMessage } from '../../lib/session-ended';
import { answerWithKey, type KeyRequestOptionsJSON } from '../../lib/webauthn';

const message = (e: unknown, fallback: string) => (e instanceof Error ? e.message : fallback);

type Factor = 'key' | 'totp' | 'recovery';
/** A security key when the user has one (nothing to type), else the authenticator code. */
const firstFactor = (methods: string[]): Factor => (methods.includes('webauthn') ? 'key' : 'totp');
/** The other ways to finish signing in: the user's other factor, and a recovery code. */
const otherFactors = (methods: string[], current: Factor): Factor[] =>
  ([methods.includes('webauthn') && 'key', (methods.includes('totp') || methods.length === 0) && 'totp', 'recovery'] as const)
    .filter((f): f is Factor => Boolean(f) && f !== current);

/**
 * Sign in, choose a new password if an administrator reset it, then choose the
 * company (when the user belongs to more than one) and the legal entity the
 * screens work on. Also where "Switch entity" and "Switch company" lead.
 */
export default function SignInPage() {
  const { ready, session, setSession, signOut } = useSession();
  const { locale, setLocale, t } = useLocale();
  const [form, setForm] = useState({ email: '', password: '', mfaCode: '' });
  const [mfaRequired, setMfaRequired] = useState(false);
  // The second factors the user has, and the one being used: a security key, an
  // authenticator code or a one-time recovery code.
  const [factors, setFactors] = useState<string[]>([]);
  const [factor, setFactor] = useState<Factor>('totp');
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

  /** A fresh challenge for the user's keys: the API issues one each time the password checks out. */
  async function keyChallenge(): Promise<KeyRequestOptionsJSON> {
    try {
      await signIn({ email: form.email.trim(), password: form.password });
    } catch (e) {
      if (e instanceof SignInError && e.webauthnOptions) return e.webauthnOptions;
      throw e;
    }
    throw new Error(t('signIn.keyUnavailable'));
  }

  /** The second factor typed or touched, as the sign-in request carries it. */
  async function secondFactor(): Promise<Record<string, unknown> | null> {
    if (!mfaRequired) return {};
    if (factor === 'key') {
      const answer = await answerWithKey(await keyChallenge());
      return answer ? { webauthnResponse: answer } : null;
    }
    const code = form.mfaCode.trim();
    return factor === 'recovery' ? { mfaRecoveryCode: code } : { mfaCode: code };
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setBusy(true);
    setError('');
    try {
      const extra = await secondFactor();
      // The key prompt was closed: nothing to say, the button is still there.
      if (extra === null) return;
      const next = await signIn({ email: form.email.trim(), password: form.password, ...extra });
      setTypedPassword(next.user?.passwordChangeRequired ? form.password : null);
      setForm({ email: '', password: '', mfaCode: '' });
      setMfaRequired(false);
      setFactors([]);
      setNotice('');
      setSession(next);
    } catch (e) {
      if (e instanceof SignInError && e.mfaRequired) {
        // First time: offer the key when there is one, else the authenticator code.
        if (!mfaRequired) {
          setFactors(e.methods);
          setFactor(firstFactor(e.methods));
        }
        setMfaRequired(true);
        if (mfaRequired) setError(e.message);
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
          <span>Impact ERP<small>{t('brand.tagline')}</small></span>
        </div>
        <div className="auth-pitch">
          <span className="auth-eyebrow">{t('signIn.eyebrow')}</span>
          <h2>{t('signIn.pitchTitle')}</h2>
          <p>{t('signIn.pitch')}</p>
          {/* An illustration of the product, not data. */}
          <div className="auth-preview">
            <div className="auth-preview-head">
              <span className="dots"><i /><i /><i /></span>
              <span>{t('signIn.previewTitle')}</span>
              <span className="auth-preview-pill"><Check size={12} /> {t('signIn.previewBalanced')}</span>
            </div>
            {([['signIn.previewAssets', 82], ['signIn.previewLiabilities', 46], ['signIn.previewEquity', 36], ['signIn.previewRevenue', 64], ['signIn.previewExpenses', 41]] as const).map(([label, width]) => (
              <div key={label} className="auth-preview-row">
                <span>{t(label)}</span>
                <span className="bar"><span style={{ width: `${width}%` }} /></span>
              </div>
            ))}
          </div>
          <ul className="auth-features">
            <li><BookOpen size={18} /><span><strong>{t('signIn.feature1Title')}</strong>{t('signIn.feature1')}</span></li>
            <li><ArrowLeftRight size={18} /><span><strong>{t('signIn.feature2Title')}</strong>{t('signIn.feature2')}</span></li>
            <li><ShieldCheck size={18} /><span><strong>{t('signIn.feature3Title')}</strong>{t('signIn.feature3')}</span></li>
          </ul>
        </div>
        <div className="auth-foot">© {new Date().getFullYear()} Impact ERP · {t('brand.tagline')}</div>
      </aside>

      <section className="auth-main">
        <button type="button" className="auth-language" lang={locale === 'en' ? 'ar' : 'en'} title={t('language.switch')}
          onClick={() => setLocale(locale === 'en' ? 'ar' : 'en')}>
          <Languages size={16} aria-hidden="true" /> {t('language.other')}
        </button>
        <div className="auth-mobile-brand" aria-hidden="true">
          <span className="brand-mark">I</span>
          <strong>Impact ERP</strong>
        </div>
        <div className="auth-card">
          {!ready && <p className="muted"><LoaderCircle size={16} className="spin" aria-hidden="true" /> {t('signIn.loading')}</p>}

          {ready && !signedIn && !mustChange && (
            <>
              <h1>{t('signIn.welcome')}</h1>
              <p className="lead">{t('signIn.lead')}</p>
            </>
          )}
          {ready && mustChange && (
            <>
              <h1>{t('signIn.secureTitle')}</h1>
              <p className="lead">{t('signIn.secureLead')}</p>
            </>
          )}
          {signedIn && (
            <>
              <h1>{t('signIn.chooseTitle')}</h1>
              <p className="lead">{companies && companies.length > 1 ? t('signIn.chooseLeadCompany') : t('signIn.chooseLead')}</p>
            </>
          )}

          {ended && !session?.user && <p className="warning-text" role="status">{ended}</p>}
          {error && <p className="error" role="alert">{error}</p>}
          {notice && <p className="success" role="status">{notice}</p>}

          {ready && mustChange && session?.user && (
            <ChangePasswordForm email={session.user.email} knownCurrent={typedPassword} busy={busy} title={t('pw.chooseTitle')}
              intro={<><strong>{t('pw.resetBy', { email: session.user.email })}</strong> {t('pw.chooseOwn')}</>}
              onSubmit={(current, next) => void changeAndSignIn(current, next)}
              onCancel={() => { setTypedPassword(null); void signOut(); }} />
          )}

          {ready && !signedIn && !mustChange && (
            <form className="form single" onSubmit={submit}>
              <div className="field">
                <label htmlFor="si-email">{t('signIn.email')}</label>
                <input id="si-email" type="email" autoComplete="username" required autoFocus placeholder="you@company.com" value={form.email}
                  onChange={(e) => setForm((f) => ({ ...f, email: e.target.value }))} />
              </div>
              <div className="field">
                <label htmlFor="si-password">{t('signIn.password')}</label>
                <div className="password-input">
                  <input id="si-password" type={showPassword ? 'text' : 'password'} autoComplete="current-password" required value={form.password}
                    onChange={(e) => setForm((f) => ({ ...f, password: e.target.value }))} />
                  <button type="button" className="password-toggle" onClick={() => setShowPassword((shown) => !shown)}
                    aria-label={showPassword ? t('signIn.hidePassword') : t('signIn.showPassword')} aria-pressed={showPassword}>
                    {showPassword ? <EyeOff size={18} aria-hidden="true" /> : <Eye size={18} aria-hidden="true" />}
                  </button>
                </div>
              </div>
              {mfaRequired && factor === 'key' && (
                <p className="key-prompt" role="status"><Fingerprint size={20} aria-hidden="true" /> {t('signIn.keyPrompt')}</p>
              )}
              {mfaRequired && factor === 'totp' && (
                <div className="field">
                  <label htmlFor="si-mfa">{t('signIn.mfa')}</label>
                  <input id="si-mfa" inputMode="numeric" autoComplete="one-time-code" pattern="\d{6}" required autoFocus placeholder={t('signIn.mfaPlaceholder')} value={form.mfaCode}
                    onChange={(e) => setForm((f) => ({ ...f, mfaCode: e.target.value }))} />
                </div>
              )}
              {mfaRequired && factor === 'recovery' && (
                <div className="field">
                  <label htmlFor="si-recovery">{t('signIn.recovery')}</label>
                  <input id="si-recovery" autoComplete="off" spellCheck={false} required autoFocus value={form.mfaCode}
                    onChange={(e) => setForm((f) => ({ ...f, mfaCode: e.target.value }))} />
                  <span className="muted small">{t('signIn.recoveryHint')}</span>
                </div>
              )}
              <button className="button block" type="submit" disabled={busy}>
                {busy
                  ? <><LoaderCircle size={18} className="spin" aria-hidden="true" /> {t(mfaRequired && factor === 'key' ? 'signIn.keyWaiting' : 'signIn.signingIn')}</>
                  : mfaRequired && factor === 'key'
                    ? <><Fingerprint size={18} aria-hidden="true" /> {t('signIn.useKey')}</>
                    : <>{t('signIn.submit')} <ArrowRight size={18} aria-hidden="true" className="flip-rtl" /></>}
              </button>
              {mfaRequired && (
                <div className="factor-switch">
                  {otherFactors(factors, factor).map((other) => (
                    <button key={other} type="button" className="link-button" disabled={busy}
                      onClick={() => { setFactor(other); setError(''); setForm((f) => ({ ...f, mfaCode: '' })); }}>
                      {t(`signIn.switch.${other}`)}
                    </button>
                  ))}
                </div>
              )}
              {session && !session.user && (
                <p className="muted">{t('signIn.envToken')}</p>
              )}
            </form>
          )}
          {ready && !signedIn && !mustChange && (
            <p className="auth-trust"><Lock size={14} aria-hidden="true" /> {t('signIn.trust')}</p>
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
                  <h2>{t('signIn.company')}</h2>
                  <ul className="choice-list">
                    {companies.map((company) => (
                      <li key={company.id}>
                        <button type="button" className="choice-card" disabled={busy} aria-pressed={company.current}
                          onClick={() => void chooseCompany(company)}>
                          <span className="choice-icon"><Briefcase size={18} aria-hidden="true" /></span>
                          <span className="choice-text">
                            <strong>{company.name}</strong>
                            {company.current && <span>{t('signIn.currentCompany')}</span>}
                          </span>
                          {company.current ? <Check size={18} aria-hidden="true" /> : <ChevronRight size={18} aria-hidden="true" />}
                        </button>
                      </li>
                    ))}
                  </ul>
                </>
              )}

              <h2>{t('signIn.entity')}</h2>
              {!entities && !error && <p className="muted"><LoaderCircle size={16} className="spin" aria-hidden="true" /> {t('signIn.loading')}</p>}
              {entities?.length === 0 && <p className="empty">{t('signIn.noEntity')}</p>}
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
                  ? <button type="button" onClick={proceed}>{t('signIn.continueWith', { name: session.entityName ?? t('signIn.currentEntity') })}</button>
                  : <span />}
                <button type="button" onClick={() => void signOut()}>{t('signIn.signOut')}</button>
              </div>
            </>
          )}
        </div>
      </section>
    </main>
  );
}
