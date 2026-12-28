'use client';

import { ArrowLeft, RotateCcw } from 'lucide-react';
import { AuthFrame } from '../components/AuthFrame';
import { useLocale } from '../components/LocaleProvider';

/** What a page that failed while being shown is replaced with. */
export default function PageError({ reset }: { error: Error & { digest?: string }; reset: () => void }) {
  const { t } = useLocale();
  return (
    <AuthFrame>
      <h1>{t('fault.errorTitle')}</h1>
      <p className="lead" role="alert">{t('fault.errorText')}</p>
      <button type="button" className="button block" onClick={reset}><RotateCcw size={16} aria-hidden="true" /> {t('fault.tryAgain')}</button>
      <a className="back-link" href="/"><ArrowLeft size={16} aria-hidden="true" className="flip-rtl" /> {t('fault.toHome')}</a>
    </AuthFrame>
  );
}
