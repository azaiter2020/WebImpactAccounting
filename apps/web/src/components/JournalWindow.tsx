'use client';

import { usePathname } from 'next/navigation';
import { useEffect, useState } from 'react';
import { AttachmentsPanel } from './AttachmentsPanel';
import { JournalDetail } from './JournalDetail';
import { useLocale } from './LocaleProvider';
import { RecordDialog } from './RecordDialog';
import { RecordHistory } from './RecordHistory';
import { useSession } from './SessionProvider';
import { can, canOpen } from '../lib/access';
import { errorText } from '../lib/api-error';
import { listAccounts, type Account } from '../lib/fx-revaluation';
import { linkedJournal } from '../lib/journal-link';
import { getJournal, hasDimensions, type Journal } from '../lib/journals';
import { loadTagLists, type TagLists } from '../lib/structure';

/**
 * Links to a journal (/journals?id=…), from an invoice, a payment, a report and so on, open it in a window over
 * the screen the reader is on, so their place is kept. On the journals screen itself, in a new tab, or for
 * someone who may not read journals, a link stays a link.
 */
export function JournalWindow() {
  const { token, entityId, access, session } = useSession();
  const { locale, t } = useLocale();
  const pathname = usePathname();
  const [id, setId] = useState<string | null>(null);
  const [journal, setJournal] = useState<Journal | null>(null);
  const [error, setError] = useState('');
  const [accounts, setAccounts] = useState<Account[] | null>(null);
  const [tags, setTags] = useState<TagLists | null>(null);
  const mayRead = !!token && !!entityId && pathname !== '/journals' && canOpen('/journals', access);

  useEffect(() => { setId(null); }, [pathname, entityId]);

  useEffect(() => {
    if (!mayRead) return;
    const onClick = (event: globalThis.MouseEvent) => {
      if (event.defaultPrevented || event.button !== 0 || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
      const link = (event.target as globalThis.Element | null)?.closest?.('a');
      const found = link && !link.target && !link.hasAttribute('data-screen') ? linkedJournal(link.href, globalThis.location.origin) : null;
      if (!found) return;
      // Before the link's own handler, which then leaves it alone.
      event.preventDefault();
      setId(found);
    };
    globalThis.document.addEventListener('click', onClick, true);
    return () => globalThis.document.removeEventListener('click', onClick, true);
  }, [mayRead]);

  useEffect(() => {
    setError('');
    if (!id || !token) { setJournal(null); return; }
    let current = true;
    getJournal(token, id).then((j) => { if (current) setJournal(j); }, (e: unknown) => { if (current) { setJournal(null); setError(errorText(e, t, t('fail.loadTheJournal'))); } });
    return () => { current = false; };
  }, [id, token, t]);

  // The accounts' Arabic names, and the names of what lines are tagged with.
  useEffect(() => { setAccounts(null); setTags(null); }, [entityId]);
  const needsAccounts = journal !== null && locale === 'ar' && accounts === null;
  const needsTags = journal !== null && tags === null && hasDimensions(journal.lines);
  useEffect(() => {
    if (!token || !entityId || !needsAccounts) return;
    let current = true;
    listAccounts(token, entityId).then((list) => { if (current) setAccounts(list); }, () => { /* Then the English names stay. */ });
    return () => { current = false; };
  }, [token, entityId, needsAccounts]);
  useEffect(() => {
    if (!token || !entityId || !needsTags) return;
    let current = true;
    loadTagLists(token, entityId, access).then((found) => { if (current) setTags(found); }, () => { /* The tags show as … */ });
    return () => { current = false; };
  }, [token, entityId, access, needsTags]);

  const close = () => setId(null);
  if (!id || !entityId) return null;
  if (!journal) {
    return <RecordDialog title={t('jr.journal')} onClose={close}>{error ? <p className="error" role="alert">{error}</p> : <p className="muted" role="status">{t('jr.loading')}</p>}</RecordDialog>;
  }
  return (
    <JournalDetail reading journal={journal} access={access} userId={session?.user?.id ?? null} accounts={accounts} dimensions={tags} locale={locale} t={t}
      onOpen={setId} onClose={close}
      files={(
        <>
          <AttachmentsPanel token={token} entityId={entityId} ownerType="journal" ownerId={journal.id} status={journal.status}
            canRead={can(access, 'readAttachments')} canAttach={can(access, 'attachFiles')} canRemove={can(access, 'removeAttachments')} />
          <RecordHistory token={token} subjectType="journal_header" subjectId={journal.id} canRead={can(access, 'readAudit')} />
        </>
      )} />
  );
}
