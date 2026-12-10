'use client';

import { useState } from 'react';
import { ChangePasswordForm } from '../../../components/ChangePasswordForm';
import { useSession } from '../../../components/SessionProvider';
import { PageHeader } from '../../../components/PageHeader';
import { Sidebar } from '../../../components/Sidebar';
import { changePasswordAndSignIn } from '../../../lib/session';

/** The signed-in user changes their own password (POST /api/v1/me/password). */
export default function ChangePasswordPage() {
  const { ready, session, setSession } = useSession();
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
        setNotice('Your password was changed. Other browsers and devices where you were signed in have been signed out.');
        setRound((r) => r + 1);
      } else {
        setSession(null);
        globalThis.location.assign('/sign-in?next=%2Faccount%2Fpassword');
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Unable to change the password');
    } finally {
      setBusy(false);
    }
  }

  const user = session?.user;
  return (
    <div className="shell">
      <Sidebar active="account" />
      <main className="main">
        <PageHeader screen="account" title="Change password" subtitle="Choose a new password for your account. You stay signed in." />
        {error && <p className="error" role="alert">{error}</p>}
        {notice && <p className="success" role="status">{notice}</p>}
        {ready && !user && (
          <p className="error"><a href="/sign-in?next=%2Faccount%2Fpassword">Sign in</a> to change your password.</p>
        )}
        {user && (
          <section className="panel narrow-panel">
            <ChangePasswordForm key={round} email={user.email} knownCurrent={null} busy={busy} title={user.email}
              intro="Changing your password signs you out everywhere else; you stay signed in here."
              currentLabel="Current password" cancelLabel="Cancel" onSubmit={(c, n) => void submit(c, n)}
              onCancel={() => globalThis.history.back()} />
          </section>
        )}
      </main>
    </div>
  );
}
