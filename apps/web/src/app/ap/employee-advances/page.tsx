'use client';

import { HandCoins, Plus, Printer } from 'lucide-react';
import Link from 'next/link';
import { useCallback, useEffect, useState } from 'react';
import { FormDialog } from '../../../components/FormDialog';
import { ScreenMessage } from '../../../components/ScreenMessage';
import { EmployeeBalancesPanel } from '../../../components/EmployeeBalancesPanel';
import { EmptyState } from '../../../components/EmptyState';
import { accountName } from '../../../components/JournalEditor';
import { AppLink } from '../../../components/AppLink';
import { ListLimit } from '../../../components/ListLimit';
import { useLocale } from '../../../components/LocaleProvider';
import { RecordDialog } from '../../../components/RecordDialog';
import { PageHeader } from '../../../components/PageHeader';
import { Sidebar } from '../../../components/Sidebar';
import { useSession } from '../../../components/SessionProvider';
import { useRecordInAddress } from '../../../components/useRecordInAddress';
import { SessionNotice } from '../../../components/SessionNotice';
import { useSeries } from '../../../components/useSeries';
import { errorText } from '../../../lib/api-error';
import { can, canOpen } from '../../../lib/access';
import { advancePrintHref } from '../../../lib/advance-print';
import { formatAmount, parseAmount } from '../../../lib/amounts';
import {
  ADVANCE_STATUSES, isOwnAdvance, advanceActions, advanceForm, advanceFormProblem, advanceRequest, advanceStep, createAdvance, getAdvance, listAdvances,
  newAdvanceForm, payAdvance, returnAdvance, updateAdvance,
  type Advance, type AdvanceForm, type AdvanceStatus, type AdvanceSummary,
} from '../../../lib/employee-advances';
import { claimChoices, type ClaimChoices } from '../../../lib/expense-claims';
import type { MessageKey } from '../../../lib/i18n';
import { localToday } from '../../../lib/periods';
import { FormProblem } from '../../../components/FormProblem';

/** '40.0000' → '40', for an input. */
const plainAmount = (value: string) => (value.includes('.') ? value.replace(/\.?0+$/, '') : value);

const STATUS_TONE: Record<AdvanceStatus, string> = {
  DRAFT: 'tone-warning', APPROVED: 'tone-info', PAID: 'tone-success', SETTLED: 'tone-neutral', CANCELLED: 'tone-neutral',
};

