'use client';

import { useEffect, useRef, useState, type ComponentRef, type ReactNode } from 'react';
import { useLocale } from './LocaleProvider';

/**
 * A button for something that cannot be taken back: pressing it asks first, in its place.
 * The focus goes to the answer that changes nothing, and back to the button when it is chosen.
 */
export function ConfirmButton({ question, yes, no, onConfirm, className = 'button secondary', disabled = false, label, children }: {
  question: string;
  /** The answer that goes ahead (default: "Remove it") and the one that does not ("Keep it"). */
  yes?: string; no?: string;
  onConfirm: () => void; className?: string; disabled?: boolean;
  /** The button's name for screen readers, when it only shows an icon. */
  label?: string; children: ReactNode;
}) {
  const { t } = useLocale();
  const [asking, setAsking] = useState(false);
  const button = useRef<ComponentRef<'button'>>(null);
  const keep = useRef<ComponentRef<'button'>>(null);
  const answered = useRef(false);
  useEffect(() => {
    if (asking) keep.current?.focus();
    else if (answered.current) { answered.current = false; button.current?.focus(); }
  }, [asking]);
  const close = () => { answered.current = true; setAsking(false); };

  if (!asking) {
    return <button ref={button} className={className} type="button" disabled={disabled} aria-label={label} onClick={() => setAsking(true)}>{children}</button>;
  }
  return (
    <span className="confirm-inline" role="group" aria-label={question}
      onKeyDown={(event) => { if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); close(); } }}>
      <span className="warning-text">{question}</span>
      <button className="button danger small" type="button" disabled={disabled} onClick={() => { close(); onConfirm(); }}>{yes ?? t('mem.removeIt')}</button>
      <button ref={keep} className="button secondary small" type="button" onClick={close}>{no ?? t('mem.keepIt')}</button>
    </span>
  );
}
