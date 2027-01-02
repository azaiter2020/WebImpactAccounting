import { createContext, useContext, useState, useSyncExternalStore, type ReactNode } from 'react';
import { createPortal } from 'react-dom';

/** How many form windows a component is inside: 0 on the page itself. */
export const DialogDepth = createContext(0);

/** A window that is open, and the place at its top where the page's messages go. `record`: it shows a record, not a form. */
export interface OpenDialog { depth: number; messages: globalThis.Element; record?: boolean }

let open: OpenDialog[] = [];
const listeners = new Set<() => void>();
const tell = () => { for (const listener of listeners) listener(); };

/** Note a window that opened; call what it returns when it closes. */
export function dialogOpened(dialog: OpenDialog): () => void {
  open = [...open, dialog];
  tell();
  return () => { open = open.filter((d) => d !== dialog); tell(); };
}

/** The window on top of all others, if any. */
export const topDialog = (): OpenDialog | null => open.at(-1) ?? null;

const subscribe = (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener); }; };

/**
 * Where a message belongs. A page keeps the reason a save failed in its own message line, which
 * the open form window would cover: a message that appears while the window is open is shown at
 * the top of it instead. One that was already on the page when a form opened stays there; a record's
 * window takes that too, as it often opens together with what was done ("Saved").
 */
export function useMessagePlace(text: string): (message: ReactNode) => ReactNode {
  const depth = useContext(DialogDepth);
  const top = useSyncExternalStore(subscribe, topDialog, () => null);
  const over = top && top.depth > depth ? top : null;
  const [seen, setSeen] = useState<{ over: OpenDialog | null; before: string }>({ over: null, before: '' });
  if (over !== seen.over) setSeen({ over, before: text });
  else if (seen.before && text !== seen.before) setSeen({ over, before: '' });
  const moved = over !== null && over === seen.over && text !== '' && (over.record === true || text !== seen.before);
  return (message) => (moved ? createPortal(message, over.messages) : message);
}
