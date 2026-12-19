'use client';

import { errorText } from '../../../lib/api-error';
import { ExternalLink, Fingerprint, KeyRound, ShieldCheck, ShieldOff, Smartphone, Trash2 } from 'lucide-react';
import { FormEvent, useCallback, useEffect, useState } from 'react';
import { useLocale } from '../../../components/LocaleProvider';
import { PageHeader } from '../../../components/PageHeader';
import { useSession } from '../../../components/SessionProvider';
import { Sidebar } from '../../../components/Sidebar';
import { SignedInDevices } from '../../../components/SignedInDevices';
import { EmailAddressPanel } from '../../../components/EmailAddressPanel';
import { localTime as when } from '../../../lib/devices';
import {
  addKey, confirmApp, createKey, getMfaStatus, groupedKey, keyOptions, keysSupported, removeApp, removeKey, startApp, turnOff, type MfaStatus,
} from '../../../lib/webauthn';


/** A change that asks for the password again before it is made. */
type Pending = { kind: 'key'; id: string; name: string } | { kind: 'app' } | { kind: 'off' };

/**
 * The signed-in user's second sign-in factors: security keys and passkeys, an
 * authenticator app, and the recovery codes (shown once, with the first
 * factor). Every change asks for the password again, so a session left open
 * is not enough to change how the account is protected.
 */
