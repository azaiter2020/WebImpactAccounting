'use client';

import { X } from 'lucide-react';
import { useContext, useId, useLayoutEffect, useRef, useState, type ComponentRef, type FormEvent, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { DialogDepth, dialogOpened } from '../lib/open-dialogs';
import { useLocale } from './LocaleProvider';

/** The first box a person can fill in: where typing starts when the window opens. */
const FIRST_FIELD = ['input', 'select', 'textarea'].map((tag) => `.form-dialog-body ${tag}:not([disabled]):not([type="hidden"]):not([type="file"])`).join(', ');

/**
 * A window over the page for adding or changing a record. The page behind waits until it is
 * closed. Render it while the form is open; `onClose` is what the form's own Cancel does.
 * The cross and Esc ask first when something has been typed; a click beside it does nothing.
 * It is drawn at the end of the page's main part, so it may be opened from inside a table row.
 */
export function FormDialog({ title, onClose, children }: { title: ReactNode; onClose: () => void; children: ReactNode }) {
  const { t } = useLocale();
  const depth = useContext(DialogDepth) + 1;
  const titleId = useId();
  const dialog = useRef<ComponentRef<'dialog'>>(null);
  const messages = useRef<ComponentRef<'div'>>(null);
  const keep = useRef<ComponentRef<'button'>>(null);
  const typed = useRef(false);
  const [asking, setAsking] = useState(false);

  useLayoutEffect(() => {
    const element = dialog.current!;
    element.showModal();
    element.querySelector<globalThis.HTMLElement>(FIRST_FIELD)?.focus();
    const forget = dialogOpened({ depth, messages: messages.current! });
    return () => { forget(); element.close(); };
  }, [depth]);
  useLayoutEffect(() => { if (asking) keep.current?.focus(); }, [asking]);

  const leave = () => { if (typed.current) setAsking(true); else onClose(); };
  // A window opened from inside this one is its own: what is typed there is not typed here.
  const noteTyping = (event: FormEvent<globalThis.HTMLDialogElement>) => {
    if (event.currentTarget.contains(event.target as globalThis.Node)) typed.current = true;
  };

  return createPortal(
    <DialogDepth.Provider value={depth}>
      <dialog ref={dialog} className="form-dialog" aria-labelledby={titleId} onInput={noteTyping} onChange={noteTyping}
        onCancel={(event) => { if (event.target !== event.currentTarget) return; event.preventDefault(); leave(); }}
        // The browser may close it by itself when Esc is pressed again and again.
        onClose={(event) => { if (event.target === event.currentTarget && !event.currentTarget.open) onClose(); }}>
        <div className="form-dialog-head">
          <h2 id={titleId}>{title}</h2>
          <button type="button" className="icon-button" aria-label={t('dlg.close')} onClick={leave}><X size={18} aria-hidden="true" /></button>
        </div>
        {asking && (
          <div className="form-dialog-ask" role="group" aria-label={t('dlg.unsaved')}>
            <span className="warning-text">{t('dlg.unsaved')}</span>
            <button type="button" className="button danger small" onClick={onClose}>{t('dlg.discard')}</button>
            <button ref={keep} type="button" className="button secondary small" onClick={() => setAsking(false)}>{t('dlg.keep')}</button>
          </div>
        )}
        <div ref={messages} className="form-dialog-messages" />
        <div className="form-dialog-body">{children}</div>
      </dialog>
    </DialogDepth.Provider>,
    globalThis.document.querySelector('main') ?? globalThis.document.body,
  );
}
