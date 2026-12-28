'use client';

import { ArrowLeft } from 'lucide-react';
import { AuthFrame } from '../components/AuthFrame';
import { useLocale } from '../components/LocaleProvider';

/** What an address without a page shows. */
export default function NotFound() {
  const { t } = useLocale();
  return (
    <AuthFrame>
      <h1>{t('fault.notFoundTitle')}</h1>
      <p className="lead">{t('fault.notFoundText')}</p>
      <a className="back-link" href="/"><ArrowLeft size={16} aria-hidden="true" className="flip-rtl" /> {t('fault.toHome')}</a>
    </AuthFrame>
  );
}
