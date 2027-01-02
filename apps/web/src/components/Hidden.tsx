'use client';

import { useLocale } from './LocaleProvider';

/** In place of a field the reader may not see (lib/access.ts, seePay and the rest). */
export function Hidden() {
  const { t } = useLocale();
  return <span className="muted" title={t('fld.hiddenNote')}>{t('fld.hidden')}</span>;
}
