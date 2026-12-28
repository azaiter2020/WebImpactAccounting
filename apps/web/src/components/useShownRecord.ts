'use client';

import { useEffect, useRef, type RefObject } from 'react';

/**
 * Brings a record's panel to the reader when it opens: a panel above a long list (or below it)
 * would open off screen, as if nothing had happened. Its heading takes the focus, so a screen
 * reader says what opened and Tab goes on from there. A panel already in view does not move.
 */
export function useShownRecord(id: string | null | undefined): RefObject<globalThis.HTMLElement | null> {
  const panel = useRef<globalThis.HTMLElement>(null);
  useEffect(() => {
    const element = panel.current;
    if (!id || !element) return;
    const { top } = element.getBoundingClientRect();
    if (top < 0 || top > globalThis.innerHeight / 2) element.scrollIntoView({ block: 'start' });
    const heading = element.querySelector<globalThis.HTMLElement>('h2, h3');
    if (!heading) return;
    heading.tabIndex = -1;
    heading.focus({ preventScroll: true });
  }, [id]);
  return panel;
}
