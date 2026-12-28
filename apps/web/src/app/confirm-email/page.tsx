'use client';

import { ArrowLeft, CircleCheck, LoaderCircle } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { AuthFrame } from '../../components/AuthFrame';
import { useLocale } from '../../components/LocaleProvider';
import { confirmEmail, type ConfirmOutcome } from '../../lib/email-confirmation';
import { tokenFromHash } from '../../lib/password-reset';

/**
 * The page a confirmation email links to (/confirm-email#token=...): confirms the
 * address at once. The token is taken from the address bar, so it stays out of the history.
 */
export default function ConfirmEmailPage() {
  const { t } = useLocale();
  const [outcome, setOutcome] = useState<ConfirmOutcome | 'missing' | null>(null);
  const started = useRef(false);

  useEffect(() => {
    if (started.current) return;
    started.current = true;
    const location = globalThis.location;
    const token = tokenFromHash(location.hash);
    if (location.hash) globalThis.history.replaceState(null, '', location.pathname);
    if (!token) { setOutcome('missing'); return; }
    void confirmEmail(token).then(setOutcome);
  }, []);

  return (
    <AuthFrame>
      <h1>{t('confirm.title')}</h1>
      {outcome === null && <p className="muted"><LoaderCircle size={16} className="spin" aria-hidden="true" /> {t('confirm.working')}</p>}
      {outcome === 'confirmed' && <p className="success" role="status"><CircleCheck size={18} aria-hidden="true" /> {t('confirm.done')}</p>}
      {(outcome === 'invalid' || outcome === 'missing') && <p className="error" role="alert">{t('confirm.invalid')}</p>}
      {outcome === 'too-many' && <p className="error" role="alert">{t('reset.tooMany')}</p>}
      {outcome === 'failed' && <p className="error" role="alert">{t('confirm.failed')}</p>}
      {outcome !== null && <a className="button block" href="/account/security">{t('confirm.toAccount')}</a>}
      <a className="back-link" href="/"><ArrowLeft size={16} aria-hidden="true" className="flip-rtl" /> {t('confirm.home')}</a>
    </AuthFrame>
  );
}
