'use client';

import { ChevronDown, ChevronRight, History } from 'lucide-react';
import { useEffect, useState } from 'react';
import { errorText } from '../lib/api-error';
import { actionText, actorText, getAuditEvent, listAuditEvents, type AuditDetail, type AuditEvent } from '../lib/audit';
import { localTime as when } from '../lib/devices';
import { AuditEventDetail } from './AuditEventDetail';
import { useLocale } from './LocaleProvider';

/**
 * The audit history of one record (a journal, an invoice...): who changed it, when, and
 * what changed, newest first. Shown only to people who may read the audit trail, and
 * loaded only when opened.
 */
export function RecordHistory({ token, subjectType, subjectId, canRead }: {
  token: string; subjectType: string; subjectId: string; canRead: boolean;
}) {
  const { t } = useLocale();
  const [shown, setShown] = useState(false);
  const [events, setEvents] = useState<AuditEvent[] | null>(null);
  const [open, setOpen] = useState<string | null>(null);
  const [details, setDetails] = useState<Record<string, AuditDetail>>({});
  const [error, setError] = useState('');

  useEffect(() => {
    setEvents(null);
    setOpen(null);
    setError('');
  }, [subjectId]);

  useEffect(() => {
    if (!shown || !token || events !== null) return;
    let live = true;
    listAuditEvents(token, { subjectType, subjectId, withFiles: true }).then(
      (page) => { if (live) setEvents(page.events); },
      (e) => { if (live) setError(errorText(e, t, t('aud.err.load'))); },
    );
    return () => { live = false; };
  }, [shown, token, subjectType, subjectId, events, t]);

  if (!canRead) return null;

  async function toggle(id: string) {
    if (open === id) {
      setOpen(null);
      return;
    }
    setOpen(id);
    if (details[id]) return;
    try {
      const detail = await getAuditEvent(token, id);
      setDetails((d) => ({ ...d, [id]: detail }));
    } catch (e) {
      setError(errorText(e, t, t('aud.err.load')));
    }
  }

  return (
    <section className="record-history" aria-label={t('aud.history')}>
      <button type="button" className="link-button" aria-expanded={shown} onClick={() => setShown((s) => !s)}>
        <History size={14} aria-hidden="true" /> {t(shown ? 'aud.historyHide' : 'aud.historyShow')}
      </button>
      {shown && (
        <>
          {error && <p className="error" role="alert">{error}</p>}
          {events === null && !error && <p className="muted">{t('aud.loading')}</p>}
          {events?.length === 0 && <p className="muted">{t('aud.historyNone')}</p>}
          {events && events.length > 0 && (
            <ul className="history-list">
              {events.map((event) => (
                <li key={event.id}>
                  <button type="button" className="history-row" aria-expanded={open === event.id} onClick={() => void toggle(event.id)}>
                    {open === event.id ? <ChevronDown size={14} aria-hidden="true" /> : <ChevronRight size={14} aria-hidden="true" className="flip-rtl" />}
                    <span className="nowrap muted">{when(event.timestamp)}</span>
                    <bdi>{actorText(event, t)}</bdi>
                    <span>{actionText(event, t)}</span>
                  </button>
                  {open === event.id && (details[event.id]
                    ? <AuditEventDetail detail={details[event.id]!} />
                    : <p className="muted">{t('aud.loading')}</p>)}
                </li>
              ))}
            </ul>
          )}
        </>
      )}
    </section>
  );
}
