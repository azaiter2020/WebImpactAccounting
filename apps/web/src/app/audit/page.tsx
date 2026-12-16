'use client';

import { ChevronDown, ChevronRight, Download, History, ShieldCheck } from 'lucide-react';
import { Fragment, useCallback, useEffect, useState } from 'react';
import { EmptyState } from '../../components/EmptyState';
import { useLocale } from '../../components/LocaleProvider';
import { PageHeader } from '../../components/PageHeader';
import { SessionNotice } from '../../components/SessionNotice';
import { Sidebar } from '../../components/Sidebar';
import { useSession } from '../../components/SessionProvider';
import { can } from '../../lib/access';
import { errorText } from '../../lib/api-error';
import {
  AUDIT_SUBJECTS, actionText, actorText, changedFields, exportAuditCsv, getAuditEvent, listAuditEvents, saveText, subjectLabel, valueText,
  verifyAuditChain, type ActionKind, type AuditDetail, type AuditEvent, type AuditFilters, type AuditResult,
} from '../../lib/audit';
import { localTime as when } from '../../lib/devices';

const KINDS: ActionKind[] = ['insert', 'update', 'delete', 'auth'];
const RESULTS: AuditResult[] = ['SUCCESS', 'FAILURE', 'DENIED'];
const RESULT_CLASS: Record<string, string> = { FAILURE: 'status danger', DENIED: 'status warning' };

/**
 * The audit trail: every change to the company's records, sign-ins and security events,
 * newest first. Each event opens to who acted, from where, and the fields before and
 * after. The hash chain can be checked here, and a period exported as CSV.
 */
