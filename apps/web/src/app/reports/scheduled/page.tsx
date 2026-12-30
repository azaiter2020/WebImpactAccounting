'use client';

import { CalendarClock, Pause, Pencil, Play, Plus, Printer, X } from 'lucide-react';
import { useCallback, useEffect, useMemo, useState, type FormEvent } from 'react';
import { LoadProblem } from '../../../components/LoadProblem';
import { AppLink } from '../../../components/AppLink';
import { useLocale } from '../../../components/LocaleProvider';
import { PageHeader } from '../../../components/PageHeader';
import { SessionNotice } from '../../../components/SessionNotice';
import { Sidebar } from '../../../components/Sidebar';
import { useSession } from '../../../components/SessionProvider';
import { canOpen } from '../../../lib/access';
import { apiErrorOf, errorText } from '../../../lib/api-error';
import { screenLabel } from '../../../lib/navigation';
import { localToday } from '../../../lib/periods';
import {
  STATEMENTS, browserTimeZone, createSchedule, cronFor, definitionFor, definitionStatement, describeTiming, listDefinitions, listRuns,
  listSchedules, parseRecipients, timingOf, updateSchedule, weekdayName,
  type ReportDefinition, type ReportRun, type Schedule, type Statement, type Timing,
} from '../../../lib/report-schedules';
import { useLoads } from '../../../lib/use-loads';

const when = (at: string | null) => (at ? at.slice(0, 16).replace('T', ' ') : '—');

/** The statement (and key ratios) names, as the Reports menu has them. */
const STATEMENT_LABEL: Record<Statement, string> = {
  'balance-sheet': 'Balance sheet', 'profit-and-loss': 'Profit and loss', 'cash-flow': 'Cash flow', 'changes-in-equity': 'Changes in equity', kpis: 'Key ratios',
};

type Form = {
  statement: Statement; name: string; every: Timing['every']; weekday: number; day: number; time: string;
  timezone: string; recipients: string; attachCsv: boolean;
  /** Editing a schedule whose cron the screen has no words for: kept unless the time is changed. */
  customCron: string | null;
};
type Editor = { editing: Schedule | null; form: Form };

const RUN_TONE = { QUEUED: 'tone-info', PROCESSING: 'tone-info', COMPLETED: 'tone-success', FAILED: 'tone-danger' } as const;

function timingFromForm(form: Form): Timing {
  const [hour, minute] = form.time.split(':').map(Number) as [number, number];
  if (form.every === 'week') return { every: 'week', weekday: form.weekday, hour, minute };
  if (form.every === 'month') return { every: 'month', day: form.day, hour, minute };
  return { every: 'day', hour, minute };
}

/**
 * Scheduled reports: a company's financial statements run on a timetable (as
 * the person who set the schedule up) and their recipients are emailed when a
 * run is ready. Runs are saved; the figures stay in the app.
 */
