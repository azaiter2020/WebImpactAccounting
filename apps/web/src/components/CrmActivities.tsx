'use client';

import { CalendarPlus, Check, MessageSquarePlus, Pencil, Trash2, X } from 'lucide-react';
import Link from 'next/link';
import { FormEvent, useCallback, useEffect, useState } from 'react';
import { errorText } from '../lib/api-error';
import {
  ACTIVITY_KINDS, activityForm, activityProblem, dueState, listActivities, listPeople, newActivity, removeActivity, saveActivity, subjectHref,
  type Activity, type ActivityForm, type ActivityKind, type Person, type SubjectType,
} from '../lib/crm';

import { problemIn } from '../lib/form-problem';
import { localToday } from '../lib/periods';
import { ConfirmButton } from './ConfirmButton';
import { FormDialog } from './FormDialog';
import { FormProblem } from './FormProblem';
import { useLocale } from './LocaleProvider';
import { ScreenMessage } from './ScreenMessage';

type Subject = { type: SubjectType; id: string };
const TONE = { done: 'tone-success', overdue: 'tone-danger', today: 'tone-warning', later: 'tone-info' } as const;

/** People work can be given to: everyone who opens the customer relations screens. */
export function usePeople(token: string | null, entityId: string | null, wanted: boolean): Person[] {
  const [people, setPeople] = useState<Person[]>([]);
  useEffect(() => {
    if (!wanted || !token || !entityId) return;
    let current = true;
    listPeople(token, entityId).then((p) => { if (current) setPeople(p); }, () => { /* Then the person stays as it is. */ });
    return () => { current = false; };
  }, [token, entityId, wanted]);
  return people;
}

