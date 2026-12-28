'use client';

import { errorText } from '../../../lib/api-error';
import { useState } from 'react';
import { ChangePasswordForm } from '../../../components/ChangePasswordForm';
import { useLocale } from '../../../components/LocaleProvider';
import { useSession } from '../../../components/SessionProvider';
import { PageHeader } from '../../../components/PageHeader';
import { Sidebar } from '../../../components/Sidebar';
import { changePasswordAndSignIn } from '../../../lib/session';

/** The signed-in user changes their own password (POST /api/v1/me/password). */
export default function ChangePasswordPage() {
  const { ready, session, setSession } = useSession();
  const { t } = useLocale();
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [busy, setBusy] = useState(false);
  // Remount the form (empty fields) after a change.
  const [round, setRound] = useState(0);

  async function submit(currentPassword: string, newPassword: string) {
    if (!session) return;
    setBusy(true);
    setError('');
    setNotice('');
    try {
      const outcome = await changePasswordAndSignIn(session, currentPassword, newPassword);
      if (outcome.session) {
        setSession(outcome.session);
        setNotice(t('pw.changed'));
        setRound((r) => r + 1);
      } else {
        setSession(null);
        globalThis.location.assign('/sign-in?next=%2Faccount%2Fpassword');
      }
    } catch (e) {
      setError(errorText(e, t, t('pw.err')));
    } finally {
      setBusy(false);
    }
  }

  const user = session?.user;
  return (
    <div className="shell">
      <Sidebar active="account" />
      <main className="main">
        <PageHeader screen="account" title="Change password" />
        {error && <p className="error" role="alert">{error}</p>}
        {notice && <p className="success" role="status">{notice}</p>}
        {ready && !user && (
          <p className="error"><a href="/sign-in?next=%2Faccount%2Fpassword">{t('sn.signIn')}</a> {t('pw.signInFirst')}</p>
        )}
        {user && (
          <section className="panel narrow-panel">
            <ChangePasswordForm key={round} email={user.email} knownCurrent={null} busy={busy} title={user.email}
              intro={t('pw.intro')}
              currentLabel={t('pw.current')} cancelLabel={t('pw.cancel')} onSubmit={(c, n) => void submit(c, n)}
              onCancel={() => globalThis.history.back()} />
          </section>
        )}
      </main>
    </div>
  );
}
