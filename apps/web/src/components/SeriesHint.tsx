'use client';

import type { Series } from '../lib/document-series';
import { useLocale } from './LocaleProvider';

/** Under a number or code box: what is taken when it is left empty. Nothing while the numbers are typed in. */
export function SeriesHint({ id, series }: { id: string; series: Series | null }) {
  const { t } = useLocale();
  return series && <span className="muted" id={id}>{t('dseries.leaveEmpty', { next: series.next })}</span>;
}