/** Who something is given to. Empty: whoever adds it. Someone who can no longer open the screens stays listed while in charge. */
export function PersonSelect({ id, people, value, name, onChange }: { id: string; people: Person[]; value: string; name?: string | undefined; onChange: (id: string) => void }) {
  const { t } = useLocale();
  return (
    <select id={id} value={value} onChange={(e) => onChange(e.target.value)}>
      {!value && <option value="">{t('crm.me')}</option>}
      {value && !people.some((p) => p.id === value) && <option value={value}>{name || '—'}</option>}
      {people.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
    </select>
  );
}

/** Calls, meetings, emails, notes and follow-ups in a table, added (with a `subject`) and changed in a window. */
export function ActivityList({ token, entityId, activities, canManage, subject, people, empty, onChanged }: {
  token: string | null; entityId: string; activities: Activity[] | null; canManage: boolean; people: Person[]; empty: string;
  /** What new ones are about; without it the table says what each one is about. */
  subject?: Subject; onChanged: () => void | Promise<void>;
}) {
  const { t } = useLocale();
  const today = localToday(new Date());
  const [form, setForm] = useState<{ of: Activity | null; f: ActivityForm } | null>(null);
  const [tried, setTried] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');

  async function run(work: () => Promise<string>) {
    setBusy(true);
    setError('');
    setNotice('');
    try {
      const done = await work();
      setForm(null);
      setNotice(done);
      await onChanged();
    } catch (e) {
      setError(errorText(e, t, t('crm.act.saveFailed')));
    } finally {
      setBusy(false);
    }
  }
  const start = (of: Activity | null, f: ActivityForm) => { setForm({ of, f }); setTried(false); setError(''); setNotice(''); };
  const edit = (change: Partial<ActivityForm>) => setForm((x) => (x ? { ...x, f: { ...x.f, ...change } } : x));
  const problem = form ? activityProblem(form.f, today) : null;

  function save(event: FormEvent) {
    event.preventDefault();
    if (!form) return;
    setTried(true);
    if (problem) return;
    void run(async () => {
      await saveActivity(token, entityId, form.of ? { id: form.of.id } : { subject: subject! }, form.f);
      return t('crm.act.saved');
    });
  }

  const title = form?.of ? t('crm.act.change') : form?.f.done ? t('crm.act.log') : t('crm.act.plan');
  return (
    <>
      <ScreenMessage text={error} />
      <ScreenMessage ok text={notice} />
      {canManage && subject && (
        <div className="actions over-table">
          <button className="button secondary" type="button" onClick={() => start(null, newActivity(false, today))}><MessageSquarePlus size={16} aria-hidden="true" /> {t('crm.act.log')}</button>
          <button className="button secondary" type="button" onClick={() => start(null, newActivity(true, today))}><CalendarPlus size={16} aria-hidden="true" /> {t('crm.act.plan')}</button>
        </div>
      )}
      {form && (
        <FormDialog title={title} onClose={() => setForm(null)}>
          <form className="form" noValidate onSubmit={save}>
            <div className="field">
              <label htmlFor="act-kind">{t('crm.act.kind')}</label>
              <select id="act-kind" value={form.f.kind} onChange={(e) => edit({ kind: e.target.value as ActivityKind })}>
                {ACTIVITY_KINDS.map((k) => <option key={k} value={k}>{t(`crm.kind.${k}`)}</option>)}
              </select>
            </div>
            <div className="field">
              <label htmlFor="act-day">{t(form.f.done || form.f.kind === 'NOTE' ? 'crm.act.day' : 'crm.act.due')}</label>
              <input id="act-day" type="date" value={form.f.day} onChange={(e) => edit({ day: e.target.value })} />
            </div>
            <div className="field full-line">
              <label htmlFor="act-summary">{t('crm.act.summary')}</label>
              <input id="act-summary" maxLength={200} value={form.f.summary} onChange={(e) => edit({ summary: e.target.value })} />
            </div>
            <div className="field full-line">
              <label htmlFor="act-details">{t('crm.act.details')}</label>
              <textarea id="act-details" rows={4} maxLength={4000} value={form.f.details} onChange={(e) => edit({ details: e.target.value })} />
            </div>
            <div className="field">
              <label htmlFor="act-person">{t('crm.act.person')}</label>
              <PersonSelect id="act-person" people={people} value={form.f.assignedTo} name={form.of?.assignedName} onChange={(assignedTo) => edit({ assignedTo })} />
            </div>
            {form.f.kind !== 'NOTE' && (
              <div className="field full-line">
                <label className="check-label"><input id="act-done" type="checkbox" checked={form.f.done} onChange={(e) => edit({ done: e.target.checked })} /> {t('crm.act.isDone')}</label>
                {!form.f.done && <span className="muted">{t('crm.act.reminder')}</span>}
              </div>
            )}
            <FormProblem problem={tried && problem && problemIn(problem === 'future' ? 'day' : problem, t(`crm.problem.${problem}`))} form="act" />
            <div className="actions full-line">
              <button className="button" type="submit" disabled={busy}>{t('crm.save')}</button>
              <button className="button secondary" type="button" onClick={() => setForm(null)}>{t('inv.cancel')}</button>
            </div>
          </form>
        </FormDialog>
      )}
      {activities && activities.length === 0 && <p className="empty">{empty}</p>}
      {activities && activities.length > 0 && (
        <div className="table-wrap">
          <table>
            <thead>
              <tr>
                <th>{t('crm.act.date')}</th><th>{t('crm.act.what')}</th><th>{t('crm.act.about')}</th><th>{t('crm.act.person')}</th><th>{t('inv.status')}</th>
                {canManage && <th aria-label={t('inv.actions')} />}
              </tr>
            </thead>
            <tbody>
              {activities.map((a) => {
                const due = dueState(a, today);
                return (
                  <tr key={a.id}>
                    <td className="nowrap">{a.day}</td>
                    <td><strong className="cell-title" dir="auto">{a.summary}</strong> <span className="muted">{t(`crm.kind.${a.kind}`)}</span>{a.details && <div className="muted pre-line" dir="auto">{a.details}</div>}</td>
                    <td>{subject && subject.type === a.subject.type && subject.id === a.subject.id ? <span className="muted">{t(`crm.subject.${a.subject.type}`)}</span>
                      : <Link href={subjectHref(a.subject)}>{a.subject.number} {a.subject.name}</Link>}</td>
                    <td>{a.assignedName}</td>
                    <td><span className={`state ${TONE[due]}`}>{due === 'done' && a.doneAt ? t('crm.due.doneOn', { date: localToday(new Date(a.doneAt)) }) : t(`crm.due.${due}`)}</span></td>
                    {canManage && (
                      <td className="row-actions nowrap">
                        {!a.done && (
                          <button className="icon-button" type="button" disabled={busy} title={t('crm.act.markDone', { what: a.summary })} aria-label={t('crm.act.markDone', { what: a.summary })}
                            onClick={() => void run(async () => { await saveActivity(token, entityId, { id: a.id }, { ...activityForm(a), done: true }); return t('crm.act.doneNotice', { what: a.summary }); })}>
                            <Check size={16} aria-hidden="true" />
                          </button>
                        )}
                        <button className="icon-button" type="button" disabled={busy} title={t('crm.act.changeOne', { what: a.summary })} aria-label={t('crm.act.changeOne', { what: a.summary })} onClick={() => start(a, activityForm(a))}>
                          <Pencil size={16} aria-hidden="true" />
                        </button>
                        <ConfirmButton className="icon-button" disabled={busy} label={t('crm.act.remove', { what: a.summary })} question={t('mem.removeAsk', { name: a.summary })}
                          onConfirm={() => void run(async () => { await removeActivity(token, entityId, a.id); return t('crm.act.removed', { what: a.summary }); })}>
                          <Trash2 size={16} aria-hidden="true" />
                        </ConfirmButton>
                      </td>
                    )}
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </>
  );
}

/** The history of one lead, opportunity or customer. A customer's holds that of the leads and opportunities that are theirs. */
export function CrmActivities({ token, entityId, subject, canManage, onChanged }: { token: string | null; entityId: string; subject: Subject; canManage: boolean; onChanged?: () => void }) {
  const { t } = useLocale();
  const people = usePeople(token, entityId, canManage);
  const [activities, setActivities] = useState<Activity[] | null>(null);
  const [error, setError] = useState('');
  const { type, id } = subject;
  const load = useCallback(async () => {
    try {
      setActivities(await listActivities(token, entityId, { type, id }));
      setError('');
    } catch (e) {
      setError(errorText(e, t, t('crm.act.loadFailed')));
    }
  }, [token, entityId, type, id, t]);
  useEffect(() => { void load(); }, [load]);
  return (
    <>
      <ScreenMessage text={error} />
      <ActivityList token={token} entityId={entityId} activities={activities} canManage={canManage} subject={subject} people={people} empty={t('crm.act.none')}
        onChanged={async () => { await load(); onChanged?.(); }} />
    </>
  );
}

/** A customer's calls, meetings and follow-ups, as a panel over the customer list. */
export function CustomerActivitiesPanel({ token, entityId, customer, canManage, onClose }: {
  token: string | null; entityId: string; customer: { id: string; code: string; name: string }; canManage: boolean; onClose: () => void;
}) {
  const { t } = useLocale();
  return (
    <section className="panel" aria-labelledby="crm-customer-title">
      <div className="panel-head">
        <h2 id="crm-customer-title">{t('crm.act.ofCustomer', { code: customer.code, name: customer.name })}</h2>
        <button className="button secondary" type="button" onClick={onClose}><X size={16} aria-hidden="true" /> {t('inv.close')}</button>
      </div>
      <CrmActivities token={token} entityId={entityId} subject={{ type: 'customer', id: customer.id }} canManage={canManage} />
    </section>
  );
}
