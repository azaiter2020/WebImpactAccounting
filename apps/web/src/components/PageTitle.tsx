'use client';

import { useEffect, useSyncExternalStore } from 'react';

const APP_TITLE = 'Impact Accounting System';
let shown = '';
const listeners = new Set<() => void>();
function show(title: string) {
  shown = title;
  for (const changed of listeners) changed();
}
function subscribe(changed: () => void) {
  listeners.add(changed);
  return () => { listeners.delete(changed); };
}

/** The browser tab's title, in one place: the open screen's name, then the product's. */
export function PageTitle() {
  const title = useSyncExternalStore(subscribe, () => shown, () => '');
  return <title>{title ? `${title} · ${APP_TITLE}` : APP_TITLE}</title>;
}

/** Names the browser tab after the screen while it is open. */
export function usePageTitle(title: string | null) {
  useEffect(() => {
    if (!title) return;
    show(title);
    return () => show('');
  }, [title]);
}
