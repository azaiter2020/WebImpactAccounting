'use client';

import { useLocale } from './LocaleProvider';
import { useSession } from './SessionProvider';

/** Asks the user to sign in, or to choose a legal entity when the screen needs one. */
export function SessionNotice({ needsEntity = true }: { needsEntity?: boolean }) {
  const { ready, token, entityId, session } = useSession();
  const { t } = useLocale();
  if (!ready) return null;
  const next = encodeURIComponent(globalThis.location?.pathname ?? '/');
  if (session?.user?.passwordChangeRequired) {
    return <p className="error">{t('sn.resetBefore')} <a href={`/sign-in?next=${next}`}>{t('sn.choosePassword')}</a> {t('sn.toContinue')}</p>;
  }
  if (!token) return <p className="error"><a href={`/sign-in?next=${next}`}>{t('sn.signIn')}</a> {t('sn.toUse')}</p>;
  if (needsEntity && !entityId) return <p className="error"><a href={`/sign-in?next=${next}`}>{t('sn.chooseEntity')}</a> {t('sn.toUse')}</p>;
  return null;
}
