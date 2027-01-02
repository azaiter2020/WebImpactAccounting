'use client';

import { X } from 'lucide-react';
import { useContext, useId, useLayoutEffect, useRef, useState, type ComponentRef, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { DialogDepth, dialogOpened } from '../lib/open-dialogs';
import { useLocale } from './LocaleProvider';

/**
 * A window over the page that shows a record opened from a list or a link. What it shows brings its own
 * heading, which names the window; give `title` when it has none. Render it while the record is open.
 * The cross and Esc close it, after asking when the caller says something is `unsaved`; a click beside it does
 * nothing. Forms opened from it (FormDialog) come on top. `recordId`: a record that replaces
 * another in the open window is shown from its top.
 */
export function RecordDialog({ title, recordId, unsaved = false, onClose, children }: {
  title?: ReactNode; recordId?: string | undefined; unsaved?: boolean; onClose: () => void; children: ReactNode;
}) {
  const { t } = useLocale();
  const depth = useContext(DialogDepth) + 1;
  const titleId = useId();
  const dialog = useRef<ComponentRef<'dialog'>>(null);
  const messages = useRef<ComponentRef<'div'>>(null);
  const body = useRef<ComponentRef<'div'>>(null);
  const keep = useRef<ComponentRef<'button'>>(null);
  const [asking, setAsking] = useState(false);
  const titled = title !== undefined;

  useLayoutEffect(() => {
    const element = dialog.current!;
    element.showModal();
    const forget = dialogOpened({ depth, messages: messages.current!, record: true });
    return () => { forget(); element.close(); };
  }, [depth]);

  // The heading names the window and takes the focus once it is there: some records are still being read when it opens.
  useLayoutEffect(() => {
    const element = dialog.current!;
    body.current!.scrollTop = 0;
    let focused = false;
    const name = () => {
      const heading = element.querySelector<globalThis.HTMLElement>(titled ? '.form-dialog-head h2' : '.form-dialog-body h2, .form-dialog-body h3');
      if (!heading) return;
      if (!heading.id) heading.id = titleId;
      if (element.getAttribute('aria-labelledby') !== heading.id) element.setAttribute('aria-labelledby', heading.id);
      if (focused) return;
      focused = true;
      heading.tabIndex = -1;
      heading.focus({ preventScroll: true });
    };
    name();
    const watch = new globalThis.MutationObserver(name);
    watch.observe(body.current!, { childList: true, subtree: true });
    return () => watch.disconnect();
  }, [recordId, titleId, titled]);
  useLayoutEffect(() => { if (asking) keep.current?.focus(); }, [asking]);

  const leave = () => { if (unsaved) setAsking(true); else onClose(); };
  const cross = <button type="button" className="icon-button record-close" aria-label={t('dlg.close')} onClick={leave}><X size={18} aria-hidden="true" /></button>;

  return createPortal(
    <DialogDepth.Provider value={depth}>
      <dialog ref={dialog} className={titled ? 'form-dialog record-dialog' : 'form-dialog record-dialog untitled'}
        onCancel={(event) => { if (event.target !== event.currentTarget) return; event.preventDefault(); leave(); }}
        // The browser may close it by itself when Esc is pressed again and again.
        onClose={(event) => { if (event.target === event.currentTarget && !event.currentTarget.open) onClose(); }}>
        {titled ? <div className="form-dialog-head"><h2>{title}</h2>{cross}</div> : cross}
        {asking && (
          <div className="form-dialog-ask" role="group" aria-label={t('dlg.unsaved')}>
            <span className="warning-text">{t('dlg.unsaved')}</span>
            <button type="button" className="button danger small" onClick={onClose}>{t('dlg.discard')}</button>
            <button ref={keep} type="button" className="button secondary small" onClick={() => setAsking(false)}>{t('dlg.keep')}</button>
          </div>
        )}
        <div ref={messages} className="form-dialog-messages" />
        <div ref={body} className="form-dialog-body">{children}</div>
      </dialog>
    </DialogDepth.Provider>,
    globalThis.document.querySelector('main') ?? globalThis.document.body,
  );
}