type Editor = { kind: 'new'; form: AdvanceForm; key: string } | { kind: 'edit'; form: AdvanceForm; advance: Advance };
/** Paying the advance out, or taking back cash the employee did not spend. */
type PayForm = { mode: 'pay' | 'return'; cashAccountId: string; date: string; paymentNumber: string; amount: string; reference: string; key: string };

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
  // The employee cash series: a payment or money handed back left without a number takes its next one.
  const series = useSeries(token, entityId, 'EMPLOYEE_CASH', may.pay, payForm?.key ?? null, payForm?.date);
  const [busy, setBusy] = useState(false);
  const [changes, setChanges] = useState(0);

  const reload = useCallback(async () => {
    if (!entityId) return;
    setList(await listAdvances(token, entityId));
    setChanges((n) => n + 1);
  }, [token, entityId]);

  useEffect(() => {
    if (!entityId || !canOpen('/ap/employee-advances', access)) return;
    reload().catch((e: unknown) => setError(errorText(e, t, t('adv.loadFailed'))));
  }, [entityId, access, reload, t]);

  useRecordInAddress(Boolean(token && entityId), (id) => {
    getAdvance(token, entityId, id).then(setSelected, () => { /* Then the list shows. */ });
  });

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

  async function startPay(mode: PayForm['mode'], advance: Advance) {
    reset();
    const loaded = await loadChoices();
    if (!loaded) return;
    setSubmitted(false);
    setPayForm({
      mode, cashAccountId: loaded.cashAccounts.length === 1 ? loaded.cashAccounts[0]!.id : '', date: localToday(new Date()), paymentNumber: '', reference: '',
      amount: mode === 'return' ? plainAmount(advance.open) : '', key: globalThis.crypto.randomUUID(),
    });
  }

  const payProblem = payForm && selected ? cashFormProblem(payForm, selected) : null;

  function cashFormProblem(form: PayForm, advance: Advance): string | null {
    if (!form.cashAccountId) return t('ec.problem.cash');
    if (!/^\d{4}-\d{2}-\d{2}$/.test(form.date)) return t('ec.problem.date');
    if (form.mode === 'pay' && form.date < advance.advanceDate) return t('adv.problem.payEarly');
    if (form.mode === 'return') {
      if (advance.payment && form.date < advance.payment.date) return t('adv.problem.returnEarly');
      const amount = parseAmount(form.amount);
      if (amount === null || amount <= BigInt(0)) return t('adv.problem.amount');
      if (amount > (parseAmount(advance.open) ?? BigInt(0))) return t('adv.problem.returnOver', { amount: formatAmount(advance.open) });
    }
    if (!form.paymentNumber.trim() && !series) return form.mode === 'pay' ? t('ec.problem.payNumber') : t('adv.problem.receiptNumber');
    return null;
  }

  async function pay(advance: Advance) {
    if (!payForm) return;
    setSubmitted(true);
    if (payProblem) return;
    setBusy(true);
    setError('');
    try {
      const common = {
        expectedVersion: advance.version, cashAccountId: payForm.cashAccountId, date: payForm.date,
        ...(payForm.reference.trim() ? { reference: payForm.reference.trim() } : {}), idempotencyKey: payForm.key,
      };
      const after = payForm.mode === 'pay'
        ? await payAdvance(token, entityId, advance.id, { ...common, paymentNumber: payForm.paymentNumber.trim() })
        : await returnAdvance(token, entityId, advance.id, { ...common, receiptNumber: payForm.paymentNumber.trim(), amount: payForm.amount.trim() });
      setSelected(after);
      setPayForm(null);
      setNotice(payForm.mode === 'pay' ? t('adv.done.pay', { number: advance.number }) : t('adv.done.return', { number: advance.number }));
      await reload();
    } catch (e) {
      setError(errorText(e, t, payForm.mode === 'pay' ? t('adv.payFailed') : t('adv.returnFailed')));
    } finally {
      setBusy(false);
    }
  }

  const newButton = may.create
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
  const involved = selected ? isOwnAdvance(selected, userId) : false;

  return (
    <div className="shell">
      <Sidebar active="ap-employee-advances" />
      <main className="main">
        <PageHeader screen="ap-employee-advances" title="Employee advances" actionsClassName="no-print" actions={<>
          <button className="button secondary" type="button" disabled={!shown || shown.length === 0} onClick={() => globalThis.print()}>
            <Printer size={16} aria-hidden="true" /> {t('report.print')}
          </button>
          {newButton}
        </>} />
        <SessionNotice />
        <ScreenMessage text={error} />
        <ScreenMessage ok text={notice} />

        {editor && choices && (
          <FormDialog title={editor.kind === 'new' ? t('adv.newTitle') : t('adv.editTitle', { number: editor.advance.number })} onClose={() => setEditor(null)}>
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
              <div className="field">
                <label htmlFor="ea-instalment">{t('adv.instalment')}</label>
                <input id="ea-instalment" className="number" inputMode="decimal" aria-describedby="ea-instalment-hint" value={editor.form.instalment}
                  onChange={(e) => setEditor({ ...editor, form: { ...editor.form, instalment: e.target.value } })} />
                <small id="ea-instalment-hint" className="muted">{t('adv.instalmentHint')}</small>
              </div>
            </div>
            <FormProblem problem={submitted && problem} form="ea" className="error" />
            <div className="actions">
              <button className="button" type="button" disabled={busy} onClick={() => void save()}>{t('adv.save')}</button>
              <button className="button secondary" type="button" onClick={() => setEditor(null)}>{t('ec.close')}</button>
            </div>
          </FormDialog>
        )}

        {selected && (
          <RecordDialog recordId={selected.id} onClose={() => { setSelected(null); setPayForm(null); }}>
            <section className="panel run-view no-print">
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
                {selected.instalment && <div><dt>{t('adv.instalment')}</dt><dd className="number">{formatAmount(selected.instalment)}</dd></div>}
                <div><dt>{t('ec.preparedBy')}</dt><dd>{selected.createdBy?.name ?? '—'}{selected.lastEditedBy ? ` · ${t('ec.changedBy', { name: selected.lastEditedBy.name ?? '—' })}` : ''}</dd></div>
                {selected.approvedBy && <div><dt>{t('ec.approvedBy')}</dt><dd>{selected.approvedBy.name} ({selected.approvedAt?.slice(0, 10)})</dd></div>}
                {selected.payment && (
                  <div><dt>{t('ec.paidBy')}</dt><dd>{t('ec.paidValue', { number: selected.payment.number, date: selected.payment.date, account: selected.payment.cashAccount })}
                    {selected.payment.journalId && <> · <AppLink href={`/journals?id=${encodeURIComponent(selected.payment.journalId)}`}>{t('ec.journal')}</AppLink></>}</dd></div>
                )}
                {selected.claims.length > 0 && (
                  <div><dt>{t('adv.usedBy')}</dt><dd>{selected.claims.map((c, i) => (
                    <span key={c.id}>{i > 0 ? ' · ' : ''}<AppLink href={`/ap/expense-claims?id=${encodeURIComponent(c.id)}`}>{c.number}</AppLink> {formatAmount(c.amount)}</span>
                  ))}</dd></div>
                )}
                {selected.returns.length > 0 && (
                  <div><dt>{t('adv.returnedBy')}</dt><dd>{selected.returns.map((x, i) => (
                    <span key={x.id}>{i > 0 ? ' · ' : ''}{x.payrollRunId ? t('adv.returnPayroll', { number: x.number, date: x.date, amount: formatAmount(x.amount) }) : t('adv.returnValue', { number: x.number, date: x.date, amount: formatAmount(x.amount), account: x.cashAccount ?? '' })}
                      {x.journalId && <> (<AppLink href={`/journals?id=${encodeURIComponent(x.journalId)}`}>{t('ec.journal')}</AppLink>)</>}</span>
                  ))}</dd></div>
                )}
                {selected.cancelledBy && <div><dt>{t('ec.cancelledBy')}</dt><dd>{selected.cancelledBy.name} ({selected.cancelledAt?.slice(0, 10)})</dd></div>}
              </dl>
              <p className="muted">{t('adv.howItPosts')}</p>
              <div className="actions">
                {actions.includes('approve') && <button className="button" type="button" disabled={busy} onClick={() => void step(selected, 'approve')}>{t('adv.approve')}</button>}
                {actions.includes('pay') && !payForm && <button className="button" type="button" disabled={busy} onClick={() => void startPay('pay', selected)}>{t('adv.pay')}</button>}
                {actions.includes('return') && !payForm && <button className="button secondary" type="button" disabled={busy} onClick={() => void startPay('return', selected)}>{t('adv.return')}</button>}
                {actions.includes('edit') && <button className="button secondary" type="button" disabled={busy} onClick={() => void startEdit(selected)}>{t('ec.edit')}</button>}
                {actions.includes('cancel') && <button className="button secondary" type="button" disabled={busy} onClick={() => void step(selected, 'cancel')}>{t('adv.cancel')}</button>}
                <Link className="button secondary" href={advancePrintHref(selected.id)}>{t('advprint.open')}</Link>
              </div>
              {selected.status === 'DRAFT' && may.approve && involved && <p className="muted">{t('adv.notYours')}</p>}
              {payForm && choices && (
                <div className="form">
                  <h3 className="full-line">{payForm.mode === 'pay'
                    ? t('adv.payTitle', { amount: formatAmount(selected.amount), currency: choices.baseCurrency ?? '' })
                    : t('adv.returnTitle', { amount: formatAmount(selected.open), currency: choices.baseCurrency ?? '' })}</h3>
                  {payForm.mode === 'return' && <p className="muted full-line">{t('adv.returnIntro')}</p>}
                  {choices.cashAccounts.length === 0 && <p className="warning-text full-line">{t('ec.noCash', { currency: choices.baseCurrency ?? '' })}</p>}
                  <div className="field">
                    <label htmlFor="ea-cash">{payForm.mode === 'pay' ? t('ec.cashAccount') : t('adv.intoAccount')}</label>
                    <select id="ea-cash" value={payForm.cashAccountId} onChange={(e) => setPayForm({ ...payForm, cashAccountId: e.target.value })}>
                      <option value="">{t('ec.choose')}</option>
                      {choices.cashAccounts.map((c) => <option key={c.id} value={c.id}>{c.code} {c.name}</option>)}
                    </select>
                  </div>
                  <div className="field">
                    <label htmlFor="ea-pay-date">{payForm.mode === 'pay' ? t('ec.payDate') : t('adv.returnDate')}</label>
                    <input id="ea-pay-date" type="date" value={payForm.date} onChange={(e) => setPayForm({ ...payForm, date: e.target.value })} />
                  </div>
                  <div className="field">
                    <label htmlFor="ea-pay-number">{payForm.mode === 'pay' ? t('ec.payNumber') : t('adv.receiptNumber')}</label>
                    <input id="ea-pay-number" maxLength={100} value={payForm.paymentNumber} onChange={(e) => setPayForm({ ...payForm, paymentNumber: e.target.value })}
                      placeholder={series?.next} aria-describedby={series ? 'ea-pay-number-hint' : undefined} />
                    {series && <span className="muted" id="ea-pay-number-hint">{t('dseries.leaveEmpty', { next: series.next })}</span>}
                  </div>
                  {payForm.mode === 'return' && (
                    <div className="field">
                      <label htmlFor="ea-return-amount">{t('adv.returnAmount')}</label>
                      <input id="ea-return-amount" className="number" inputMode="decimal" value={payForm.amount} onChange={(e) => setPayForm({ ...payForm, amount: e.target.value })} />
                    </div>
                  )}
                  <div className="field">
                    <label htmlFor="ea-pay-reference">{t('ec.payReference')}</label>
                    <input id="ea-pay-reference" maxLength={255} value={payForm.reference} onChange={(e) => setPayForm({ ...payForm, reference: e.target.value })} />
                  </div>
                  <FormProblem problem={submitted && payProblem} form="ea" />
                  <div className="actions full-line">
                    <button className="button" type="button" disabled={busy} onClick={() => void pay(selected)}>{payForm.mode === 'pay' ? t('ec.payConfirm') : t('adv.returnConfirm')}</button>
                    <button className="button secondary" type="button" onClick={() => setPayForm(null)}>{t('ec.close')}</button>
                  </div>
                </div>
              )}
            </section>
          </RecordDialog>
        )}

        <section className="panel">
          <div className="panel-head">
            <h2>{t('adv.listTitle')} {shown && <span className="tab-count">{shown.length}</span>}</h2>
            <label className="inline-form no-print">
              <span>{t('ec.filter')}</span>
              <select value={filter} onChange={(e) => setFilter(e.target.value as AdvanceStatus | '')}>
                <option value="">{t('ec.all')}</option>
                {ADVANCE_STATUSES.map((s) => <option key={s} value={s}>{statusLabel(s)}</option>)}
              </select>
            </label>
          </div>
          {shown && shown.length > 0 && (
            <p className="print-only muted">
              {[t('lst.printAsOf', { date: localToday(new Date()) }), filter ? `${t('ec.col.status')}: ${statusLabel(filter)}` : null, t('lst.printCount', { count: String(shown.length) })].filter(Boolean).join(' · ')}
            </p>
          )}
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
          {list && <ListLimit count={list.length} max={500} />}
        </section>
        {entityId && <EmployeeBalancesPanel token={token} entityId={entityId} refresh={changes} />}
      </main>
    </div>
  );
}
