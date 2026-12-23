'use client';

import { HandCoins, Plus } from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import { EmptyState } from '../../../components/EmptyState';
import { accountName } from '../../../components/JournalEditor';
import { useLocale } from '../../../components/LocaleProvider';
import { PageHeader } from '../../../components/PageHeader';
import { Sidebar } from '../../../components/Sidebar';
import { useSession } from '../../../components/SessionProvider';
import { SessionNotice } from '../../../components/SessionNotice';
import { errorText } from '../../../lib/api-error';
import { can, canOpen } from '../../../lib/access';
import { formatAmount } from '../../../lib/amounts';
import {
  ADVANCE_STATUSES, advanceActions, advanceForm, advanceFormProblem, advanceRequest, advanceStep, createAdvance, getAdvance, listAdvances,
  newAdvanceForm, payAdvance, updateAdvance,
  type Advance, type AdvanceForm, type AdvanceStatus, type AdvanceSummary,
} from '../../../lib/employee-advances';
import { claimChoices, type ClaimChoices } from '../../../lib/expense-claims';
import type { MessageKey } from '../../../lib/i18n';
import { localToday } from '../../../lib/periods';

const STATUS_TONE: Record<AdvanceStatus, string> = {
  DRAFT: 'tone-warning', APPROVED: 'tone-info', PAID: 'tone-success', SETTLED: 'tone-neutral', CANCELLED: 'tone-neutral',
};

type Editor = { kind: 'new'; form: AdvanceForm; key: string } | { kind: 'edit'; form: AdvanceForm; advance: Advance };
type PayForm = { cashAccountId: string; date: string; paymentNumber: string; reference: string; key: string };

