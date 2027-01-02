'use client';

import { SeriesHint } from '../../../components/SeriesHint';
import { useSeries } from '../../../components/useSeries';
import { Plus, Printer, Repeat } from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import { FormDialog } from '../../../components/FormDialog';
import { ScreenMessage } from '../../../components/ScreenMessage';
import { EmptyState } from '../../../components/EmptyState';
import { JournalEditor } from '../../../components/JournalEditor';
import { AppLink } from '../../../components/AppLink';
import { useLocale } from '../../../components/LocaleProvider';
import { RecordDialog } from '../../../components/RecordDialog';
import { PageHeader } from '../../../components/PageHeader';
import { Sidebar } from '../../../components/Sidebar';
import { useSession } from '../../../components/SessionProvider';
import { useRecordInAddress } from '../../../components/useRecordInAddress';
import { SessionNotice } from '../../../components/SessionNotice';
import { ApiError, errorText } from '../../../lib/api-error';
import { can, canOpen } from '../../../lib/access';
import { formatAmount } from '../../../lib/amounts';
import { listCurrencies, type Currency } from '../../../lib/currencies';
import { listAccounts, type Account } from '../../../lib/fx-revaluation';
import type { MessageKey } from '../../../lib/i18n';
import { describeStatus, journalFormProblem, newJournalForm, type ControlParties, type JournalForm } from '../../../lib/journals';
import { loadControlParties } from '../../../lib/ar-ap';
import { localToday } from '../../../lib/periods';
import {
  FREQUENCIES, createRecurring, describeSchedule, getRecurring, listRecurring, newScheduleForm, recurringActions, recurringStep,
  scheduleForm, scheduleProblem, templateForm, templateRequest, updateRecurring,
  type RecurringDetail, type RecurringError, type RecurringJournal, type RecurringStatus, type RecurringStep, type ScheduleForm,
} from '../../../lib/recurring-journals';
import { listEntities } from '../../../lib/session';
import { loadTagLists, type TagLists } from '../../../lib/structure';
import { FormProblem } from '../../../components/FormProblem';

const STATUS_TONE: Record<RecurringStatus, string> = { ACTIVE: 'tone-success', PAUSED: 'tone-warning', ENDED: 'tone-neutral' };

type Editor = { kind: 'new'; schedule: ScheduleForm; form: JournalForm } | { kind: 'edit'; schedule: ScheduleForm; form: JournalForm; t: RecurringJournal };

