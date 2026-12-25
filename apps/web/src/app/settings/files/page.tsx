'use client';

import { Paperclip, Printer, Search } from 'lucide-react';
import Link from 'next/link';
import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { EmptyState } from '../../../components/EmptyState';
import { useLocale } from '../../../components/LocaleProvider';
import { PageHeader } from '../../../components/PageHeader';
import { SessionNotice } from '../../../components/SessionNotice';
import { Sidebar } from '../../../components/Sidebar';
import { useSession } from '../../../components/SessionProvider';
import { errorText } from '../../../lib/api-error';
import {
  OWNER_TYPES, downloadAttachment, fileSize, listFileRegister, ownerHref, type FileRegister, type OwnerType, type RegisterFile,
} from '../../../lib/attachments';
import { localTime as when } from '../../../lib/devices';
import { localToday } from '../../../lib/periods';

const PAGE = 100;

/**
 * Settings › Attached files: every file attached to the company's records
 * (journals, invoices, orders, customers, projects, bank statements…), newest
 * first, with the record it belongs to. Files are added and removed on the
 * record itself; here they are found, downloaded and printed as a list.
 */
export default function FileRegisterPage() {
  const { token, entityId } = useSession();
  const { t, locale } = useLocale();
  const [ownerType, setOwnerType] = useState<OwnerType | ''>('');
  const [typed, setTyped] = useState('');
  const [q, setQ] = useState('');
  const [list, setList] = useState<FileRegister | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const load = useCallback(async () => {
    if (!token || !entityId) return;
    setError('');
    try {
      setList(await listFileRegister(token, entityId, { ownerType, q, limit: PAGE }));
    } catch (e) {
      setError(errorText(e, t, t('files.err.load')));
    }
  }, [token, entityId, ownerType, q, t]);
  useEffect(() => { void load(); }, [load]);

  async function more() {
    if (!list || list.attachments.length === 0 || !entityId) return;
    setBusy(true);
    try {
      const next = await listFileRegister(token, entityId, { ownerType, q, limit: PAGE, before: list.attachments[list.attachments.length - 1]!.id });
      setList({ ...next, attachments: [...list.attachments, ...next.attachments] });
    } catch (e) {
      setError(errorText(e, t, t('files.err.load')));
    } finally {
      setBusy(false);
    }
  }

  async function save(file: RegisterFile) {
    if (!entityId) return;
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

  function search(event: FormEvent) {
    event.preventDefault();
    setQ(typed.trim());
  }

  const filtered = ownerType !== '' || q !== '';

  return (
    <div className="shell">
      <Sidebar active="files" />
      <main className="main">
        <PageHeader screen="files" title="Attached files" actionsClassName="no-print" actions={
          <button type="button" className="button secondary" disabled={!list || list.attachments.length === 0} onClick={() => globalThis.print()}>
            <Printer size={16} aria-hidden="true" /> {t('report.print')}
          </button>
        } />

        <SessionNotice />
        {error && <p className="error" role="alert">{error}</p>}

        <section className="panel">
          <form className="filters audit-filters no-print" role="search" onSubmit={search}>
            <label>
              <span>{t('files.f.kind')}</span>
              <select value={ownerType} onChange={(e) => setOwnerType(e.target.value as OwnerType | '')}>
                <option value="">{t('files.f.all')}</option>
                {OWNER_TYPES.map((type) => <option key={type} value={type}>{t(`att.owner.${type}`)}</option>)}
              </select>
            </label>
            <label>
              <span>{t('files.f.search')}</span>
              <input type="search" dir="auto" value={typed} maxLength={200} placeholder={t('files.f.searchHint')} onChange={(e) => setTyped(e.target.value)} />
            </label>
            <div className="outbox-search-button">
              <button type="submit" className="button secondary"><Search size={15} aria-hidden="true" /> {t('files.f.find')}</button>
            </div>
          </form>
          <p className="muted no-print">{t('files.intro')}</p>
          {list && list.attachments.length > 0 && (
            <p className="print-only muted">
              {[
                t('lst.printAsOf', { date: localToday(new Date()) }),
                ownerType ? `${t('files.f.kind')}: ${t(`att.owner.${ownerType}`)}` : null,
                q ? `${t('files.f.search')}: ${q}` : null,
                list.more ? t('files.printSomeCount', { count: String(list.attachments.length) }) : t('lst.printCount', { count: String(list.attachments.length) }),
              ].filter(Boolean).join(' · ')}
            </p>
          )}

          {list === null && !error && entityId && <p className="muted">{t('files.loading')}</p>}
          {list?.attachments.length === 0 && (
            <EmptyState icon={Paperclip} title={filtered ? t('files.noneFound') : t('files.none')}>
              {filtered ? t('files.noneFoundBody') : t('files.noneBody')}
            </EmptyState>
          )}
          {list && list.attachments.length > 0 && (
            <div className="table-wrap">
              <table>
                <thead>
                  <tr>
                    <th>{t('files.col.file')}</th><th>{t('files.col.record')}</th><th className="number">{t('files.col.size')}</th>
                    <th>{t('files.col.by')}</th><th>{t('files.col.when')}</th>
                  </tr>
                </thead>
                <tbody>
                  {list.attachments.map((file) => {
                    const href = ownerHref(file.ownerType, file.ownerId);
                    return (
                      <tr key={file.id}>
                        <td>
                          <button className="link" type="button" onClick={() => void save(file)} title={t('att.download')}>
                            <bdi dir="auto">{file.fileName}</bdi>
                          </button>
                        </td>
                        <td>
                          <span className="muted">{t(`att.owner.${file.ownerType}`)}</span>{' '}
                          {file.reference === null
                            ? <span className="muted">{t('files.gone')}</span>
                            : href ? <Link href={href}><bdi>{file.reference}</bdi></Link> : <bdi>{file.reference}</bdi>}
                        </td>
                        <td className="number nowrap">{fileSize(file.fileSize, locale)}</td>
                        <td><bdi dir="ltr">{file.uploadedByEmail ?? ''}</bdi></td>
                        <td className="nowrap">{when(file.uploadedAt)}</td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
          {list?.more && (
            <div className="actions no-print">
              <button type="button" className="button secondary" disabled={busy} onClick={() => void more()}>{t('files.more')}</button>
            </div>
          )}
        </section>
      </main>
    </div>
  );
}
