'use client';

import { errorText } from '../lib/api-error';
import { Download, FileText, Paperclip, Trash2 } from 'lucide-react';
import { ChangeEvent, DragEvent, useCallback, useEffect, useRef, useState } from 'react';
import {
  ATTACHMENT_ACCEPT, attachmentProblem, attachmentsRemovable, deleteAttachment, downloadAttachment, fileSize, listAttachments, uploadAttachment,
  type Attachment, type OwnerType,
} from '../lib/attachments';
import { useLocale } from './LocaleProvider';


/**
 * The files on one journal or document: list and download them, attach more (picked or
 * dropped), and remove them while the record is still a draft.
 */
export function AttachmentsPanel({ token, entityId, ownerType, ownerId, status, canRead, canAttach, canRemove, onCount }: {
  token: string | null; entityId: string; ownerType: OwnerType; ownerId: string; status: string;
  canRead: boolean; canAttach: boolean; canRemove: boolean;
  /** Told how many files the record has each time the list loads (after an upload or a removal too). */
  onCount?: (count: number) => void;
}) {
  const { t, locale } = useLocale();
  const [files, setFiles] = useState<Attachment[] | null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [dragging, setDragging] = useState(false);
  const picker = useRef<globalThis.HTMLInputElement>(null);
  const removable = canRemove && attachmentsRemovable(ownerType, status);

  const reload = useCallback(async () => {
    try {
      const list = await listAttachments(token, entityId, ownerType, ownerId);
      setFiles(list);
      onCount?.(list.length);
    } catch (e) {
      setFiles([]);
      setError(errorText(e, t, t('att.loadFailed')));
    }
  }, [token, entityId, ownerType, ownerId, t, onCount]);

  useEffect(() => {
    setFiles(null);
    setError('');
    if (canRead) void reload();
  }, [canRead, reload]);

  if (!canRead) return null;

  async function attach(list: globalThis.FileList | globalThis.File[]) {
    setError('');
    const chosen = [...list];
    for (const file of chosen) {
      const problem = attachmentProblem(file);
      if (problem) {
        setError(t(`att.problem.${problem}`, { name: file.name }));
        return;
      }
    }
    setBusy(true);
    try {
      for (const file of chosen) await uploadAttachment(token, entityId, ownerType, ownerId, file);
    } catch (e) {
      setError(errorText(e, t, t('att.uploadFailed')));
    } finally {
      setBusy(false);
      await reload();
    }
  }

  async function save(file: Attachment) {
    setError('');
    try {
      const blob = await downloadAttachment(token, entityId, file.id);
      const url = globalThis.URL.createObjectURL(blob);
      const link = globalThis.document.createElement('a');
      link.href = url;
      link.download = file.fileName;
      globalThis.document.body.append(link);
      link.click();
      link.remove();
      setTimeout(() => globalThis.URL.revokeObjectURL(url), 10_000);
    } catch (e) {
      setError(errorText(e, t, t('att.downloadFailed')));
    }
  }

  async function remove(file: Attachment) {
    if (!globalThis.confirm(t('att.confirmRemove', { name: file.fileName }))) return;
    setError('');
    setBusy(true);
    try {
      await deleteAttachment(token, entityId, file.id);
    } catch (e) {
      setError(errorText(e, t, t('att.removeFailed')));
    } finally {
      setBusy(false);
      await reload();
    }
  }

  const picked = (event: ChangeEvent<globalThis.HTMLInputElement>) => {
    if (event.target.files?.length) void attach(event.target.files);
    event.target.value = '';
  };
  const dropped = (event: DragEvent) => {
    event.preventDefault();
    setDragging(false);
    if (canAttach && !busy && event.dataTransfer.files.length) void attach(event.dataTransfer.files);
  };
  const when = (at: string) => at.slice(0, 16).replace('T', ' ');

  return (
    <section
      className={`attachments${dragging ? ' dragging' : ''}`}
      aria-labelledby={`att-${ownerId}`}
      onDragOver={canAttach ? (e) => { e.preventDefault(); setDragging(true); } : undefined}
      onDragLeave={canAttach ? () => setDragging(false) : undefined}
      onDrop={canAttach ? dropped : undefined}
    >
      <div className="attachments-head">
        <h3 id={`att-${ownerId}`}><Paperclip size={15} aria-hidden /> {t('att.title')}{files && files.length > 0 ? ` (${files.length})` : ''}</h3>
        {canAttach && (
          <>
            <input ref={picker} type="file" multiple accept={ATTACHMENT_ACCEPT} hidden onChange={picked} data-testid="attach-input" />
            <button className="button secondary" type="button" disabled={busy} onClick={() => picker.current?.click()}>
              {busy ? t('att.working') : t('att.attach')}
            </button>
          </>
        )}
      </div>
      {error && <p className="error" role="alert">{error}</p>}
      {files === null ? (
        <p className="muted">{t('att.loading')}</p>
      ) : files.length === 0 ? (
        <p className="muted">{canAttach ? t('att.noneDrop') : t('att.none')}</p>
      ) : (
        <ul className="attachment-list">
          {files.map((file) => (
            <li key={file.id}>
              <FileText size={16} aria-hidden className="attachment-icon" />
              <span className="attachment-name">
                <button className="link" type="button" onClick={() => void save(file)} title={t('att.download')}>
                  <bdi dir={locale === 'ar' ? 'rtl' : 'ltr'}>{file.fileName}</bdi>
                </button>
                <span className="muted">
                  {t('att.meta', { size: fileSize(file.fileSize, locale), when: when(file.uploadedAt), who: file.uploadedByEmail ?? '' })}
                </span>
              </span>
              <button className="icon-button" type="button" onClick={() => void save(file)} aria-label={t('att.downloadName', { name: file.fileName })}>
                <Download size={15} aria-hidden />
              </button>
              {removable && (
                <button className="icon-button" type="button" disabled={busy} onClick={() => void remove(file)}
                  aria-label={t('att.removeName', { name: file.fileName })}>
                  <Trash2 size={15} aria-hidden />
                </button>
              )}
            </li>
          ))}
        </ul>
      )}
      {canAttach && files && files.length > 0 && !removable && <p className="muted small">{t('att.kept')}</p>}
    </section>
  );
}