export default function RecurringJournalsPage() {
  const { token, entityId, access } = useSession();
  const { locale, t } = useLocale();
  const mayManage = can(access, 'manageRecurringJournals');
  const [list, setList] = useState<RecurringJournal[] | null>(null);
  const [selected, setSelected] = useState<RecurringDetail | null>(null);
  const [editor, setEditor] = useState<Editor | null>(null);
  const [submitted, setSubmitted] = useState(false);
  const [accounts, setAccounts] = useState<Account[] | null>(null);
  const [currencies, setCurrencies] = useState<Currency[] | null>(null);
  const [dimensions, setDimensions] = useState<TagLists | null>(null);
  const [parties, setParties] = useState<ControlParties | null>(null);
  const [currency, setCurrency] = useState<string | null>(null);
  const [resumeFrom, setResumeFrom] = useState('');
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [busy, setBusy] = useState(false);

  const reload = useCallback(async () => {
    if (!entityId) return;
    setList(await listRecurring(token, entityId));
  }, [token, entityId]);

  useEffect(() => {
    if (!entityId || !canOpen('/journals/recurring', access)) return;
    reload().catch((e: unknown) => setError(errorText(e, t, t('rj.loadFailed'))));
  }, [entityId, access, reload, t]);

  // A template named in the address (from a notification) opens on load.
  useRecordInAddress(Boolean(token && entityId), (id) => {
    getRecurring(token, entityId, id).then((found) => { setSelected(found); setResumeFrom(found.nextDate ?? ''); }, () => { /* Then the list shows. */ });
  });

  const errorOf = (e: RecurringError) => errorText(new ApiError(e.error, e.code, e.details ?? {}), t, e.error);

  async function formData(): Promise<string | null> {
    try {
      if (!accounts) setAccounts(await listAccounts(token, entityId));
      if (!currencies) setCurrencies(await listCurrencies(token));
      if (!dimensions) setDimensions(await loadTagLists(token, entityId, access));
      if (!parties) setParties(await loadControlParties(token, entityId, access));
      if (currency) return currency;
      const entity = (await listEntities(token)).find((e) => e.id === entityId);
      if (!entity) throw new Error('Unable to find the entity’s currency');
      setCurrency(entity.baseCurrency);
      return entity.baseCurrency;
    } catch (e) {
      setError(errorText(e, t, t('rj.loadFailed')));
      return null;
    }
  }

  async function open(id: string) {
    setError('');
    setNotice('');
    setEditor(null);
    try {
      const found = await getRecurring(token, entityId, id);
      setSelected(found);
      setResumeFrom(found.nextDate ?? '');
    } catch (e) {
      setError(errorText(e, t, t('rj.loadFailed')));
    }
  }

  async function startNew() {
    setError('');
    setNotice('');
    setSelected(null);
    const base = await formData();
    if (!base) return;
    const today = localToday(new Date());
    setSubmitted(false);
    setEditor({ kind: 'new', schedule: newScheduleForm(today), form: newJournalForm(today, base) });
  }

  async function startEdit(r: RecurringJournal) {
    setError('');
    setNotice('');
    const base = await formData();
    if (!base) return;
    setSubmitted(false);
    setEditor({ kind: 'edit', schedule: scheduleForm(r), form: templateForm(r, base), t: r });
  }

  const scheduling = editor && scheduleProblem(editor.schedule, editor.form.accountingDate, editor.kind === 'new', locale);
  const problem = editor && currency ? scheduling ?? journalFormProblem(editor.form, currency, locale, parties) : null;

  async function save() {
    setSubmitted(true);
    if (!editor || !currency || problem) return;
    setBusy(true);
    setError('');
    setNotice('');
    try {
      const s = editor.schedule;
      const template = templateRequest(editor.form, currency);
      const saved = editor.kind === 'new'
        ? await createRecurring(token, entityId, {
          code: s.code.trim(), name: s.name.trim(), frequency: s.frequency, dayOfMonth: Number(s.dayOfMonth),
          startDate: editor.form.accountingDate, endDate: s.endDate || null, template,
        })
        : await updateRecurring(token, entityId, editor.t, {
          name: s.name.trim(), frequency: s.frequency, dayOfMonth: Number(s.dayOfMonth),
          nextDate: editor.form.accountingDate, endDate: s.endDate || null, template,
        });
      setEditor(null);
      setSelected(saved);
      setResumeFrom(saved.nextDate ?? '');
      setNotice(t('rj.saved', { code: saved.code, date: saved.nextDate ?? '—' }));
      await reload();
    } catch (e) {
      setError(errorText(e, t, t('rj.saveFailed')));
    } finally {
      setBusy(false);
    }
  }

  async function step(r: RecurringDetail, which: RecurringStep) {
    if (which === 'run' && !globalThis.confirm(t('rj.confirmRun', { code: r.code, date: r.nextDate ?? '' }))) return;
    setBusy(true);
    setError('');
    setNotice('');
    try {
      const after = await recurringStep(token, entityId, r, which, which === 'resume' && resumeFrom ? { nextDate: resumeFrom } : {});
      setSelected(after);
      setResumeFrom(after.nextDate ?? '');
      const made = which === 'run' ? after.occurrences.find((o) => o.date === r.nextDate && o.journal) : undefined;
      setNotice(which === 'run' && made?.journal
        ? t('rj.made', { number: made.journal.number, date: made.date })
        : t(`rj.done.${which}` as MessageKey, { code: r.code }));
      await reload();
    } catch (e) {
      setError(errorText(e, t, t('rj.stepFailed')));
    } finally {
      setBusy(false);
    }
  }

  const statusLabel = (s: RecurringStatus) => t(`rj.status.${s}` as MessageKey);
  const newButton = mayManage
    ? <button className="button" type="button" disabled={!entityId} onClick={() => void startNew()}><Plus size={16} aria-hidden="true" /> {t('rj.new')}</button>
    : undefined;

  if (!canOpen('/journals/recurring', access)) {
    return (
      <div className="shell">
        <Sidebar active="recurring-journals" />
        <main className="main"><PageHeader screen="recurring-journals" title="Recurring journals" /></main>
      </div>
    );
  }

  return (
    <div className="shell">
      <Sidebar active="recurring-journals" />
      <main className="main">
        <PageHeader screen="recurring-journals" title="Recurring journals" actionsClassName="no-print" actions={<>
          <button type="button" className="button secondary" disabled={!list || list.length === 0} onClick={() => globalThis.print()}>
            <Printer size={16} aria-hidden="true" /> {t('report.print')}
          </button>
          {newButton}
        </>} />
        <SessionNotice />
        <ScreenMessage text={error} />
        <ScreenMessage ok text={notice} />

        {editor && currency && accounts && currencies && dimensions && (
          <FormDialog title={editor.kind === 'new' ? t('rj.newTitle') : t('rj.editTitle', { code: editor.t.code })} onClose={() => setEditor(null)}>
            <p className="muted">{t('rj.formIntro')}</p>
            <JournalEditor form={editor.form} accounts={accounts} currency={currency} currencies={currencies} dimensions={dimensions} parties={parties}
              token={token} busy={busy} locale={locale} t={t}
              dateLabel={editor.kind === 'new' ? t('rj.firstDate') : t('rj.nextDate')}
              saveLabel={t('rj.save')}
              onChange={(form) => setEditor({ ...editor, form })}
              onSave={() => void save()}
              onCancel={() => setEditor(null)}
              extraFields={<ScheduleFields schedule={editor.schedule} startDate={editor.form.accountingDate} isNew={editor.kind === 'new'}
                onChange={(schedule) => setEditor({ ...editor, schedule })} />} />
            <FormProblem problem={submitted && problem} form={scheduling ? 'rj' : 'je'} className="error" />
          </FormDialog>
        )}

        {selected && (
          <RecordDialog recordId={selected.id} onClose={() => setSelected(null)}>
            <section className="panel run-view">
              <div className="panel-head">
                <h2>{selected.code} · {selected.name}</h2>
                <span className={`state ${STATUS_TONE[selected.status]}`}>{statusLabel(selected.status)}</span>
              </div>
              {selected.lastError && (
                <p className="warning-text" role="note">{t('rj.pausedBecause', { reason: errorOf(selected.lastError) })}</p>
              )}
              <dl className="facts">
                <div><dt>{t('rj.col.schedule')}</dt><dd>{describeSchedule(selected, locale)}</dd></div>
                <div><dt>{t('rj.col.amount')}</dt><dd className="number">{formatAmount(selected.amount)}</dd></div>
                <div><dt>{t('rj.col.next')}</dt><dd>{selected.nextDate ?? '—'}</dd></div>
                <div><dt>{t('rj.endDate')}</dt><dd>{selected.endDate ?? t('rj.noEnd')}</dd></div>
                <div><dt>{t('rj.owner')}</dt><dd>{selected.owner.name}</dd></div>
                <div><dt>{t('rj.description')}</dt><dd>{selected.template.description}</dd></div>
              </dl>
              {selected.upcoming.length > 0 && (
                <p className="muted">{t('rj.upcoming', { dates: selected.upcoming.join(t('per.sep')) })}</p>
              )}
              <p className="muted">{t('rj.ownerNote')}</p>
              <div className="actions no-print">
                {recurringActions(selected, mayManage).map((s) => (
                  s === 'resume' ? (
                    <span key={s} className="inline-form">
                      <label htmlFor="rj-resume-from">{t('rj.resumeFrom')}</label>
                      <input id="rj-resume-from" type="date" value={resumeFrom} onChange={(e) => setResumeFrom(e.target.value)} />
                      <button className="button" type="button" disabled={busy} onClick={() => void step(selected, s)}>{t('rj.step.resume')}</button>
                    </span>
                  ) : (
                    <button key={s} className={s === 'run' ? 'button' : 'button secondary'} type="button" disabled={busy}
                      onClick={() => void step(selected, s)}>{t(`rj.step.${s}` as MessageKey)}</button>
                  )
                ))}
                {mayManage && selected.status !== 'ENDED' && (
                  <button className="button secondary" type="button" disabled={busy} onClick={() => void startEdit(selected)}>{t('rj.edit')}</button>
                )}
              </div>
              <h3>{t('rj.history')}</h3>
              {selected.occurrences.length === 0 ? <p className="empty">{t('rj.noHistory')}</p> : (
                <div className="table-wrap">
                  <table>
                    <thead>
                      <tr><th>{t('rj.col.date')}</th><th>{t('rj.col.journal')}</th><th>{t('rj.col.outcome')}</th><th>{t('rj.col.madeBy')}</th></tr>
                    </thead>
                    <tbody>
                      {selected.occurrences.map((o) => (
                        <tr key={o.id}>
                          <td className="nowrap">{o.date}</td>
                          <td>{o.journal
                            ? <AppLink href={`/journals?id=${encodeURIComponent(o.journal.id)}`}>{o.journal.number}</AppLink>
                            : '—'}</td>
                          <td>{o.journal
                            ? describeStatus(o.journal.status, locale)
                            : <span className="tone-text-danger">{o.error ? errorOf(o.error) : t('rj.failed')}</span>}</td>
                          <td>{o.madeBy.name}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </section>
          </RecordDialog>
        )}

        <section className="panel">
          <h2>{t('rj.listTitle')} {list && <span className="tab-count">{list.length}</span>}</h2>
          {list && list.length > 0 && (
            <p className="print-only muted">{t('rj.printSummary', { date: localToday(new Date()), count: String(list.length) })}</p>
          )}
          {!list && entityId && !error && <p className="empty">{t('rj.loading')}</p>}
          {list && list.length === 0 && (
            <EmptyState icon={Repeat} title={t('rj.emptyTitle')} action={newButton}>{t('rj.emptyBody')}</EmptyState>
          )}
          {list && list.length > 0 && (
            <div className="table-wrap">
              <table>
                <thead>
                  <tr>
                    <th>{t('rj.col.code')}</th><th>{t('rj.col.name')}</th><th>{t('rj.col.schedule')}</th>
                    <th className="number">{t('rj.col.amount')}</th><th>{t('rj.col.next')}</th><th>{t('rj.col.status')}</th>
                  </tr>
                </thead>
                <tbody>
                  {list.map((r) => (
                    <tr key={r.id} className={selected?.id === r.id ? 'selected' : undefined}>
                      <td><button className="link-button" type="button" onClick={() => void open(r.id)}>{r.code}</button></td>
                      <td>{r.name}</td>
                      <td>{describeSchedule(r, locale)}</td>
                      <td className="number">{formatAmount(r.amount)}</td>
                      <td className="nowrap">{r.nextDate ?? '—'}</td>
                      <td><span className={`state ${STATUS_TONE[r.status]}`}>{statusLabel(r.status)}</span></td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>
      </main>
    </div>
  );
}

function ScheduleFields({ schedule, startDate, isNew, onChange }: { schedule: ScheduleForm; startDate: string; isNew: boolean; onChange: (s: ScheduleForm) => void }) {
  const { t } = useLocale();
  const { token, entityId } = useSession();
  const series = useSeries(token, entityId, 'RECURRING_JOURNAL', isNew, null, startDate);
  const edit = <K extends keyof ScheduleForm>(field: K, value: ScheduleForm[K]) => onChange({ ...schedule, [field]: value });
  return (
    <>
      <div className="field">
        <label htmlFor="rj-code">{t('rj.col.code')}</label>
        <input id="rj-code" required={isNew && !series} maxLength={50} placeholder={isNew ? series?.next : undefined} aria-describedby={isNew && series ? 'rj-code-hint' : undefined} disabled={!isNew} value={schedule.code} onChange={(e) => edit('code', e.target.value)} />
        {isNew && <SeriesHint id="rj-code-hint" series={series} />}
      </div>
      <div className="field">
        <label htmlFor="rj-name">{t('rj.col.name')}</label>
        <input id="rj-name" required maxLength={200} value={schedule.name} onChange={(e) => edit('name', e.target.value)} />
      </div>
      <div className="field">
        <label htmlFor="rj-frequency">{t('rj.frequency')}</label>
        <select id="rj-frequency" value={schedule.frequency} onChange={(e) => edit('frequency', e.target.value as ScheduleForm['frequency'])}>
          {FREQUENCIES.map((f) => <option key={f} value={f}>{t(`rj.freq.${f}` as MessageKey)}</option>)}
        </select>
      </div>
      <div className="field">
        <label htmlFor="rj-day">{t('rj.dayOfMonth')}</label>
        <input id="rj-day" type="number" min={1} max={31} required value={schedule.dayOfMonth} onChange={(e) => edit('dayOfMonth', e.target.value)} />
        <span className="muted">{t('rj.dayHint')}</span>
      </div>
      <div className="field">
        <label htmlFor="rj-end">{t('rj.endDate')}</label>
        <input id="rj-end" type="date" value={schedule.endDate} onChange={(e) => edit('endDate', e.target.value)} />
        <span className="muted">{t('rj.endHint')}</span>
      </div>
    </>
  );
}