export default function SecurityPage() {
  const { ready, session } = useSession();
  const { t } = useLocale();
  const token = session?.accessToken ?? '';
  const [status, setStatus] = useState<MfaStatus | null>(null);
  const [keyForm, setKeyForm] = useState({ name: '', password: '' });
  // Setting up an app: the password first, then the key to type in and a code back.
  const [appPassword, setAppPassword] = useState('');
  const [appSetup, setAppSetup] = useState<{ secret: string; otpauthUrl: string } | null>(null);
  const [appOpen, setAppOpen] = useState(false);
  const [appCode, setAppCode] = useState('');
  const [pending, setPending] = useState<Pending | null>(null);
  const [pendingPassword, setPendingPassword] = useState('');
  const [codes, setCodes] = useState<string[]>([]);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [busy, setBusy] = useState(false);
  // Waiting for the new key's touch (the button says so).
  const [adding, setAdding] = useState(false);
  // Known only in the browser, after the first render.
  const [supported, setSupported] = useState(true);
  useEffect(() => { setSupported(keysSupported()); }, []);

  const load = useCallback(async () => {
    if (!token) return;
    try {
      setStatus(await getMfaStatus(token));
    } catch (e) {
      setError(errorText(e, t, t('sec.loadErr')));
    }
  }, [token, t]);
  useEffect(() => { void load(); }, [load]);

  /** Runs a change: clears the messages, reloads the settings, then says what happened. */
  async function run(work: () => Promise<string | null>, fallback: string) {
    setBusy(true);
    setError('');
    setNotice('');
    try {
      const said = await work();
      await load();
      if (said) setNotice(said);
    } catch (e) {
      setError(errorText(e, t, fallback));
    } finally {
      setBusy(false);
    }
  }

  function addKeySubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setAdding(true);
    void run(async () => {
      try {
        const answer = await createKey(await keyOptions(token, keyForm.password));
        if (!answer) return null; // The browser's prompt was closed.
        const added = await addKey(token, answer, keyForm.name.trim() || t('sec.defaultName'));
        setKeyForm({ name: '', password: '' });
        setCodes(added.recoveryCodes);
        return t('sec.added', { name: added.key.name });
      } finally {
        setAdding(false);
      }
    }, t('sec.addErr'));
  }

  function startAppSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    void run(async () => {
      setAppSetup(await startApp(token, appPassword));
      setAppPassword('');
      return null;
    }, t('sec.appErr'));
  }

  function confirmAppSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    void run(async () => {
      const done = await confirmApp(token, appCode.trim());
      setAppSetup(null);
      setAppOpen(false);
      setAppCode('');
      setCodes(done.recoveryCodes);
      return t('sec.appAdded');
    }, t('sec.appErr'));
  }

  function confirmPending(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!pending) return;
    const change = pending;
    void run(async () => {
      let said: string;
      if (change.kind === 'off') {
        await turnOff(token, pendingPassword);
        said = t('sec.turnedOff');
      } else {
        const { enabled } = change.kind === 'key'
          ? await removeKey(token, change.id, pendingPassword)
          : await removeApp(token, pendingPassword);
        const name = change.kind === 'key' ? change.name : t('sec.appName');
        said = t(enabled ? 'sec.removed' : 'sec.removedOff', { name });
      }
      setPending(null);
      setPendingPassword('');
      return said;
    }, t('sec.removeErr'));
  }

  const keys = status?.methods.filter((m) => m.type === 'webauthn') ?? [];
  const app = status?.methods.find((m) => m.type === 'totp');
  const factors = keys.length + (app ? 1 : 0);
  const isPending = (p: Pending) => pending?.kind === p.kind && (p.kind !== 'key' || (pending.kind === 'key' && pending.id === p.id));

  /** The password box under the change it confirms. */
  const confirmForm = (warning: string, action: string) => (
    <form className="confirm-change" onSubmit={confirmPending}>
      <p role="alert">{warning}</p>
      <div className="field">
        <label htmlFor="sec-confirm-password">{t('sec.password')}</label>
        <input id="sec-confirm-password" type="password" autoComplete="current-password" required autoFocus value={pendingPassword}
          onChange={(e) => setPendingPassword(e.target.value)} />
      </div>
      <div className="actions">
        <button className="button danger" type="submit" disabled={busy}>{action}</button>
        <button className="button secondary" type="button" disabled={busy} onClick={() => { setPending(null); setPendingPassword(''); }}>
          {t('sec.cancel')}
        </button>
      </div>
    </form>
  );
  const removeWarning = (name: string) => t(factors === 1 ? 'sec.confirmRemoveLast' : 'sec.confirmRemove', { name });

  return (
    <div className="shell">
      <Sidebar active="security" />
      <main className="main">
        <PageHeader screen="security" title="Two-step sign-in" />
        {error && <p className="error" role="alert">{error}</p>}
        {notice && <p className="success" role="status">{notice}</p>}
        {ready && !session?.user && (
          <p className="error"><a href="/sign-in?next=%2Faccount%2Fsecurity">{t('sn.signIn')}</a> {t('sec.signInFirst')}</p>
        )}
        {session?.user && status === null && !error && <p className="muted">{t('sec.loading')}</p>}
        {session?.user && token && <EmailAddressPanel token={token} />}

        {codes.length > 0 && (
          <section className="panel narrow-panel recovery-panel" aria-labelledby="sec-codes">
            <h2 id="sec-codes"><KeyRound size={18} aria-hidden="true" /> {t('sec.codesTitle')}</h2>
            <p>{t('sec.codesIntro')}</p>
            <ol className="recovery-codes" dir="ltr">
              {codes.map((code) => <li key={code}><code>{code}</code></li>)}
            </ol>
            <div className="actions">
              <button className="button secondary" type="button" onClick={() => void globalThis.navigator.clipboard?.writeText(codes.join('\n'))}>
                {t('sec.copy')}
              </button>
              <button className="button" type="button" onClick={() => setCodes([])}>{t('sec.saved')}</button>
            </div>
          </section>
        )}

        {status && (
          <>
            <section className="panel narrow-panel" aria-labelledby="sec-state">
              <h2 id="sec-state" className="mfa-state">
                {status.enabled
                  ? <><ShieldCheck size={20} aria-hidden="true" className="ok" /> {t('sec.on')}</>
                  : <><ShieldOff size={20} aria-hidden="true" /> {t('sec.off')}</>}
              </h2>
              <p className="muted">{status.enabled ? t('sec.onIntro', { n: status.recoveryCodesLeft }) : t('sec.offIntro')}</p>
              {status.enabled && !isPending({ kind: 'off' }) && (
                <button className="link-button danger-link" type="button" disabled={busy}
                  onClick={() => { setPending({ kind: 'off' }); setPendingPassword(''); }}>
                  {t('sec.turnOff')}
                </button>
              )}
              {isPending({ kind: 'off' }) && confirmForm(t('sec.confirmOff'), t('sec.turnOff'))}
            </section>

            <section className="panel narrow-panel" aria-labelledby="sec-keys">
              <h2 id="sec-keys">{t('sec.keysTitle')}</h2>
              {keys.length === 0 ? (
                <p className="muted">{t('sec.noKeys')}</p>
              ) : (
                <ul className="key-list">
                  {keys.map((key) => {
                    const item: Pending = { kind: 'key', id: key.id ?? '', name: key.name ?? '' };
                    return (
                      <li key={key.id}>
                        <div className="key-row">
                          <Fingerprint size={18} aria-hidden="true" className="key-icon" />
                          <span className="key-name">
                            <strong><bdi>{key.name}</bdi></strong>
                            <span className="muted">
                              {t('sec.keyMeta', { added: when(key.createdAt) })}
                              {' · '}
                              {key.lastUsedAt ? t('sec.lastUsed', { when: when(key.lastUsedAt) }) : t('sec.neverUsed')}
                            </span>
                          </span>
                          <button className="icon-button" type="button" disabled={busy} onClick={() => { setPending(item); setPendingPassword(''); }}
                            aria-label={t('sec.removeName', { name: key.name ?? '' })}>
                            <Trash2 size={16} aria-hidden="true" />
                          </button>
                        </div>
                        {isPending(item) && confirmForm(removeWarning(item.name), t('sec.remove'))}
                      </li>
                    );
                  })}
                </ul>
              )}

              <h3>{t('sec.addTitle')}</h3>
              {!supported ? (
                <p className="muted">{t('sec.unsupported')}</p>
              ) : keys.length >= 10 ? (
                <p className="muted">{t('sec.limit')}</p>
              ) : (
                <form className="form single" onSubmit={addKeySubmit}>
                  <div className="field">
                    <label htmlFor="sec-name">{t('sec.name')}</label>
                    <input id="sec-name" maxLength={60} placeholder={t('sec.namePlaceholder')} value={keyForm.name}
                      onChange={(e) => setKeyForm((f) => ({ ...f, name: e.target.value }))} />
                  </div>
                  <div className="field">
                    <label htmlFor="sec-password">{t('sec.password')}</label>
                    <input id="sec-password" type="password" autoComplete="current-password" required value={keyForm.password}
                      onChange={(e) => setKeyForm((f) => ({ ...f, password: e.target.value }))} />
                    <span className="muted small">{t('sec.passwordHint')}</span>
                  </div>
                  <button className="button" type="submit" disabled={busy}>
                    <Fingerprint size={18} aria-hidden="true" /> {adding ? t('sec.waiting') : t('sec.add')}
                  </button>
                </form>
              )}
            </section>

            <section className="panel narrow-panel" aria-labelledby="sec-app">
              <h2 id="sec-app">{t('sec.appTitle')}</h2>
              {app ? (
                <div className="key-list">
                  <div className="key-row">
                    <Smartphone size={18} aria-hidden="true" className="key-icon" />
                    <span className="key-name">
                      <strong>{t('sec.appName')}</strong>
                      <span className="muted">{t('sec.keyMeta', { added: when(app.createdAt) })}</span>
                    </span>
                    <button className="icon-button" type="button" disabled={busy} onClick={() => { setPending({ kind: 'app' }); setPendingPassword(''); }}
                      aria-label={t('sec.removeName', { name: t('sec.appName') })}>
                      <Trash2 size={16} aria-hidden="true" />
                    </button>
                  </div>
                  {isPending({ kind: 'app' }) && confirmForm(removeWarning(t('sec.appName')), t('sec.remove'))}
                </div>
              ) : !appOpen ? (
                <>
                  <p className="muted">{t('sec.appIntro')}</p>
                  <button className="button secondary" type="button" onClick={() => setAppOpen(true)}>
                    <Smartphone size={18} aria-hidden="true" /> {t('sec.appStart')}
                  </button>
                </>
              ) : !appSetup ? (
                <form className="form single" onSubmit={startAppSubmit}>
                  <p className="muted">{t('sec.appIntro')}</p>
                  <div className="field">
                    <label htmlFor="sec-app-password">{t('sec.password')}</label>
                    <input id="sec-app-password" type="password" autoComplete="current-password" required autoFocus value={appPassword}
                      onChange={(e) => setAppPassword(e.target.value)} />
                  </div>
                  <div className="actions">
                    <button className="button" type="submit" disabled={busy}>{t('sec.appNext')}</button>
                    <button className="button secondary" type="button" onClick={() => { setAppOpen(false); setAppPassword(''); }}>{t('sec.cancel')}</button>
                  </div>
                </form>
              ) : (
                <form className="form single" onSubmit={confirmAppSubmit}>
                  <ol className="app-steps">
                    <li>
                      {t('sec.appStep1')}
                      <div className="setup-key" dir="ltr"><code>{groupedKey(appSetup.secret)}</code></div>
                      <a className="link-button" href={appSetup.otpauthUrl}>
                        <ExternalLink size={14} aria-hidden="true" /> {t('sec.appOpen')}
                      </a>
                    </li>
                    <li>{t('sec.appStep2')}</li>
                  </ol>
                  <div className="field">
                    <label htmlFor="sec-app-code">{t('signIn.mfa')}</label>
                    <input id="sec-app-code" inputMode="numeric" autoComplete="one-time-code" pattern="\d{6}" required autoFocus
                      placeholder={t('signIn.mfaPlaceholder')} value={appCode} onChange={(e) => setAppCode(e.target.value)} />
                  </div>
                  <div className="actions">
                    <button className="button" type="submit" disabled={busy}>{t('sec.appConfirm')}</button>
                    <button className="button secondary" type="button"
                      onClick={() => { setAppSetup(null); setAppOpen(false); setAppCode(''); }}>{t('sec.cancel')}</button>
                  </div>
                </form>
              )}
            </section>
          </>
        )}

        {session?.user && token && <SignedInDevices token={token} />}
      </main>
    </div>
  );
}