export default function AuditPage() {
  const { token, access } = useSession();
  const { t } = useLocale();
  const mayExport = can(access, 'exportAudit');
  const [filters, setFilters] = useState<AuditFilters>({ actionKind: '', subjectType: '', result: '', from: '', to: '' });
  const [events, setEvents] = useState<AuditEvent[] | null>(null);
  const [next, setNext] = useState<string | null>(null);
  const [open, setOpen] = useState<string | null>(null);
  const [details, setDetails] = useState<Record<string, AuditDetail>>({});
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState<{ ok: boolean; text: string } | null>(null);

  const load = useCallback(async (cursor: string | null) => {
    if (!token) return;
    setBusy(true);
    setError('');
    try {
      const page = await listAuditEvents(token, filters, cursor);
      setEvents((shown) => (cursor && shown ? [...shown, ...page.events] : page.events));
      setNext(page.nextCursor);
    } catch (e) {
      setError(errorText(e, t, t('aud.err.load')));
    } finally {
      setBusy(false);
    }
  }, [token, filters, t]);
  useEffect(() => { void load(null); }, [load]);

  async function toggle(event: AuditEvent) {
    if (open === event.id) {
      setOpen(null);
      return;
    }
    setOpen(event.id);
    if (details[event.id]) return;
    try {
      const detail = await getAuditEvent(token, event.id);
      setDetails((d) => ({ ...d, [event.id]: detail }));
    } catch (e) {
      setError(errorText(e, t, t('aud.err.load')));
    }
  }

  async function verify() {
    setBusy(true);
    setNotice(null);
    try {
      const res = await verifyAuditChain(token);
      setNotice(res.valid
        ? { ok: true, text: t('aud.chainOk', { count: res.checked }) }
        : { ok: false, text: t('aud.chainBroken', { count: res.checked, id: res.firstInvalidId ?? '' }) });
    } catch (e) {
      setError(errorText(e, t, t('aud.err.verify')));
    } finally {
      setBusy(false);
    }
  }

  async function exportCsv() {
    if (!filters.from || !filters.to) {
      setError(t('aud.exportDates'));
      return;
    }
    setBusy(true);
    setError('');
    try {
      const file = await exportAuditCsv(token, filters.from, filters.to);
      saveText(file.filename, file.data);
    } catch (e) {
      setError(errorText(e, t, t('aud.err.export')));
    } finally {
      setBusy(false);
    }
  }

  const set = (change: Partial<AuditFilters>) => { setOpen(null); setFilters((f) => ({ ...f, ...change })); };

  return (
    <div className="shell">
      <Sidebar active="audit" />
      <main className="main">
        <PageHeader screen="audit" title="Audit trail" actions={(
          <>
            <button type="button" className="button secondary" disabled={busy} onClick={() => void verify()}>
              <ShieldCheck size={16} aria-hidden="true" /> {t('aud.verify')}
            </button>
            {mayExport && (
              <button type="button" className="button secondary" disabled={busy} onClick={() => void exportCsv()}>
                <Download size={16} aria-hidden="true" /> {t('aud.export')}
              </button>
            )}
          </>
        )} />

        <SessionNotice needsEntity={false} />
        {error && <p className="error" role="alert">{error}</p>}
        {notice && <p className={notice.ok ? 'success' : 'error'} role="status">{notice.text}</p>}

        <section className="panel">
          <div className="filters audit-filters">
            <label>
              <span>{t('aud.f.kind')}</span>
              <select value={filters.actionKind} onChange={(e) => set({ actionKind: e.target.value as ActionKind | '' })}>
                <option value="">{t('aud.f.all')}</option>
                {KINDS.map((k) => <option key={k} value={k}>{t(`aud.kind.${k}`)}</option>)}
              </select>
            </label>
            <label>
              <span>{t('aud.f.record')}</span>
              <select value={filters.subjectType} onChange={(e) => set({ subjectType: e.target.value })}>
                <option value="">{t('aud.f.all')}</option>
                {[...AUDIT_SUBJECTS].sort((a, b) => subjectLabel(a, t).localeCompare(subjectLabel(b, t))).map((s) => (
                  <option key={s} value={s}>{subjectLabel(s, t)}</option>
                ))}
              </select>
            </label>
            <label>
              <span>{t('aud.f.result')}</span>
              <select value={filters.result} onChange={(e) => set({ result: e.target.value as AuditResult | '' })}>
                <option value="">{t('aud.f.all')}</option>
                {RESULTS.map((r) => <option key={r} value={r}>{t(`aud.result.${r}`)}</option>)}
              </select>
            </label>
            <label>
              <span>{t('aud.f.from')}</span>
              <input type="date" value={filters.from} max={filters.to || undefined} onChange={(e) => set({ from: e.target.value })} />
            </label>
            <label>
              <span>{t('aud.f.to')}</span>
              <input type="date" value={filters.to} min={filters.from || undefined} onChange={(e) => set({ to: e.target.value })} />
            </label>
          </div>
          <p className="muted">{t('aud.intro')}</p>

          {events === null && !error && <p className="muted">{t('aud.loading')}</p>}
          {events?.length === 0 && <EmptyState icon={History} title={t('aud.none')}>{t('aud.noneBody')}</EmptyState>}
          {events && events.length > 0 && (
            <div className="table-wrap">
              <table className="audit-table">
                <thead>
                  <tr>
                    <th aria-label={t('aud.col.open')} /><th>{t('aud.col.when')}</th><th>{t('aud.col.who')}</th><th>{t('aud.col.what')}</th><th>{t('aud.col.result')}</th>
                  </tr>
                </thead>
                <tbody>
                  {events.map((event) => {
                    const isOpen = open === event.id;
                    const detail = details[event.id];
                    return (
                      <Fragment key={event.id}>
                        <tr className={isOpen ? 'audit-open' : undefined}>
                          <td>
                            <button type="button" className="icon-button" aria-expanded={isOpen}
                              aria-label={t(isOpen ? 'aud.close' : 'aud.open')} onClick={() => void toggle(event)}>
                              {isOpen ? <ChevronDown size={16} aria-hidden="true" /> : <ChevronRight size={16} aria-hidden="true" className="flip-rtl" />}
                            </button>
                          </td>
                          <td className="nowrap">{when(event.timestamp)}</td>
                          <td><bdi>{actorText(event, t)}</bdi></td>
                          <td>{actionText(event, t)}</td>
                          <td>{event.result === 'SUCCESS'
                            ? <span className="muted">{t('aud.result.SUCCESS')}</span>
                            : <span className={RESULT_CLASS[event.result]}>{t(`aud.result.${event.result}`)}{event.errorCode ? ` (${event.errorCode})` : ''}</span>}</td>
                        </tr>
                        {isOpen && (
                          <tr className="audit-detail">
                            <td colSpan={5}>{detail ? <EventDetail detail={detail} /> : <p className="muted">{t('aud.loading')}</p>}</td>
                          </tr>
                        )}
                      </Fragment>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
          {next && (
            <div className="actions">
              <button type="button" className="button secondary" disabled={busy} onClick={() => void load(next)}>{t('aud.more')}</button>
            </div>
          )}
        </section>
      </main>
    </div>
  );
}

function EventDetail({ detail }: { detail: AuditDetail }) {
  const { t } = useLocale();
  const fields = changedFields(detail);
  const showBefore = detail.beforeState !== null;
  const showAfter = detail.afterState !== null;
  const facts: Array<[string, string | null]> = [
    [t('aud.d.email'), detail.actorEmail],
    [t('aud.d.ip'), detail.actorIp],
    [t('aud.d.device'), detail.actorUserAgent],
    [t('aud.d.record'), detail.subjectId],
    [t('aud.d.request'), detail.correlationId],
    [t('aud.d.sequence'), String(detail.sequence)],
  ];
  const metadata = Object.entries(detail.metadata ?? {});
  return (
    <div className="audit-event">
      <dl className="audit-facts">
        {facts.filter(([, v]) => v).map(([k, v]) => (
          <Fragment key={k}><dt>{k}</dt><dd><bdi dir="ltr">{v}</bdi></dd></Fragment>
        ))}
        {metadata.map(([k, v]) => (
          <Fragment key={`m-${k}`}><dt><bdi dir="ltr">{k}</bdi></dt><dd><bdi dir="ltr">{valueText(v)}</bdi></dd></Fragment>
        ))}
      </dl>
      {fields.length === 0 ? <p className="muted">{t('aud.noFields')}</p> : (
        <table className="audit-fields">
          <thead>
            <tr>
              <th>{t('aud.col.field')}</th>
              {showBefore && <th>{t('aud.col.before')}</th>}
              {showAfter && <th>{t('aud.col.after')}</th>}
            </tr>
          </thead>
          <tbody>
            {fields.map((f) => (
              <tr key={f.field}>
                <td><code dir="ltr">{f.field}</code></td>
                {showBefore && <td><bdi dir="ltr">{valueText(f.before)}</bdi></td>}
                {showAfter && <td><bdi dir="ltr">{valueText(f.after)}</bdi></td>}
              </tr>
            ))}
          </tbody>
        </table>
      )}
      <p className="muted audit-hash"><bdi dir="ltr">{t('aud.hash')}: {detail.rowHash}</bdi></p>
    </div>
  );
}