export default function ScheduledReportsPage() {
  const { token, entityId, session, access } = useSession();
  const { locale, t } = useLocale();
  const [schedules, setSchedules] = useState<Schedule[] | null>(null);
  const [definitions, setDefinitions] = useState<ReportDefinition[]>([]);
  const [runs, setRuns] = useState<ReportRun[]>([]);
  const [editor, setEditor] = useState<Editor | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');

  const loads = useLoads();
  const { settle } = loads;

  const load = useCallback(async () => {
    if (!token) return;
    try {
      const [s, d, r] = await Promise.all([listSchedules(token), listDefinitions(token), settle('listRuns', listRuns(token), [] as ReportRun[])]);
      setSchedules(s);
      setDefinitions(d);
      setRuns(r);
    } catch (e) {
      setError(errorText(e, t, t('sched.err.load')));
    }
  }, [token, t, settle]);
  useEffect(() => { void load(); }, [load]);

  const definitionById = useMemo(() => new Map(definitions.map((d) => [d.id, d])), [definitions]);
  const statementName = (statement: Statement | null) => (statement ? screenLabel(statement, STATEMENT_LABEL[statement], locale) : '—');

  function open(schedule: Schedule | null) {
    setError('');
    setNotice('');
    if (!schedule) {
      setEditor({ editing: null, form: {
        statement: 'balance-sheet', name: '', every: 'week', weekday: 1, day: 1, time: '07:00',
        timezone: browserTimeZone(), recipients: session?.user?.email ?? '', attachCsv: false, customCron: null,
      } });
      return;
    }
    const timing = timingOf(schedule.cronExpression);
    const d = definitionById.get(schedule.reportDefinitionId);
    setEditor({ editing: schedule, form: {
      statement: (d && definitionStatement(d)) ?? 'balance-sheet',
      name: schedule.name,
      every: timing?.every ?? 'day',
      weekday: timing?.every === 'week' ? timing.weekday : 1,
      day: timing?.every === 'month' ? timing.day : 1,
      time: timing ? `${String(timing.hour).padStart(2, '0')}:${String(timing.minute).padStart(2, '0')}` : '07:00',
      timezone: schedule.timezone,
      recipients: schedule.recipients.join(', '),
      attachCsv: schedule.attachCsv === true,
      customCron: timing ? null : schedule.cronExpression,
    } });
  }

  const set = <K extends keyof Form>(key: K, value: Form[K]) =>
    setEditor((current) => (current ? { ...current, form: { ...current.form, [key]: value, ...(['every', 'weekday', 'day', 'time'].includes(key) ? { customCron: null } : {}) } } : current));

  async function save(event: FormEvent) {
    event.preventDefault();
    if (!editor || !token) return;
    const { form, editing } = editor;
    setBusy(true);
    setError('');
    setNotice('');
    try {
      const input = {
        name: form.name.trim() || statementName(form.statement),
        cronExpression: form.customCron ?? cronFor(timingFromForm(form)),
        timezone: form.timezone.trim(),
        recipients: parseRecipients(form.recipients),
        attachCsv: form.attachCsv,
      };
      let said: string;
      if (editing) {
        await updateSchedule(token, editing.id, input);
        said = t('sched.saved', { name: input.name });
      } else {
        if (!entityId) throw new Error(t('sched.err.entity'));
        const definitionId = await definitionFor(token, entityId, form.statement,
          `${STATEMENT_LABEL[form.statement]} — ${session?.entityName ?? entityId.slice(0, 8)}`, definitions);
        await createSchedule(token, definitionId, input);
        said = t('sched.added', { name: input.name });
      }
      setEditor(null);
      await load();
      setNotice(said);
    } catch (e) {
      setError(errorText(e, t, t('sched.err.save')));
    } finally {
      setBusy(false);
    }
  }

  async function toggle(schedule: Schedule) {
    if (!token) return;
    setBusy(true);
    setError('');
    setNotice('');
    try {
      await updateSchedule(token, schedule.id, { isActive: !schedule.isActive });
      await load();
      setNotice(t(schedule.isActive ? 'sched.paused' : 'sched.resumed', { name: schedule.name }));
    } catch (e) {
      setError(errorText(e, t, t('sched.err.save')));
    } finally {
      setBusy(false);
    }
  }

  const form = editor?.form;
  return (
    <div className="shell">
      <Sidebar active="scheduled-reports" />
      <main className="main">
        <PageHeader screen="scheduled-reports" title="Scheduled reports" actionsClassName="no-print" actions={<>
          <button type="button" className="button secondary" disabled={!schedules || schedules.length === 0} onClick={() => globalThis.print()}>
            <Printer size={16} aria-hidden="true" /> {t('report.print')}
          </button>
          {entityId && !editor && canOpen('/reports/scheduled', access) && <button type="button" className="button" onClick={() => open(null)}><Plus size={16} aria-hidden="true" /> {t('sched.new')}</button>}
        </>} />

        <LoadProblem loads={loads} />
        <SessionNotice />
        {error && <p className="error" role="alert">{error}</p>}
        {notice && <p className="success" role="status">{notice}</p>}

        {editor && form && (
          <section className="panel no-print" aria-labelledby="sched-form-title">
            <div className="panel-head">
              <h2 id="sched-form-title">{editor.editing ? t('sched.edit', { name: editor.editing.name }) : t('sched.new')}</h2>
              <button type="button" className="icon-button" aria-label={t('sched.close')} onClick={() => setEditor(null)}><X size={18} aria-hidden="true" /></button>
            </div>
            <form className="form" onSubmit={save}>
              <div className="field">
                <label htmlFor="sc-statement">{t('sched.statement')}</label>
                <select id="sc-statement" value={form.statement} disabled={Boolean(editor.editing)} onChange={(e) => set('statement', e.target.value as Statement)}>
                  {STATEMENTS.map((s) => <option key={s} value={s}>{statementName(s)}</option>)}
                </select>
                {!editor.editing && <span className="note">{t('sched.statementNote', { entity: session?.entityName ?? '' })}</span>}
              </div>
              <div className="field">
                <label htmlFor="sc-name">{t('sched.name')}</label>
                <input id="sc-name" maxLength={255} placeholder={statementName(form.statement)} value={form.name} onChange={(e) => set('name', e.target.value)} />
              </div>
              <div className="field">
                <label htmlFor="sc-every">{t('sched.every')}</label>
                <select id="sc-every" value={form.every} onChange={(e) => set('every', e.target.value as Timing['every'])}>
                  <option value="day">{t('sched.every.day')}</option>
                  <option value="week">{t('sched.every.week')}</option>
                  <option value="month">{t('sched.every.month')}</option>
                </select>
                {form.customCron && <span className="note">{t('sched.customCron', { cron: form.customCron })}</span>}
              </div>
              {form.every === 'week' && (
                <div className="field">
                  <label htmlFor="sc-weekday">{t('sched.weekday')}</label>
                  <select id="sc-weekday" value={form.weekday} onChange={(e) => set('weekday', Number(e.target.value))}>
                    {[1, 2, 3, 4, 5, 6, 0].map((d) => <option key={d} value={d}>{weekdayName(d, locale)}</option>)}
                  </select>
                </div>
              )}
              {form.every === 'month' && (
                <div className="field">
                  <label htmlFor="sc-day">{t('sched.day')}</label>
                  <select id="sc-day" value={form.day} onChange={(e) => set('day', Number(e.target.value))}>
                    {Array.from({ length: 28 }, (_, i) => i + 1).map((d) => <option key={d} value={d}>{d}</option>)}
                  </select>
                </div>
              )}
              <div className="field">
                <label htmlFor="sc-time">{t('sched.time')}</label>
                <input id="sc-time" type="time" required value={form.time} onChange={(e) => set('time', e.target.value)} />
              </div>
              <div className="field">
                <label htmlFor="sc-tz">{t('sched.timezone')}</label>
                <input id="sc-tz" dir="ltr" required maxLength={64} value={form.timezone} onChange={(e) => set('timezone', e.target.value)} />
                <span className="note">{t('sched.timezoneNote')}</span>
              </div>
              <div className="field full">
                <label htmlFor="sc-to">{t('sched.recipients')}</label>
                <textarea id="sc-to" dir="ltr" rows={2} value={form.recipients} onChange={(e) => set('recipients', e.target.value)} />
                <span className="note">{t('sched.recipientsNote')}</span>
              </div>
              <div className="field full">
                <label className="check-label">
                  <input type="checkbox" checked={form.attachCsv} onChange={(e) => set('attachCsv', e.target.checked)} /> {t('sched.attachCsv')}
                </label>
                <span className="note">{t('sched.attachCsvNote')}</span>
              </div>
              <div className="actions">
                <button type="button" className="button secondary" onClick={() => setEditor(null)}>{t('sched.cancel')}</button>
                <button type="submit" className="button" disabled={busy}>{busy ? t('sched.saving') : editor.editing ? t('sched.save') : t('sched.add')}</button>
              </div>
            </form>
          </section>
        )}

        <section className="panel">
          <h2>{t('sched.listTitle')}</h2>
          <p className="muted">{t('sched.explain')}</p>
          {schedules && schedules.length > 0 && (
            <p className="print-only muted">
              {[t('lst.printAsOf', { date: localToday(new Date()) }), session?.entityName ?? null, t('lst.printCount', { count: String(schedules.length) })].filter(Boolean).join(' · ')}
            </p>
          )}
          {token && !schedules && !error && <p className="empty">{t('sched.loading')}</p>}
          {schedules && schedules.length === 0 && <p className="empty">{t('sched.none')}</p>}
          {schedules && schedules.length > 0 && (
            <div className="table-wrap">
              <table>
                <thead>
                  <tr>
                    <th>{t('sched.col.name')}</th><th>{t('sched.col.statement')}</th><th>{t('sched.col.when')}</th>
                    <th>{t('sched.col.recipients')}</th><th>{t('sched.col.next')}</th><th>{t('sched.col.last')}</th><th>{t('sched.col.state')}</th>
                    <th className="no-print"><span className="visually-hidden">{t('sched.col.actions')}</span></th>
                  </tr>
                </thead>
                <tbody>
                  {schedules.map((s) => {
                    const d = definitionById.get(s.reportDefinitionId);
                    return (
                      <tr key={s.id}>
                        <td><strong>{s.name}</strong></td>
                        <td>{d ? (definitionStatement(d) ? statementName(definitionStatement(d)) : d.name) : '—'}</td>
                        <td>{describeTiming(s.cronExpression, locale)}<span className="secondary-name" dir="ltr">{s.timezone}</span></td>
                        <td className="recipients-cell">{s.recipients.length === 0 ? <span className="muted">{t('sched.noRecipients')}</span>
                          : s.recipients.map((r) => <bdi key={r} dir="ltr">{r}</bdi>)}
                          {s.attachCsv && s.recipients.length > 0 && <span className="tag info">{t('sched.csvTag')}</span>}</td>
                        <td>{s.isActive ? <bdi dir="ltr">{when(s.nextRunAt)}</bdi> : '—'}</td>
                        <td><bdi dir="ltr">{when(s.lastRunAt)}</bdi></td>
                        <td>
                          <span className={`state ${s.isActive ? 'tone-success' : 'tone-neutral'}`}>{t(s.isActive ? 'sched.state.on' : 'sched.state.off')}</span>
                          {s.lastError && <span className="secondary-name tone-text-danger">{errorText(apiErrorOf({ code: s.lastErrorCode ?? undefined, details: s.lastErrorDetails }, s.lastError), t, s.lastError)}</span>}
                        </td>
                        <td className="row-actions no-print">
                          <button type="button" className="icon-button" disabled={busy} aria-label={t('sched.editLabel', { name: s.name })} title={t('sched.editLabel', { name: s.name })}
                            onClick={() => open(s)}><Pencil size={16} aria-hidden="true" /></button>
                          <button type="button" className="icon-button" disabled={busy}
                            aria-label={t(s.isActive ? 'sched.pause' : 'sched.resume', { name: s.name })} title={t(s.isActive ? 'sched.pause' : 'sched.resume', { name: s.name })}
                            onClick={() => void toggle(s)}>{s.isActive ? <Pause size={16} aria-hidden="true" /> : <Play size={16} aria-hidden="true" />}</button>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </section>

        {schedules && schedules.length > 0 && (
          <section className="panel">
            <h2><CalendarClock size={18} aria-hidden="true" /> {t('sched.runsTitle')}</h2>
            <p className="muted">{t('sched.runsExplain')} <AppLink href="/reports/custom">{t('sched.runsLink')}</AppLink></p>
            {runs.filter((r) => r.scheduleId).length === 0 ? <p className="empty">{t('sched.noRuns')}</p> : (
              <div className="table-wrap">
                <table>
                  <thead><tr><th>{t('sched.col.name')}</th><th>{t('sched.col.ran')}</th><th>{t('sched.col.state')}</th></tr></thead>
                  <tbody>
                    {runs.filter((r) => r.scheduleId).slice(0, 20).map((r) => (
                      <tr key={r.id}>
                        <td>{schedules.find((s) => s.id === r.scheduleId)?.name ?? '—'}</td>
                        <td><bdi dir="ltr">{when(r.completedAt ?? r.createdAt)}</bdi></td>
                        <td>
                          <span className={`state ${RUN_TONE[r.status]}`}>{t(`sched.run.${r.status}`)}</span>
                          {r.errorMessage && <span className="secondary-name">{errorText(apiErrorOf({ code: r.errorCode ?? undefined, details: r.errorDetails }, r.errorMessage), t, r.errorMessage)}</span>}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </section>
        )}
      </main>
    </div>
  );
}
