'use client';

import { ChevronDown, ChevronRight, Download, History, Printer, ShieldCheck } from 'lucide-react';
import { Fragment, useCallback, useEffect, useState } from 'react';
import { AuditEventDetail } from '../../components/AuditEventDetail';
import { EmptyState } from '../../components/EmptyState';
import { useLocale } from '../../components/LocaleProvider';
import { PageHeader } from '../../components/PageHeader';
import { SessionNotice } from '../../components/SessionNotice';
import { Sidebar } from '../../components/Sidebar';
import { useSession } from '../../components/SessionProvider';
import { can } from '../../lib/access';
import { errorText } from '../../lib/api-error';
import {
  AUDIT_SUBJECTS, actionText, actorText, exportAuditCsv, getAuditEvent, listAuditEvents, saveText, subjectLabel,
  filtersFromQuery, verifyAuditChain, type ActionKind, type AuditDetail, type AuditEvent, type AuditFilters, type AuditResult,
} from '../../lib/audit';
import { localTime as when } from '../../lib/devices';
import { useLatest } from '../../lib/use-loads';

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
  // Read from the address on the first render in the browser (a link can ask for one person or one record).
  const [filters, setFilters] = useState<AuditFilters | null>(null);
  useEffect(() => { setFilters(filtersFromQuery(globalThis.location?.search ?? '')); }, []);
  const [events, setEvents] = useState<AuditEvent[] | null>(null);
  const [next, setNext] = useState<string | null>(null);
  const [open, setOpen] = useState<string | null>(null);
  const [details, setDetails] = useState<Record<string, AuditDetail>>({});
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState<{ ok: boolean; text: string } | null>(null);

  const begin = useLatest();
  const load = useCallback(async (cursor: string | null) => {
    if (!token || !filters) return;
    const latest = begin();
    setBusy(true);
    setError('');
    try {
      const page = await listAuditEvents(token, filters, cursor);
      if (!latest()) return;
      setEvents((shown) => (cursor && shown ? [...shown, ...page.events] : page.events));
      setNext(page.nextCursor);
    } catch (e) {
      if (!latest()) return;
      setError(errorText(e, t, t('aud.err.load')));
    } finally {
      if (latest()) setBusy(false);
    }
  }, [token, filters, t, begin]);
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
    if (!filters?.from || !filters.to) {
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

  const set = (change: Partial<AuditFilters>) => { setOpen(null); setFilters((f) => ({ ...(f ?? {}), ...change })); };
  const shownFilters: AuditFilters = filters ?? {};
  const person = shownFilters.actorId ? events?.find((e) => e.actorId === shownFilters.actorId) : undefined;

  return (
    <div className="shell">
      <Sidebar active="audit" />
      <main className="main">
        <PageHeader screen="audit" title="Audit trail" actionsClassName="no-print" actions={(
          <>
            <button type="button" className="button secondary" disabled={!events || events.length === 0} onClick={() => globalThis.print()}>
              <Printer size={16} aria-hidden="true" /> {t('report.print')}
            </button>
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
          <div className="filters audit-filters no-print">
            <label>
              <span>{t('aud.f.kind')}</span>
              <select value={shownFilters.actionKind} onChange={(e) => set({ actionKind: e.target.value as ActionKind | '' })}>
                <option value="">{t('aud.f.all')}</option>
                {KINDS.map((k) => <option key={k} value={k}>{t(`aud.kind.${k}`)}</option>)}
              </select>
            </label>
            <label>
              <span>{t('aud.f.record')}</span>
              <select value={shownFilters.subjectType} onChange={(e) => set({ subjectType: e.target.value })}>
                <option value="">{t('aud.f.all')}</option>
                {[...AUDIT_SUBJECTS].sort((a, b) => subjectLabel(a, t).localeCompare(subjectLabel(b, t))).map((s) => (
                  <option key={s} value={s}>{subjectLabel(s, t)}</option>
                ))}
              </select>
            </label>
            <label>
              <span>{t('aud.f.result')}</span>
              <select value={shownFilters.result} onChange={(e) => set({ result: e.target.value as AuditResult | '' })}>
                <option value="">{t('aud.f.all')}</option>
                {RESULTS.map((r) => <option key={r} value={r}>{t(`aud.result.${r}`)}</option>)}
              </select>
            </label>
            <label>
              <span>{t('aud.f.from')}</span>
              <input type="date" value={shownFilters.from} max={shownFilters.to || undefined} onChange={(e) => set({ from: e.target.value })} />
            </label>
            <label>
              <span>{t('aud.f.to')}</span>
              <input type="date" value={shownFilters.to} min={shownFilters.from || undefined} onChange={(e) => set({ to: e.target.value })} />
            </label>
          </div>
          <p className="muted no-print">{t('aud.intro')}</p>
          {events && events.length > 0 && (
            <p className="print-only muted">
              {[
                shownFilters.actionKind ? `${t('aud.f.kind')}: ${t(`aud.kind.${shownFilters.actionKind}`)}` : null,
                shownFilters.subjectType ? `${t('aud.f.record')}: ${subjectLabel(shownFilters.subjectType, t)}` : null,
                shownFilters.result ? `${t('aud.f.result')}: ${t(`aud.result.${shownFilters.result}`)}` : null,
                shownFilters.from ? `${t('aud.f.from')}: ${shownFilters.from}` : null,
                shownFilters.to ? `${t('aud.f.to')}: ${shownFilters.to}` : null,
              ].filter(Boolean).join(' · ') || t('aud.printAll')}
              {' · '}{t(next ? 'aud.printSomeCount' : 'aud.printCount', { count: String(events.length) })}
            </p>
          )}
          {(shownFilters.actorId || shownFilters.subjectId) && (
            <p className="audit-scope">
              {shownFilters.actorId
                ? t('aud.byPerson', { name: `\u2068${person ? actorText(person, t) : t('aud.onePerson')}\u2069` })
                : t('aud.oneRecord')}
              {' '}<button type="button" className="link-button no-print" onClick={() => { setOpen(null); setFilters((f) => { const { actorId: _a, subjectId: _s, ...rest } = f ?? {}; return rest; }); }}>{t('aud.showAll')}</button>
            </p>
          )}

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
                            <button type="button" className="icon-button no-print" aria-expanded={isOpen}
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
                            <td colSpan={5}>{detail ? <AuditEventDetail detail={detail} /> : <p className="muted">{t('aud.loading')}</p>}</td>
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
            <div className="actions no-print">
              <button type="button" className="button secondary" disabled={busy} onClick={() => void load(next)}>{t('aud.more')}</button>
            </div>
          )}
        </section>
      </main>
    </div>
  );
}
