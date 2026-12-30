'use client';

import { useEffect, useRef, useState, type ReactNode } from 'react';

/**
 * A part of a long screen that loads its own data: put on the page once the reader comes within
 * about a screen of it, so what is far below is not fetched for someone who never goes there.
 * Until then its heading stands in its place, so the outline of the page and a search for the
 * heading still work. `onNear` is for data the screen itself loads for this part. `hold` it while
 * what stands above is still loading: until then the page is short, and everything looks near.
 */
export function WhenNear({ title, hold = false, onNear, children }: { title: string; hold?: boolean; onNear?: () => void; children: ReactNode }) {
  const [near, setNear] = useState(false);
  const place = useRef<globalThis.HTMLElement>(null);
  const told = useRef(onNear);
  useEffect(() => { told.current = onNear; });

  useEffect(() => {
    if (near || hold || !place.current) return;
    const show = () => { setNear(true); told.current?.(); };
    const watcher = new globalThis.IntersectionObserver((seen) => { if (seen.some((s) => s.isIntersecting)) show(); }, { rootMargin: '800px 0px' });
    watcher.observe(place.current);
    return () => watcher.disconnect();
  }, [near, hold]);

  if (near) return children;
  return <section ref={place} className="panel waiting"><h2>{title}</h2></section>;
}
