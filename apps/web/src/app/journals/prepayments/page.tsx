'use client';

import { SeriesHint } from '../../../components/SeriesHint';
import { useSeries } from '../../../components/useSeries';
import { CalendarRange, Plus, Printer } from 'lucide-react';
import Link from 'next/link';
import { useCallback, useEffect, useState } from 'react';
import { FormDialog } from '../../../components/FormDialog';
import { ScreenMessage } from '../../../components/ScreenMessage';
import { EmptyState } from '../../../components/EmptyState';
import { accountName } from '../../../components/JournalEditor';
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
import {
  KINDS, accountsFor, createSchedule, getSchedule, listSchedules, newScheduleForm, scheduleActions, scheduleForm, scheduleFormProblem,
  scheduleRequest, scheduleStep, updateSchedule,
  type Kind, type Schedule, type ScheduleDetail, type ScheduleForm, type ScheduleProblem, type ScheduleStatus,
} from '../../../lib/amortization';
import { amortizationPrintHref } from '../../../lib/amortization-print';
import { listAccounts, type Account } from '../../../lib/fx-revaluation';
import type { MessageKey } from '../../../lib/i18n';
import { localToday } from '../../../lib/periods';
import { FormProblem } from '../../../components/FormProblem';

const STATUS_TONE: Record<ScheduleStatus, string> = { DRAFT: 'tone-warning', ACTIVE: 'tone-success', ENDED: 'tone-neutral', CANCELLED: 'tone-neutral' };

type Editor = { kind: 'new'; form: ScheduleForm } | { kind: 'edit'; form: ScheduleForm; s: Schedule };

