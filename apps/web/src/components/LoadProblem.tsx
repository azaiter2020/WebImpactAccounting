'use client';

import { useLocale } from './LocaleProvider';

/** Says that part of a screen could not be loaded, so an empty list is not taken for "nothing there" (see useLoads). */
export function LoadProblem({ loads }: { loads: { failed: boolean; retry: () => void } }) {
  const { t } = useLocale();
  if (!loads.failed) return null;
  return (
    <p className="error" role="alert">
      {t('fault.partial')}{' '}
      <button type="button" className="link-button" onClick={loads.retry}>{t('fault.tryAgain')}</button>
    </p>
  );
}
