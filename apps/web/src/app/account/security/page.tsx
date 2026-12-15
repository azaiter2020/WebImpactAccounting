'use client';

import { Fingerprint, KeyRound, ShieldCheck, ShieldOff, Smartphone, Trash2 } from 'lucide-react';
import { FormEvent, useCallback, useEffect, useState } from 'react';
import { useLocale } from '../../../components/LocaleProvider';
import { PageHeader } from '../../../components/PageHeader';
import { useSession } from '../../../components/SessionProvider';
import { Sidebar } from '../../../components/Sidebar';
import { addKey, createKey, getMfaStatus, keyOptions, keysSupported, removeKey, type MfaStatus } from '../../../lib/webauthn';

const when = (at: string | null) => (at ? at.slice(0, 16).replace('T', ' ') : null);

/**
 * The signed-in user's second sign-in factors: their security keys and passkeys
 * (add with the password again, remove), whether an authenticator app is set
 * up, and how many recovery codes are left. Codes are shown once, when the
 * first factor is added.
 */
export default function SecurityPage() {
  const { ready, session } = useSession();
  const { t } = useLocale();
  const token = session?.accessToken ?? '';
  const [status, setStatus] = useState<MfaStatus | null>(null);
  const [form, setForm] = useState({ name: '', password: '' });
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
      setError(e instanceof Error ? e.message : t('sec.loadErr'));
    }
  }, [token, t]);
  useEffect(() => { void load(); }, [load]);

  async function add(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setBusy(true);
    setAdding(true);
    setError('');
    setNotice('');
    try {
      const options = await keyOptions(token, form.password);
      const answer = await createKey(options);
      if (!answer) return; // The browser's prompt was closed.
      const name = form.name.trim() || t('sec.defaultName');
      const added = await addKey(token, answer, name);
      setForm({ name: '', password: '' });
      await load();
      setCodes(added.recoveryCodes);
      setNotice(t('sec.added', { name: added.key.name }));
    } catch (e) {
      setError(e instanceof Error ? e.message : t('sec.addErr'));
    } finally {
      setBusy(false);
      setAdding(false);
    }
  }

  async function remove(id: string, name: string) {
    const last = status?.methods.filter((m) => m.type === 'webauthn' || m.type === 'totp').length === 1;
    if (!globalThis.confirm(t(last ? 'sec.confirmRemoveLast' : 'sec.confirmRemove', { name }))) return;
    setBusy(true);
    setError('');
    setNotice('');
    try {
      const { enabled } = await removeKey(token, id);
      await load();
      setNotice(t(enabled ? 'sec.removed' : 'sec.removedOff', { name }));
    } catch (e) {
      setError(e instanceof Error ? e.message : t('sec.removeErr'));
    } finally {
      setBusy(false);
    }
  }

  const keys = status?.methods.filter((m) => m.type === 'webauthn') ?? [];
  const app = status?.methods.find((m) => m.type === 'totp');
  return (
    <div className="shell">
      <Sidebar active="security" />
      <main className="main">
        <PageHeader screen="security" title="Security keys" />
        {error && <p className="error" role="alert">{error}</p>}
        {notice && <p className="success" role="status">{notice}</p>}
        {ready && !session?.user && (
          <p className="error"><a href="/sign-in?next=%2Faccount%2Fsecurity">{t('sn.signIn')}</a> {t('sec.signInFirst')}</p>
        )}
        {session?.user && status === null && !error && <p className="muted">{t('sec.loading')}</p>}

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
              {app && (
                <p className="mfa-app"><Smartphone size={16} aria-hidden="true" /> {t('sec.app', { when: when(app.createdAt) ?? '' })}</p>
              )}
            </section>

            <section className="panel narrow-panel" aria-labelledby="sec-keys">
              <h2 id="sec-keys">{t('sec.keysTitle')}</h2>
              {keys.length === 0 ? (
                <p className="muted">{t('sec.noKeys')}</p>
              ) : (
                <ul className="key-list">
                  {keys.map((key) => (
                    <li key={key.id}>
                      <Fingerprint size={18} aria-hidden="true" className="key-icon" />
                      <span className="key-name">
                        <strong><bdi>{key.name}</bdi></strong>
                        <span className="muted">
                          {t('sec.keyMeta', { added: when(key.createdAt) ?? '' })}
                          {' · '}
                          {key.lastUsedAt ? t('sec.lastUsed', { when: when(key.lastUsedAt) ?? '' }) : t('sec.neverUsed')}
                        </span>
                      </span>
                      <button className="icon-button" type="button" disabled={busy} onClick={() => void remove(key.id ?? '', key.name ?? '')}
                        aria-label={t('sec.removeName', { name: key.name ?? '' })}>
                        <Trash2 size={16} aria-hidden="true" />
                      </button>
                    </li>
                  ))}
                </ul>
              )}

              <h3>{t('sec.addTitle')}</h3>
              {!supported ? (
                <p className="muted">{t('sec.unsupported')}</p>
              ) : keys.length >= 10 ? (
                <p className="muted">{t('sec.limit')}</p>
              ) : (
                <form className="form single" onSubmit={add}>
                  <div className="field">
                    <label htmlFor="sec-name">{t('sec.name')}</label>
                    <input id="sec-name" maxLength={60} placeholder={t('sec.namePlaceholder')} value={form.name}
                      onChange={(e) => setForm((f) => ({ ...f, name: e.target.value }))} />
                  </div>
                  <div className="field">
                    <label htmlFor="sec-password">{t('sec.password')}</label>
                    <input id="sec-password" type="password" autoComplete="current-password" required value={form.password}
                      onChange={(e) => setForm((f) => ({ ...f, password: e.target.value }))} />
                    <span className="muted small">{t('sec.passwordHint')}</span>
                  </div>
                  <button className="button" type="submit" disabled={busy}>
                    <Fingerprint size={18} aria-hidden="true" /> {adding ? t('sec.waiting') : t('sec.add')}
                  </button>
                </form>
              )}
            </section>
          </>
        )}
      </main>
    </div>
  );
}