export default function PrepaymentsPage() {
  const { token, entityId, access, session } = useSession();
  const { locale, t } = useLocale();
  const userId = session?.user?.id ?? null;
  const may = { manage: can(access, 'manageAmortization'), approve: can(access, 'approveAmortization') };
  const [list, setList] = useState<Schedule[] | null>(null);
  const [selected, setSelected] = useState<ScheduleDetail | null>(null);
  const [editor, setEditor] = useState<Editor | null>(null);
  const [accounts, setAccounts] = useState<Account[] | null>(null);
  const [submitted, setSubmitted] = useState(false);
  const [cancelReason, setCancelReason] = useState('');
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [busy, setBusy] = useState(false);

  const reload = useCallback(async () => {
    if (!entityId) return;
    setList(await listSchedules(token, entityId));
  }, [token, entityId]);

  useEffect(() => {
    if (!entityId || !canOpen('/journals/prepayments', access)) return;
    reload().catch((e: unknown) => setError(errorText(e, t, t('amz.loadFailed'))));
  }, [entityId, access, reload, t]);

  useRecordInAddress(Boolean(token && entityId), (id) => {
    getSchedule(token, entityId, id).then(setSelected, () => { /* Then the list shows. */ });
  });

  const problemText = (p: ScheduleProblem) => errorText(new ApiError(p.error, p.code, p.details ?? {}), t, p.error);
  const statusLabel = (s: ScheduleStatus) => t(`amz.status.${s}` as MessageKey);
  const kindLabel = (k: Kind) => t(`amz.kind.${k}` as MessageKey);

  async function loadAccounts(): Promise<boolean> {
    if (accounts) return true;
    try {
      setAccounts(await listAccounts(token, entityId));
      return true;
    } catch (e) {
      setError(errorText(e, t, t('amz.loadFailed')));
      return false;
    }
  }

  async function open(id: string) {
    setError('');
    setNotice('');
    setEditor(null);
    try {
      setSelected(await getSchedule(token, entityId, id));
      setCancelReason('');
    } catch (e) {
      setError(errorText(e, t, t('amz.loadFailed')));
    }
  }

  async function startNew() {
    setError('');
    setNotice('');
    setSelected(null);
    if (!(await loadAccounts())) return;
    setSubmitted(false);
    setEditor({ kind: 'new', form: newScheduleForm(localToday(new Date())) });
  }

  async function startEdit(s: Schedule) {
    setError('');
    setNotice('');
    if (!(await loadAccounts())) return;
    setSubmitted(false);
    setEditor({ kind: 'edit', form: scheduleForm(s), s });
  }

  const problem = editor ? scheduleFormProblem(editor.form, locale) : null;

  async function save() {
    if (!editor) return;
    setSubmitted(true);
    if (problem) return;
    setBusy(true);
    setError('');
    try {
      const body = scheduleRequest(editor.form);
      const saved = editor.kind === 'new'
        ? await createSchedule(token, entityId, body)
        : await updateSchedule(token, entityId, editor.s.id, { ...body, expectedVersion: editor.s.version });
      setEditor(null);
      setSelected(saved);
      setNotice(t('amz.saved', { code: saved.code }));
      await reload();
    } catch (e) {
      setError(errorText(e, t, t('amz.saveFailed')));
    } finally {
      setBusy(false);
    }
  }

  async function step(s: ScheduleDetail, which: 'approve' | 'cancel') {
    if (which === 'cancel' && !cancelReason.trim()) {
      setError(t('amz.cancelReasonNeeded'));
      return;
    }
    setBusy(true);
    setError('');
    setNotice('');
    try {
      const after = await scheduleStep(token, entityId, s.id, which, { expectedVersion: s.version, ...(which === 'cancel' ? { reason: cancelReason.trim() } : {}) });
      setSelected(after);
      setNotice(t(which === 'approve' ? 'amz.approved' : 'amz.cancelled', { code: s.code, n: after.monthsPosted }));
      await reload();
    } catch (e) {
      setError(errorText(e, t, t('amz.stepFailed')));
    } finally {
      setBusy(false);
    }
  }

  const newButton = may.manage
    ? <button className="button" type="button" disabled={!entityId} onClick={() => void startNew()}><Plus size={16} aria-hidden="true" /> {t('amz.new')}</button>
    : undefined;

  if (!canOpen('/journals/prepayments', access)) {
    return (
      <div className="shell">
        <Sidebar active="amortization" />
        <main className="main"><PageHeader screen="amortization" title="Prepayments & deferrals" /></main>
      </div>
    );
  }

  const actions = selected ? scheduleActions(selected, may, userId) : [];

  return (
    <div className="shell">
      <Sidebar active="amortization" />
      <main className="main">
        <PageHeader screen="amortization" title="Prepayments & deferrals" actions={newButton} />
        <SessionNotice />
        <ScreenMessage text={error} />
        <ScreenMessage ok text={notice} />

        {editor && accounts && (
          <FormDialog title={editor.kind === 'new' ? t('amz.newTitle') : t('amz.editTitle', { code: editor.s.code })} onClose={() => setEditor(null)}>
            <p className="muted">{t('amz.formIntro')}</p>
            <ScheduleFields form={editor.form} isNew={editor.kind === 'new'} accounts={accounts} onChange={(form) => setEditor({ ...editor, form })} />
            <FormProblem problem={submitted && problem} form="amz" className="error" />
            <div className="actions">
              <button className="button" type="button" disabled={busy} onClick={() => void save()}>{t('amz.save')}</button>
              <button className="button secondary" type="button" onClick={() => setEditor(null)}>{t('amz.close')}</button>
            </div>
          </FormDialog>
        )}

        {selected && (
          <RecordDialog recordId={selected.id} onClose={() => setSelected(null)}>
            <section className="panel run-view">
              <div className="panel-head">
                <h2>{selected.code} · {selected.description}</h2>
                <span className={`state ${STATUS_TONE[selected.status]}`}>{statusLabel(selected.status)}</span>
              </div>
              {selected.lastProblem && <p className="warning-text" role="note">{t('amz.waiting', { why: problemText(selected.lastProblem) })}</p>}
              <dl className="facts">
                <div><dt>{t('amz.col.kind')}</dt><dd>{kindLabel(selected.kind)}</dd></div>
                <div><dt>{t('amz.balanceAccount.' + selected.kind as MessageKey)}</dt><dd>{selected.balanceAccount.code} {selected.balanceAccount.name}</dd></div>
                <div><dt>{t('amz.plAccount.' + selected.kind as MessageKey)}</dt><dd>{selected.plAccount.code} {selected.plAccount.name}</dd></div>
                <div><dt>{t('amz.col.amount')}</dt><dd className="number">{formatAmount(selected.amount)}</dd></div>
                <div><dt>{t('amz.col.months')}</dt><dd>{t('amz.monthsValue', { n: selected.months, from: selected.startMonth.slice(0, 7), to: selected.endMonth.slice(0, 7) })}</dd></div>
                <div><dt>{t('amz.col.released')}</dt><dd className="number">{formatAmount(selected.released)}</dd></div>
                <div><dt>{t('amz.col.remaining')}</dt><dd className="number">{formatAmount(selected.remaining)}</dd></div>
                <div><dt>{t('amz.col.next')}</dt><dd>{selected.nextDate ?? '—'}</dd></div>
                <div><dt>{t('amz.preparedBy')}</dt><dd>{selected.createdBy?.name ?? '—'}{selected.lastEditedBy ? ` · ${t('amz.changedBy', { name: selected.lastEditedBy.name })}` : ''}</dd></div>
                {selected.approvedBy && <div><dt>{t('amz.approvedBy')}</dt><dd>{selected.approvedBy.name} ({selected.approvedAt?.slice(0, 10)})</dd></div>}
                {selected.cancelledBy && <div><dt>{t('amz.cancelledBy')}</dt><dd>{selected.cancelledBy.name} ({selected.cancelledAt?.slice(0, 10)}): {selected.cancelReason}</dd></div>}
              </dl>
              <p className="muted">{t('amz.howItPosts')}</p>
              <div className="actions">
                {actions.includes('approve') && (
                  <button className="button" type="button" disabled={busy} onClick={() => void step(selected, 'approve')}>{t('amz.approve')}</button>
                )}
                {actions.includes('edit') && (
                  <button className="button secondary" type="button" disabled={busy} onClick={() => void startEdit(selected)}>{t('amz.edit')}</button>
                )}
                {actions.includes('cancel') && (
                  <span className="inline-form">
                    <label htmlFor="amz-cancel-reason">{t('amz.cancelReason')}</label>
                    <input id="amz-cancel-reason" maxLength={500} value={cancelReason} onChange={(e) => setCancelReason(e.target.value)} />
                    <button className="button secondary" type="button" disabled={busy} onClick={() => void step(selected, 'cancel')}>{t('amz.cancel')}</button>
                  </span>
                )}
                <Link className="button secondary" href={amortizationPrintHref(selected.id)}><Printer size={16} aria-hidden="true" /> {t('amzprint.link')}</Link>
              </div>
              {selected.status === 'DRAFT' && !actions.includes('approve') && may.approve && <p className="muted">{t('amz.notYours')}</p>}
              <h3>{t('amz.plan')}</h3>
              <div className="table-wrap">
                <table>
                  <thead><tr><th>#</th><th>{t('amz.col.date')}</th><th className="number">{t('amz.col.amount')}</th><th>{t('amz.col.journal')}</th></tr></thead>
                  <tbody>
                    {selected.plan.map((m) => (
                      <tr key={m.instalment}>
                        <td>{m.instalment}</td>
                        <td className="nowrap">{m.date}</td>
                        <td className="number">{formatAmount(m.amount)}</td>
                        <td>{m.journal ? <AppLink href={`/journals?id=${encodeURIComponent(m.journal.id)}`}>{m.journal.number}</AppLink> : '—'}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </section>
          </RecordDialog>
        )}

        <section className="panel">
          <h2>{t('amz.listTitle')} {list && <span className="tab-count">{list.length}</span>}</h2>
          {!list && entityId && !error && <p className="empty">{t('amz.loading')}</p>}
          {list && list.length === 0 && <EmptyState icon={CalendarRange} title={t('amz.emptyTitle')} action={newButton}>{t('amz.emptyBody')}</EmptyState>}
          {list && list.length > 0 && (
            <div className="table-wrap">
              <table>
                <thead>
                  <tr>
                    <th>{t('amz.col.code')}</th><th>{t('amz.col.description')}</th><th>{t('amz.col.kind')}</th>
                    <th className="number">{t('amz.col.amount')}</th><th className="number">{t('amz.col.remaining')}</th>
                    <th>{t('amz.col.next')}</th><th>{t('amz.col.status')}</th>
                  </tr>
                </thead>
                <tbody>
                  {list.map((s) => (
                    <tr key={s.id} className={selected?.id === s.id ? 'selected' : undefined}>
                      <td><button className="link-button" type="button" onClick={() => void open(s.id)}>{s.code}</button></td>
                      <td>{s.description}</td>
                      <td>{kindLabel(s.kind)}</td>
                      <td className="number">{formatAmount(s.amount)}</td>
                      <td className="number">{formatAmount(s.remaining)}</td>
                      <td className="nowrap">{s.nextDate ?? '—'}{s.lastProblem && <span className="warning-text"> ⚠</span>}</td>
                      <td><span className={`state ${STATUS_TONE[s.status]}`}>{statusLabel(s.status)}</span></td>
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

function ScheduleFields({ form, isNew, accounts, onChange }: { form: ScheduleForm; isNew: boolean; accounts: Account[]; onChange: (f: ScheduleForm) => void }) {
  const { locale, t } = useLocale();
  const { token, entityId } = useSession();
  const series = useSeries(token, entityId, 'PREPAYMENT', isNew, null, form.startMonth && `${form.startMonth}-01`);
  const edit = <K extends keyof ScheduleForm>(field: K, value: ScheduleForm[K]) => onChange({ ...form, [field]: value });
  const options = (side: 'balance' | 'pl') => accountsFor(accounts, form.kind, side).map((a) => <option key={a.id} value={a.id}>{a.code} {accountName(a, locale)}</option>);
  return (
    <div className="form">
      <div className="field">
        <label htmlFor="amz-kind">{t('amz.col.kind')}</label>
        <select id="amz-kind" value={form.kind} onChange={(e) => onChange({ ...form, kind: e.target.value as Kind, balanceAccountId: '', plAccountId: '' })}>
          {KINDS.map((k) => <option key={k} value={k}>{t(`amz.kind.${k}` as MessageKey)}</option>)}
        </select>
      </div>
      <div className="field">
        <label htmlFor="amz-code">{t('amz.col.code')}</label>
        <input id="amz-code" required={isNew && !series} maxLength={50} placeholder={isNew ? series?.next : undefined} aria-describedby={isNew && series ? 'amz-code-hint' : undefined} value={form.code} onChange={(e) => edit('code', e.target.value)} />
        {isNew && <SeriesHint id="amz-code-hint" series={series} />}
      </div>
      <div className="field">
        <label htmlFor="amz-description">{t('amz.col.description')}</label>
        <input id="amz-description" required maxLength={500} value={form.description} onChange={(e) => edit('description', e.target.value)} />
      </div>
      <div className="field">
        <label htmlFor="amz-balance">{t(`amz.balanceAccount.${form.kind}` as MessageKey)}</label>
        <select id="amz-balance" value={form.balanceAccountId} onChange={(e) => edit('balanceAccountId', e.target.value)}>
          <option value="">{t('amz.chooseAccount')}</option>{options('balance')}
        </select>
      </div>
      <div className="field">
        <label htmlFor="amz-pl">{t(`amz.plAccount.${form.kind}` as MessageKey)}</label>
        <select id="amz-pl" value={form.plAccountId} onChange={(e) => edit('plAccountId', e.target.value)}>
          <option value="">{t('amz.chooseAccount')}</option>{options('pl')}
        </select>
      </div>
      <div className="field">
        <label htmlFor="amz-amount">{t('amz.col.amount')}</label>
        <input id="amz-amount" inputMode="decimal" required value={form.amount} onChange={(e) => edit('amount', e.target.value)} />
      </div>
      <div className="field">
        <label htmlFor="amz-months">{t('amz.col.months')}</label>
        <input id="amz-months" inputMode="numeric" required value={form.months} onChange={(e) => edit('months', e.target.value)} />
      </div>
      <div className="field">
        <label htmlFor="amz-start">{t('amz.startMonth')}</label>
        <input id="amz-start" type="month" required value={form.startMonth} onChange={(e) => edit('startMonth', e.target.value)} />
      </div>
    </div>
  );
}