export default function EmployeeAdvancesPage() {
  const { token, entityId, access, session } = useSession();
  const { locale, t } = useLocale();
  const userId = session?.user?.id ?? null;
  const may = { create: can(access, 'createClaims'), approve: can(access, 'approveClaims'), pay: can(access, 'payClaims') };
  const [filter, setFilter] = useState<AdvanceStatus | ''>('');
  const [list, setList] = useState<AdvanceSummary[] | null>(null);
  const [selected, setSelected] = useState<Advance | null>(null);
  const [editor, setEditor] = useState<Editor | null>(null);
  const [choices, setChoices] = useState<ClaimChoices | null>(null);
  const [payForm, setPayForm] = useState<PayForm | null>(null);
  const [submitted, setSubmitted] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [busy, setBusy] = useState(false);

  const reload = useCallback(async () => {
    if (!entityId) return;
    setList(await listAdvances(token, entityId));
  }, [token, entityId]);

  useEffect(() => {
    if (!entityId || !canOpen('/ap/employee-advances', access)) return;
    reload().catch((e: unknown) => setError(errorText(e, t, t('adv.loadFailed'))));
  }, [entityId, access, reload, t]);

  useEffect(() => {
    const id = new URL(globalThis.location.href).searchParams.get('id');
    if (!entityId || !id || !/^[0-9a-f-]{36}$/i.test(id)) return;
    getAdvance(token, entityId, id).then(setSelected, () => { /* Then the list shows. */ });
  }, [entityId, token]);

  const statusLabel = (s: AdvanceStatus) => t(`adv.status.${s}` as MessageKey);
  const shown = list && filter ? list.filter((a) => a.status === filter) : list;

  async function loadChoices(): Promise<ClaimChoices | null> {
    if (choices) return choices;
    try {
      const loaded = await claimChoices(token, entityId);
      setChoices(loaded);
      return loaded;
    } catch (e) {
      setError(errorText(e, t, t('adv.loadFailed')));
      return null;
    }
  }

  function reset() {
    setError('');
    setNotice('');
    setPayForm(null);
  }

  async function open(id: string) {
    reset();
    setEditor(null);
    try {
      setSelected(await getAdvance(token, entityId, id));
    } catch (e) {
      setError(errorText(e, t, t('adv.loadFailed')));
    }
  }

  async function startNew() {
    reset();
    setSelected(null);
    const loaded = await loadChoices();
    if (!loaded) return;
    setSubmitted(false);
    setEditor({ kind: 'new', form: newAdvanceForm(localToday(new Date()), loaded.advanceAccounts ?? []), key: globalThis.crypto.randomUUID() });
  }

  async function startEdit(advance: Advance) {
    reset();
    if (!(await loadChoices())) return;
    setSubmitted(false);
    setEditor({ kind: 'edit', form: advanceForm(advance), advance });
  }

  const problem = editor ? advanceFormProblem(editor.form, locale) : null;

  async function save() {
    if (!editor) return;
    setSubmitted(true);
    if (problem) return;
    setBusy(true);
    setError('');
    try {
      const body = advanceRequest(editor.form);
      const saved = editor.kind === 'new'
        ? await createAdvance(token, entityId, { ...body, idempotencyKey: editor.key })
        : await updateAdvance(token, entityId, editor.advance.id, { ...body, expectedVersion: editor.advance.version });
      setEditor(null);
      setSelected(saved);
      setNotice(t('adv.saved', { number: saved.number }));
      await reload();
    } catch (e) {
      setError(errorText(e, t, t('adv.saveFailed')));
    } finally {
      setBusy(false);
    }
  }

  async function step(advance: Advance, which: 'approve' | 'cancel') {
    setBusy(true);
    reset();
    try {
      setSelected(await advanceStep(token, entityId, advance.id, which, { expectedVersion: advance.version }));
      setNotice(t(`adv.done.${which}` as MessageKey, { number: advance.number }));
      await reload();
    } catch (e) {
      setError(errorText(e, t, t('adv.stepFailed')));
    } finally {
      setBusy(false);
    }
  }

  async function startPay() {
    reset();
    const loaded = await loadChoices();
    if (!loaded) return;
    setSubmitted(false);
    setPayForm({
      cashAccountId: loaded.cashAccounts.length === 1 ? loaded.cashAccounts[0]!.id : '', date: localToday(new Date()), paymentNumber: '', reference: '',
      key: globalThis.crypto.randomUUID(),
    });
  }

  const payProblem = payForm && selected
    ? (!payForm.cashAccountId ? t('ec.problem.cash') : !/^\d{4}-\d{2}-\d{2}$/.test(payForm.date) ? t('ec.problem.date')
      : payForm.date < selected.advanceDate ? t('adv.problem.payEarly') : !payForm.paymentNumber.trim() ? t('ec.problem.payNumber') : null)
    : null;

  async function pay(advance: Advance) {
    if (!payForm) return;
    setSubmitted(true);
    if (payProblem) return;
    setBusy(true);
    setError('');
    try {
      const after = await payAdvance(token, entityId, advance.id, {
        expectedVersion: advance.version, cashAccountId: payForm.cashAccountId, date: payForm.date, paymentNumber: payForm.paymentNumber.trim(),
        ...(payForm.reference.trim() ? { reference: payForm.reference.trim() } : {}), idempotencyKey: payForm.key,
      });
      setSelected(after);
      setPayForm(null);
      setNotice(t('adv.done.pay', { number: advance.number }));
      await reload();
    } catch (e) {
      setError(errorText(e, t, t('adv.payFailed')));
    } finally {
      setBusy(false);
    }
  }

  const newButton = may.create && !editor
    ? <button className="button" type="button" disabled={!entityId} onClick={() => void startNew()}><Plus size={16} aria-hidden="true" /> {t('adv.new')}</button>
    : undefined;

  if (!canOpen('/ap/employee-advances', access)) {
    return (
      <div className="shell">
        <Sidebar active="ap-employee-advances" />
        <main className="main"><PageHeader screen="ap-employee-advances" title="Employee advances" /></main>
      </div>
    );
  }

  const actions = selected ? advanceActions(selected, may, userId) : [];
  const involved = selected ? [selected.createdBy?.id, selected.lastEditedBy?.id].includes(userId ?? undefined) : false;

  return (
    <div className="shell">
      <Sidebar active="ap-employee-advances" />
      <main className="main">
        <PageHeader screen="ap-employee-advances" title="Employee advances" actions={newButton} />
        <SessionNotice />
        {error && <p className="error" role="alert">{error}</p>}
        {notice && <p className="success" role="status">{notice}</p>}

        {editor && choices && (
          <section className="panel">
            <h2>{editor.kind === 'new' ? t('adv.newTitle') : t('adv.editTitle', { number: editor.advance.number })}</h2>
            <p className="muted">{t('adv.formIntro')}</p>
            <div className="form">
              <div className="field">
                <label htmlFor="ea-employee">{t('ec.col.employee')}</label>
                <select id="ea-employee" value={editor.form.employeeId} onChange={(e) => setEditor({ ...editor, form: { ...editor.form, employeeId: e.target.value } })}>
                  <option value="">{t('ec.choose')}</option>
                  {choices.employees.map((e) => <option key={e.id} value={e.id}>{e.number} {locale === 'ar' && e.nameAr ? e.nameAr : e.name}</option>)}
                </select>
              </div>
              <div className="field">
                <label htmlFor="ea-date">{t('ec.col.date')}</label>
                <input id="ea-date" type="date" value={editor.form.advanceDate} onChange={(e) => setEditor({ ...editor, form: { ...editor.form, advanceDate: e.target.value } })} />
              </div>
              <div className="field">
                <label htmlFor="ea-description">{t('adv.purpose')}</label>
                <input id="ea-description" maxLength={500} value={editor.form.description} onChange={(e) => setEditor({ ...editor, form: { ...editor.form, description: e.target.value } })} />
              </div>
              <div className="field">
                <label htmlFor="ea-account">{t('adv.account')}</label>
                <select id="ea-account" value={editor.form.advanceAccountId} onChange={(e) => setEditor({ ...editor, form: { ...editor.form, advanceAccountId: e.target.value } })}>
                  <option value="">{t('ec.choose')}</option>
                  {(choices.advanceAccounts ?? []).map((a) => <option key={a.id} value={a.id}>{a.code} {accountName({ nameEn: a.nameEn, nameAr: a.nameAr ?? '' }, locale)}</option>)}
                </select>
              </div>
              <div className="field">
                <label htmlFor="ea-amount">{t('ec.col.amount')}</label>
                <input id="ea-amount" className="number" inputMode="decimal" value={editor.form.amount} onChange={(e) => setEditor({ ...editor, form: { ...editor.form, amount: e.target.value } })} />
              </div>
            </div>
            {submitted && problem && <p className="error">{problem}</p>}
            <div className="actions">
              <button className="button" type="button" disabled={busy} onClick={() => void save()}>{t('adv.save')}</button>
              <button className="button secondary" type="button" onClick={() => setEditor(null)}>{t('ec.close')}</button>
            </div>
          </section>
        )}

        {selected && !editor && (
          <section className="panel run-view">
            <div className="panel-head">
              <h2>{selected.number} · {selected.employeeName}</h2>
              <span className={`state ${STATUS_TONE[selected.status]}`}>{statusLabel(selected.status)}</span>
            </div>
            <dl className="facts">
              <div><dt>{t('adv.purpose')}</dt><dd>{selected.description}</dd></div>
              <div><dt>{t('ec.col.date')}</dt><dd>{selected.advanceDate}</dd></div>
              <div><dt>{t('ec.col.employee')}</dt><dd>{selected.employeeNumber} {selected.employeeName}</dd></div>
              <div><dt>{t('adv.account')}</dt><dd>{selected.advanceAccount}</dd></div>
              <div><dt>{t('ec.col.amount')}</dt><dd className="number">{formatAmount(selected.amount)}</dd></div>
              <div><dt>{t('adv.col.open')}</dt><dd className="number">{formatAmount(selected.open)}</dd></div>
              <div><dt>{t('ec.preparedBy')}</dt><dd>{selected.createdBy?.name ?? '—'}{selected.lastEditedBy ? ` · ${t('ec.changedBy', { name: selected.lastEditedBy.name ?? '—' })}` : ''}</dd></div>
              {selected.approvedBy && <div><dt>{t('ec.approvedBy')}</dt><dd>{selected.approvedBy.name} ({selected.approvedAt?.slice(0, 10)})</dd></div>}
              {selected.payment && (
                <div><dt>{t('ec.paidBy')}</dt><dd>{t('ec.paidValue', { number: selected.payment.number, date: selected.payment.date, account: selected.payment.cashAccount })}
                  {selected.payment.journalId && <> · <a href={`/journals?id=${encodeURIComponent(selected.payment.journalId)}`}>{t('ec.journal')}</a></>}</dd></div>
              )}
              {selected.claims.length > 0 && (
                <div><dt>{t('adv.usedBy')}</dt><dd>{selected.claims.map((c, i) => (
                  <span key={c.id}>{i > 0 ? ' · ' : ''}<a href={`/ap/expense-claims?id=${encodeURIComponent(c.id)}`}>{c.number}</a> {formatAmount(c.amount)}</span>
                ))}</dd></div>
              )}
              {selected.cancelledBy && <div><dt>{t('ec.cancelledBy')}</dt><dd>{selected.cancelledBy.name} ({selected.cancelledAt?.slice(0, 10)})</dd></div>}
            </dl>
            <p className="muted">{t('adv.howItPosts')}</p>
            <div className="actions">
              {actions.includes('approve') && <button className="button" type="button" disabled={busy} onClick={() => void step(selected, 'approve')}>{t('adv.approve')}</button>}
              {actions.includes('pay') && !payForm && <button className="button" type="button" disabled={busy} onClick={() => void startPay()}>{t('adv.pay')}</button>}
              {actions.includes('edit') && <button className="button secondary" type="button" disabled={busy} onClick={() => void startEdit(selected)}>{t('ec.edit')}</button>}
              {actions.includes('cancel') && <button className="button secondary" type="button" disabled={busy} onClick={() => void step(selected, 'cancel')}>{t('adv.cancel')}</button>}
              <button className="button secondary" type="button" onClick={() => { setSelected(null); setPayForm(null); }}>{t('ec.close')}</button>
            </div>
            {selected.status === 'DRAFT' && may.approve && involved && <p className="muted">{t('adv.notYours')}</p>}
            {payForm && choices && (
              <div className="form">
                <h3 className="full-line">{t('adv.payTitle', { amount: formatAmount(selected.amount), currency: choices.baseCurrency ?? '' })}</h3>
                {choices.cashAccounts.length === 0 && <p className="warning-text full-line">{t('ec.noCash', { currency: choices.baseCurrency ?? '' })}</p>}
                <div className="field">
                  <label htmlFor="ea-cash">{t('ec.cashAccount')}</label>
                  <select id="ea-cash" value={payForm.cashAccountId} onChange={(e) => setPayForm({ ...payForm, cashAccountId: e.target.value })}>
                    <option value="">{t('ec.choose')}</option>
                    {choices.cashAccounts.map((c) => <option key={c.id} value={c.id}>{c.code} {c.name}</option>)}
                  </select>
                </div>
                <div className="field">
                  <label htmlFor="ea-pay-date">{t('ec.payDate')}</label>
                  <input id="ea-pay-date" type="date" value={payForm.date} onChange={(e) => setPayForm({ ...payForm, date: e.target.value })} />
                </div>
                <div className="field">
                  <label htmlFor="ea-pay-number">{t('ec.payNumber')}</label>
                  <input id="ea-pay-number" maxLength={100} value={payForm.paymentNumber} onChange={(e) => setPayForm({ ...payForm, paymentNumber: e.target.value })} />
                </div>
                <div className="field">
                  <label htmlFor="ea-pay-reference">{t('ec.payReference')}</label>
                  <input id="ea-pay-reference" maxLength={255} value={payForm.reference} onChange={(e) => setPayForm({ ...payForm, reference: e.target.value })} />
                </div>
                {submitted && payProblem && <p className="error full-line">{payProblem}</p>}
                <div className="actions full-line">
                  <button className="button" type="button" disabled={busy} onClick={() => void pay(selected)}>{t('ec.payConfirm')}</button>
                  <button className="button secondary" type="button" onClick={() => setPayForm(null)}>{t('ec.close')}</button>
                </div>
              </div>
            )}
          </section>
        )}

        <section className="panel">
          <div className="panel-head">
            <h2>{t('adv.listTitle')} {shown && <span className="tab-count">{shown.length}</span>}</h2>
            <label className="inline-form">
              <span>{t('ec.filter')}</span>
              <select value={filter} onChange={(e) => setFilter(e.target.value as AdvanceStatus | '')}>
                <option value="">{t('ec.all')}</option>
                {ADVANCE_STATUSES.map((s) => <option key={s} value={s}>{statusLabel(s)}</option>)}
              </select>
            </label>
          </div>
          {!list && entityId && !error && <p className="empty">{t('adv.loading')}</p>}
          {shown && shown.length === 0 && <EmptyState icon={HandCoins} title={t('adv.emptyTitle')} action={filter ? undefined : newButton}>{t('adv.emptyBody')}</EmptyState>}
          {shown && shown.length > 0 && (
            <div className="table-wrap">
              <table>
                <thead>
                  <tr>
                    <th>{t('adv.col.number')}</th><th>{t('ec.col.date')}</th><th>{t('ec.col.employee')}</th><th>{t('adv.purpose')}</th>
                    <th className="number">{t('ec.col.amount')}</th><th className="number">{t('adv.col.open')}</th><th>{t('ec.col.status')}</th>
                  </tr>
                </thead>
                <tbody>
                  {shown.map((a) => (
                    <tr key={a.id} className={selected?.id === a.id ? 'selected' : undefined}>
                      <td><button className="link-button" type="button" onClick={() => void open(a.id)}>{a.number}</button></td>
                      <td className="nowrap">{a.advanceDate}</td>
                      <td>{a.employeeName}</td>
                      <td>{a.description}</td>
                      <td className="number">{formatAmount(a.amount)}</td>
                      <td className="number">{a.status === 'PAID' ? formatAmount(a.open) : '—'}</td>
                      <td><span className={`state ${STATUS_TONE[a.status]}`}>{statusLabel(a.status)}</span></td>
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
