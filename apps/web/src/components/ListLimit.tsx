'use client';

import { useLocale } from './LocaleProvider';

/** Under a list the server cuts off at `max` rows: says that older ones may be missing. */
export function ListLimit({ count, max }: { count: number; max: number }) {
  const { t } = useLocale();
  return count >= max ? <p className="muted">{t('list.newest', { count: max })}</p> : null;
}
