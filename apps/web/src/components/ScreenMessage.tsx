'use client';

import type { ReactNode } from 'react';
import { useMessagePlace } from '../lib/open-dialogs';

/** A screen's message line: what went wrong, or (`ok`) what was done. While a form window is open, new messages show in it. */
export function ScreenMessage({ text, ok = false, children }: { text: string | null | undefined; ok?: boolean | undefined; children?: ReactNode }) {
  const place = useMessagePlace(text ?? '');
  return text ? place(<p className={ok ? 'success' : 'error'} role={ok ? 'status' : 'alert'}>{text}{children}</p>) : null;
}
