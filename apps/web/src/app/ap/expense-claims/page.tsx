'use client';

import { Paperclip, Plus, Receipt, Printer } from 'lucide-react';
import Link from 'next/link';
import { useCallback, useEffect, useState } from 'react';
import { FormDialog } from '../../../components/FormDialog';
import { ScreenMessage } from '../../../components/ScreenMessage';
import { AttachmentsPanel } from '../../../components/AttachmentsPanel';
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
import { amountString, formatAmount } from '../../../lib/amounts';
import { claimPrintHref } from '../../../lib/claim-print';
import { listAdvances } from '../../../lib/employee-advances';
import {
  CLAIM_STATUSES, isOwnClaim, claimActions, claimRangeFromAddress, type ClaimRange, claimChoices, claimForm, claimFormProblem, claimRequest, claimStep, createClaim, formTotal, getClaim, listClaims,
  cashLeft, newClaimForm, newLine, payClaim, payFormProblem, payRequest, suggestAdvances, updateClaim,
  type Claim, type ClaimChoices, type ClaimForm, type ClaimStatus, type ClaimSummary, type LineForm, type PayForm,
} from '../../../lib/expense-claims';
import type { MessageKey } from '../../../lib/i18n';
import { localToday } from '../../../lib/periods';
import { useLatest } from '../../../lib/use-loads';
import { FormProblem } from '../../../components/FormProblem';

const STATUS_TONE: Record<ClaimStatus, string> = {
  DRAFT: 'tone-neutral', SUBMITTED: 'tone-warning', REJECTED: 'tone-danger', APPROVED: 'tone-info', PAID: 'tone-success', CANCELLED: 'tone-neutral',
};

type Editor = { kind: 'new'; form: ClaimForm; key: string } | { kind: 'edit'; form: ClaimForm; claim: Claim };

export default function ExpenseClaimsPage() {
  const { token, entityId, access, session } = useSession();
  const { locale, t } = useLocale();
  const userId = session?.user?.id ?? null;
  const may = { create: can(access, 'createClaims'), approve: can(access, 'approveClaims'), pay: can(access, 'payClaims') };
  const [filter, setFilter] = useState<ClaimStatus | ''>('');
  const [list, setList] = useState<ClaimSummary[] | null>(null);
  const [selected, setSelected] = useState<Claim | null>(null);
  const [editor, setEditor] = useState<Editor | null>(null);
  const [choices, setChoices] = useState<ClaimChoices | null>(null);
  const [submitted, setSubmitted] = useState(false);
  const [reason, setReason] = useState('');
  const [payForm, setPayForm] = useState<(PayForm & { key: string }) | null>(null);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  // The employee cash series: a cash payment left without a number takes its next one.
  const series = useSeries(token, entityId, 'EMPLOYEE_CASH', may.pay, payForm?.key ?? null, payForm?.date);
  const [busy, setBusy] = useState(false);
  // The open claim's receipts, as its files panel finds them: the count and the warning follow uploads and removals.
  const openId = selected?.id ?? null;
  const countFiles = useCallback((count: number) => {
    setSelected((c) => (c && c.files !== count ? { ...c, files: count } : c));
    setList((l) => l && l.map((c) => (c.id === openId && c.files !== count ? { ...c, files: count } : c)));
  }, [openId]);

  // A range in the address (a link from the close checklist) applies before the first load.
  const [range, setRange] = useState<ClaimRange | null>(null);
  useEffect(() => { setRange(claimRangeFromAddress(globalThis.location.search)); }, []);
  const ranged = !!range && Object.keys(range).length > 0;

  const begin = useLatest();
  const reload = useCallback(async () => {
    if (!entityId || !range) return;
    const latest = begin();
    const found = await listClaims(token, entityId, filter, range);
    if (latest()) setList(found);
  }, [token, entityId, filter, range, begin]);

  useEffect(() => {
    if (!entityId || !canOpen('/ap/expense-claims', access)) return;
    reload().catch((e: unknown) => setError(errorText(e, t, t('ec.loadFailed'))));
  }, [entityId, access, reload, t]);

  useRecordInAddress(Boolean(token && entityId), (id) => {
    getClaim(token, entityId, id).then(setSelected, () => { /* Then the list shows. */ });
  });

  const statusLabel = (s: ClaimStatus) => t(`ec.status.${s}` as MessageKey);

  async function loadChoices(): Promise<ClaimChoices | null> {
    if (choices) return choices;
    try {
      const loaded = await claimChoices(token, entityId);
      setChoices(loaded);
      return loaded;
    } catch (e) {
      setError(errorText(e, t, t('ec.loadFailed')));
      return null;
    }
  }

  function reset() {
    setError('');
    setNotice('');
    setReason('');
    setPayForm(null);
  }

  async function open(id: string) {
    reset();
    setEditor(null);
    try {
      setSelected(await getClaim(token, entityId, id));
    } catch (e) {
      setError(errorText(e, t, t('ec.loadFailed')));
    }
  }

  async function startNew() {
    reset();
    setSelected(null);
    const loaded = await loadChoices();
    if (!loaded) return;
    setSubmitted(false);
    setEditor({ kind: 'new', form: newClaimForm(localToday(new Date()), loaded), key: globalThis.crypto.randomUUID() });
  }

  async function startEdit(claim: Claim) {
    reset();
    if (!(await loadChoices())) return;
    setSubmitted(false);
    setEditor({ kind: 'edit', form: claimForm(claim), claim });
  }

  const problem = editor ? claimFormProblem(editor.form, locale) : null;

  async function save() {
    if (!editor) return;
    setSubmitted(true);
    if (problem) return;
    setBusy(true);
    setError('');
    try {
      const body = claimRequest(editor.form);
      const saved = editor.kind === 'new'
        ? await createClaim(token, entityId, { ...body, idempotencyKey: editor.key })
        : await updateClaim(token, entityId, editor.claim.id, { ...body, expectedVersion: editor.claim.version });
      setEditor(null);
      setSelected(saved);
      setNotice(t('ec.saved', { number: saved.number }));
      await reload();
    } catch (e) {
      setError(errorText(e, t, t('ec.saveFailed')));
    } finally {
      setBusy(false);
    }
  }

  async function step(claim: Claim, which: 'submit' | 'approve' | 'reject' | 'cancel') {
    if (which === 'reject' && !reason.trim()) {
      setError(t('ec.reasonNeeded'));
      return;
    }
    setBusy(true);
    setError('');
    setNotice('');
    try {
      const after = await claimStep(token, entityId, claim.id, which, { expectedVersion: claim.version, ...(which === 'reject' ? { reason: reason.trim() } : {}) });
      setSelected(after);
      setReason('');
      setNotice(t(`ec.done.${which}` as MessageKey, { number: claim.number }));
      await reload();
    } catch (e) {
      setError(errorText(e, t, t('ec.stepFailed')));
    } finally {
      setBusy(false);
    }
  }

  async function startPay(claim: Claim) {
    reset();
    const loaded = await loadChoices();
    if (!loaded) return;
    let open: Awaited<ReturnType<typeof listAdvances>> = [];
    try {
      open = (await listAdvances(token, entityId, { employeeId: claim.employeeId, open: true })).sort((a, b) => a.advanceDate.localeCompare(b.advanceDate));
    } catch (e) {
      setError(errorText(e, t, t('ec.loadFailed')));
      return;
    }
    setSubmitted(false);
    setPayForm({
      cashAccountId: loaded.cashAccounts.length === 1 ? loaded.cashAccounts[0]!.id : '', date: localToday(new Date()), paymentNumber: '', reference: '',
      advances: suggestAdvances(open, claim.total), key: globalThis.crypto.randomUUID(),
    });
  }

  const payProblem = payForm && selected ? payFormProblem(payForm, selected, locale, series !== null) : null;

  async function pay(claim: Claim) {
    if (!payForm) return;
    setSubmitted(true);
    if (payProblem) return;
    setBusy(true);
    setError('');
    try {
      const after = await payClaim(token, entityId, claim.id, payRequest(payForm, claim, payForm.key));
      setSelected(after);
      setPayForm(null);
      setNotice(t('ec.done.pay', { number: claim.number }));
      await reload();
    } catch (e) {
      setError(errorText(e, t, t('ec.payFailed')));
    } finally {
      setBusy(false);
    }
  }

  const newButton = may.create
    ? <button className="button" type="button" disabled={!entityId} onClick={() => void startNew()}><Plus size={16} aria-hidden="true" /> {t('ec.new')}</button>
    : undefined;

  if (!canOpen('/ap/expense-claims', access)) {
    return (
      <div className="shell">
        <Sidebar active="ap-expense-claims" />
        <main className="main"><PageHeader screen="ap-expense-claims" title="Expense claims" /></main>
      </div>
    );
  }

  const actions = selected ? claimActions(selected, may, userId) : [];
  const involved = selected ? isOwnClaim(selected, userId) : false;

  return (
    <div className="shell">
      <Sidebar active="ap-expense-claims" />
      <main className="main">
        <PageHeader screen="ap-expense-claims" title="Expense claims" actionsClassName="no-print" actions={<>
          <button className="button secondary" type="button" disabled={!list || list.length === 0} onClick={() => globalThis.print()}>
            <Printer size={16} aria-hidden="true" /> {t('report.print')}
          </button>
          {newButton}
        </>} />
        <SessionNotice />
        <ScreenMessage text={error} />
        <ScreenMessage ok text={notice} />

        {editor && choices && (
          <FormDialog title={editor.kind === 'new' ? t('ec.newTitle') : t('ec.editTitle', { number: editor.claim.number })} onClose={() => setEditor(null)}>
            <p className="muted">{t('ec.formIntro')}</p>
            <ClaimFields form={editor.form} choices={choices} onChange={(form) => setEditor({ ...editor, form })} />
            <FormProblem problem={submitted && problem} form="ec" className="error" />
            <div className="actions">
              <button className="button" type="button" disabled={busy} onClick={() => void save()}>{t('ec.save')}</button>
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
              {selected.status === 'REJECTED' && selected.rejectionReason && (
                <p className="warning-text" role="note">{t('ec.sentBack', { name: selected.rejectedBy?.name ?? '—', reason: selected.rejectionReason })}</p>
              )}
              <dl className="facts">
                <div><dt>{t('ec.col.description')}</dt><dd>{selected.description}</dd></div>
                <div><dt>{t('ec.col.date')}</dt><dd>{selected.claimDate}</dd></div>
                <div><dt>{t('ec.col.employee')}</dt><dd>{selected.employeeNumber} {selected.employeeName}</dd></div>
                <div><dt>{t('ec.payable')}</dt><dd>{selected.payableAccount}</dd></div>
                <div><dt>{t('ec.col.total')}</dt><dd className="number">{formatAmount(selected.total)}</dd></div>
                <div><dt>{t('ec.preparedBy')}</dt><dd>{selected.createdBy?.name ?? '—'}{selected.lastEditedBy ? ` · ${t('ec.changedBy', { name: selected.lastEditedBy.name ?? '—' })}` : ''}</dd></div>
                {selected.submittedBy && <div><dt>{t('ec.submittedBy')}</dt><dd>{selected.submittedBy.name} ({selected.submittedAt?.slice(0, 10)})</dd></div>}
                {selected.approvedBy && (
                  <div><dt>{t('ec.approvedBy')}</dt><dd>{selected.approvedBy.name} ({selected.approvedAt?.slice(0, 10)})
                    {selected.journalId && <> · <AppLink href={`/journals?id=${encodeURIComponent(selected.journalId)}`}>{selected.journalNumber}</AppLink></>}</dd></div>
                )}
                {selected.paidDate && !selected.payment && <div><dt>{t('ec.paidBy')}</dt><dd>{t('ec.settledOn', { date: selected.paidDate })}</dd></div>}
                {(selected.advances ?? []).length > 0 && (
                  <div><dt>{t('ec.advancesUsed')}</dt><dd>{selected.advances!.map((a) => `${a.number} ${formatAmount(a.amount)}`).join(' · ')}
                    {selected.settlementJournalId && <> · <AppLink href={`/journals?id=${encodeURIComponent(selected.settlementJournalId)}`}>{t('ec.journal')}</AppLink></>}</dd></div>
                )}
                {selected.payment && (
                  <div><dt>{t('ec.paidBy')}</dt><dd>{t('ec.paidValue', { number: selected.payment.number, date: selected.payment.date, account: selected.payment.cashAccount })}
                    {selected.payment.journalId && <> · <AppLink href={`/journals?id=${encodeURIComponent(selected.payment.journalId)}`}>{t('ec.journal')}</AppLink></>}</dd></div>
                )}
                {selected.cancelledBy && <div><dt>{t('ec.cancelledBy')}</dt><dd>{selected.cancelledBy.name} ({selected.cancelledAt?.slice(0, 10)})</dd></div>}
              </dl>
              <div className="table-wrap">
                <table>
                  <thead>
                    <tr><th>{t('ec.col.date')}</th><th>{t('ec.col.account')}</th><th>{t('ec.col.description')}</th><th>{t('ec.col.project')}</th><th className="number">{t('ec.col.amount')}</th></tr>
                  </thead>
                  <tbody>
                    {selected.lines.map((l) => (
                      <tr key={l.id}>
                        <td className="nowrap">{l.expenseDate}</td><td>{l.account}</td><td>{l.description}</td><td>{l.project ?? '—'}</td>
                        <td className="number">{formatAmount(l.amount)}</td>
                      </tr>
                    ))}
                  </tbody>
                  <tfoot><tr><th colSpan={4}>{t('ec.col.total')}</th><th className="number">{formatAmount(selected.total)}</th></tr></tfoot>
                </table>
              </div>
              <p className="muted">{t('ec.howItPosts')}</p>
              <div className="actions">
                {actions.includes('submit') && <button className="button" type="button" disabled={busy} onClick={() => void step(selected, 'submit')}>{t('ec.submit')}</button>}
                {actions.includes('approve') && <button className="button" type="button" disabled={busy} onClick={() => void step(selected, 'approve')}>{t('ec.approve')}</button>}
                {actions.includes('pay') && !payForm && <button className="button" type="button" disabled={busy} onClick={() => void startPay(selected)}>{t('ec.pay')}</button>}
                {actions.includes('edit') && <button className="button secondary" type="button" disabled={busy} onClick={() => void startEdit(selected)}>{t('ec.edit')}</button>}
                {actions.includes('reject') && (
                  <span className="inline-form">
                    <label htmlFor="ec-reason">{t('ec.reason')}</label>
                    <input id="ec-reason" maxLength={500} value={reason} onChange={(e) => setReason(e.target.value)} />
                    <button className="button secondary" type="button" disabled={busy} onClick={() => void step(selected, 'reject')}>{t('ec.reject')}</button>
                  </span>
                )}
                {actions.includes('cancel') && <button className="button secondary" type="button" disabled={busy} onClick={() => void step(selected, 'cancel')}>{t('ec.cancel')}</button>}
                <Link className="button secondary" href={claimPrintHref(selected.id)}>{t('ecprint.open')}</Link>
              </div>
              {selected.status === 'SUBMITTED' && may.approve && involved && <p className="muted">{t('ec.notYours')}</p>}
              {selected.files === 0 && (actions.includes('approve') || actions.includes('submit')) && (
                <p className="warning-text" role="note">{t(actions.includes('approve') ? 'ec.noReceiptsApprove' : 'ec.noReceiptsSubmit')}</p>
              )}
              {entityId && (
                <AttachmentsPanel token={token} entityId={entityId} ownerType="expense_claim" ownerId={selected.id} status={selected.status}
                  canRead={can(access, 'readAttachments')} canAttach={can(access, 'attachFiles')} canRemove={can(access, 'removeAttachments')} onCount={countFiles} />
              )}
              {payForm && choices && (
                <div className="form">
                  <h3 className="full-line">{t('ec.payTitle', { amount: formatAmount(selected.total), currency: choices.baseCurrency ?? '' })}</h3>
                  {payForm.advances.length > 0 && (
                    <div className="table-wrap full-line">
                      <table className="journal-lines">
                        <thead><tr><th>{t('ec.advance')}</th><th className="number">{t('ec.advanceOpen')}</th><th className="number">{t('ec.advanceUse')}</th></tr></thead>
                        <tbody>
                          {payForm.advances.map((a, i) => (
                            <tr key={a.advanceId}>
                              <td>{a.number}</td>
                              <td className="number">{formatAmount(a.open)}</td>
                              <td><input id={`ec-advance-${a.number}`} aria-label={`${t('ec.advanceUse')} ${a.number}`} className="number" inputMode="decimal" value={a.amount}
                                onChange={(e) => setPayForm({ ...payForm, advances: payForm.advances.map((x, j) => (j === i ? { ...x, amount: e.target.value } : x)) })} /></td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  )}
                  <p className="full-line">{t('ec.cashLeft', { amount: formatAmount(amountString(cashLeft(selected.total, payForm.advances))), currency: choices.baseCurrency ?? '' })}</p>
                  {cashLeft(selected.total, payForm.advances) > BigInt(0) && <>
                  {choices.cashAccounts.length === 0 && <p className="warning-text full-line">{t('ec.noCash', { currency: choices.baseCurrency ?? '' })}</p>}
                  <div className="field">
                    <label htmlFor="ec-cash">{t('ec.cashAccount')}</label>
                    <select id="ec-cash" value={payForm.cashAccountId} onChange={(e) => setPayForm({ ...payForm, cashAccountId: e.target.value })}>
                      <option value="">{t('ec.choose')}</option>
                      {choices.cashAccounts.map((c) => <option key={c.id} value={c.id}>{c.code} {c.name}</option>)}
                    </select>
                  </div>
                  <div className="field">
                    <label htmlFor="ec-pay-date">{t('ec.payDate')}</label>
                    <input id="ec-pay-date" type="date" value={payForm.date} onChange={(e) => setPayForm({ ...payForm, date: e.target.value })} />
                  </div>
                  <div className="field">
                    <label htmlFor="ec-pay-number">{t('ec.payNumber')}</label>
                    <input id="ec-pay-number" maxLength={100} value={payForm.paymentNumber} onChange={(e) => setPayForm({ ...payForm, paymentNumber: e.target.value })}
                      placeholder={series?.next} aria-describedby={series ? 'ec-pay-number-hint' : undefined} />
                    {series && <span className="muted" id="ec-pay-number-hint">{t('dseries.leaveEmpty', { next: series.next })}</span>}
                  </div>
                  <div className="field">
                    <label htmlFor="ec-pay-reference">{t('ec.payReference')}</label>
                    <input id="ec-pay-reference" maxLength={255} value={payForm.reference} onChange={(e) => setPayForm({ ...payForm, reference: e.target.value })} />
                  </div>
                  </>}
                  <FormProblem problem={submitted && payProblem} form="ec" />
                  <div className="actions full-line">
                    <button className="button" type="button" disabled={busy} onClick={() => void pay(selected)}>{t('ec.payConfirm')}</button>
                    <button className="button secondary" type="button" onClick={() => setPayForm(null)}>{t('ec.close')}</button>
                  </div>
                </div>
              )}
            </section>
          </RecordDialog>
        )}

        <section className="panel">
          <div className="panel-head">
            <h2>{t('ec.listTitle')} {list && <span className="tab-count">{list.length}</span>}</h2>
            <label className="inline-form no-print">
              <span>{t('ec.filter')}</span>
              <select value={filter} onChange={(e) => setFilter(e.target.value as ClaimStatus | '')}>
                <option value="">{t('ec.all')}</option>
                {CLAIM_STATUSES.map((s) => <option key={s} value={s}>{statusLabel(s)}</option>)}
              </select>
            </label>
          </div>
          {ranged && range && (
            <p className="muted">
              {t(range.files === 'without' ? 'ec.rangeNoFiles' : 'ec.range', { from: range.from ?? '…', to: range.to ?? '…' })}{' '}
              <button className="link-button no-print" type="button" onClick={() => setRange({})}>{t('ec.rangeClear')}</button>
            </p>
          )}
          {list && list.length > 0 && (
            <p className="print-only muted">
              {[t('lst.printAsOf', { date: localToday(new Date()) }), filter ? `${t('ec.col.status')}: ${statusLabel(filter)}` : null, t('lst.printCount', { count: String(list.length) })].filter(Boolean).join(' · ')}
            </p>
          )}
          {!list && entityId && !error && <p className="empty">{t('ec.loading')}</p>}
          {list && list.length === 0 && <EmptyState icon={Receipt} title={t('ec.emptyTitle')} action={filter || ranged ? undefined : newButton}>{t('ec.emptyBody')}</EmptyState>}
          {list && list.length > 0 && (
            <div className="table-wrap">
              <table>
                <thead>
                  <tr>
                    <th>{t('ec.col.number')}</th><th>{t('ec.col.date')}</th><th>{t('ec.col.employee')}</th><th>{t('ec.col.description')}</th>
                    <th className="number">{t('ec.col.total')}</th><th>{t('ec.col.receipts')}</th><th>{t('ec.col.status')}</th>
                  </tr>
                </thead>
                <tbody>
                  {list.map((c) => (
                    <tr key={c.id} className={selected?.id === c.id ? 'selected' : undefined}>
                      <td><button className="link-button" type="button" onClick={() => void open(c.id)}>{c.number}</button></td>
                      <td className="nowrap">{c.claimDate}</td>
                      <td>{c.employeeName}</td>
                      <td>{c.description}</td>
                      <td className="number">{formatAmount(c.total)}</td>
                      <td className="nowrap">{c.files ? <span title={t('ec.receiptsTitle', { count: c.files })}><Paperclip size={14} aria-hidden="true" /> {c.files}</span> : <span className="muted">—</span>}</td>
                      <td><span className={`state ${STATUS_TONE[c.status]}`}>{statusLabel(c.status)}</span></td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          {list && <ListLimit count={list.length} max={500} />}
        </section>
      </main>
    </div>
  );
}

function ClaimFields({ form, choices, onChange }: { form: ClaimForm; choices: ClaimChoices; onChange: (f: ClaimForm) => void }) {
  const { locale, t } = useLocale();
  const edit = <K extends keyof ClaimForm>(field: K, value: ClaimForm[K]) => onChange({ ...form, [field]: value });
  const setLine = (index: number, change: Partial<LineForm>) => onChange({ ...form, lines: form.lines.map((l, i) => (i === index ? { ...l, ...change } : l)) });
  const employeeName = (e: ClaimChoices['employees'][number]) => (locale === 'ar' && e.nameAr ? e.nameAr : e.name);
  return (
    <>
      <div className="form">
        <div className="field">
          <label htmlFor="ec-employee">{t('ec.col.employee')}</label>
          <select id="ec-employee" value={form.employeeId} onChange={(e) => edit('employeeId', e.target.value)}>
            <option value="">{t('ec.choose')}</option>
            {choices.employees.map((e) => <option key={e.id} value={e.id}>{e.number} {employeeName(e)}</option>)}
          </select>
        </div>
        <div className="field">
          <label htmlFor="ec-date">{t('ec.col.date')}</label>
          <input id="ec-date" type="date" required value={form.claimDate} onChange={(e) => edit('claimDate', e.target.value)} />
        </div>
        <div className="field">
          <label htmlFor="ec-description">{t('ec.col.description')}</label>
          <input id="ec-description" required maxLength={500} value={form.description} onChange={(e) => edit('description', e.target.value)} />
        </div>
        <div className="field">
          <label htmlFor="ec-payable">{t('ec.payable')}</label>
          <select id="ec-payable" value={form.payableAccountId} onChange={(e) => edit('payableAccountId', e.target.value)}>
            <option value="">{t('ec.choose')}</option>
            {choices.payableAccounts.map((a) => <option key={a.id} value={a.id}>{a.code} {accountName({ nameEn: a.nameEn, nameAr: a.nameAr ?? '' }, locale)}</option>)}
          </select>
        </div>
      </div>
      {choices.employees.length === 0 && <p className="warning-text">{t('ec.noEmployees')}</p>}
      <div className="table-wrap">
        <table className="journal-lines">
          <thead>
            <tr><th>{t('ec.col.date')}</th><th>{t('ec.col.account')}</th><th>{t('ec.col.description')}</th><th>{t('ec.col.project')}</th><th className="number">{t('ec.col.amount')}</th><th /></tr>
          </thead>
          <tbody>
            {form.lines.map((l, i) => (
              <tr key={i}>
                <td><input id={`ec-line-${i + 1}-date`} aria-label={`${t('ec.col.date')} ${i + 1}`} type="date" value={l.expenseDate} onChange={(e) => setLine(i, { expenseDate: e.target.value })} /></td>
                <td>
                  <select id={`ec-line-${i + 1}-account`} aria-label={`${t('ec.col.account')} ${i + 1}`} value={l.accountId} onChange={(e) => setLine(i, { accountId: e.target.value })}>
                    <option value="">{t('ec.choose')}</option>
                    {choices.expenseAccounts.map((a) => <option key={a.id} value={a.id}>{a.code} {accountName({ nameEn: a.nameEn, nameAr: a.nameAr ?? '' }, locale)}</option>)}
                  </select>
                </td>
                <td><input id={`ec-line-${i + 1}-description`} aria-label={`${t('ec.col.description')} ${i + 1}`} maxLength={500} value={l.description} onChange={(e) => setLine(i, { description: e.target.value })} /></td>
                <td>
                  <select aria-label={`${t('ec.col.project')} ${i + 1}`} value={l.projectId} onChange={(e) => setLine(i, { projectId: e.target.value })}>
                    <option value="">—</option>
                    {choices.projects.map((p) => <option key={p.id} value={p.id}>{p.code ? `${p.code} ` : ''}{p.name}</option>)}
                  </select>
                </td>
                <td><input id={`ec-line-${i + 1}-amount`} aria-label={`${t('ec.col.amount')} ${i + 1}`} className="number" inputMode="decimal" value={l.amount} onChange={(e) => setLine(i, { amount: e.target.value })} /></td>
                <td>
                  <button className="button secondary" type="button" disabled={form.lines.length <= 1}
                    onClick={() => onChange({ ...form, lines: form.lines.filter((_, j) => j !== i) })}>{t('ec.removeLine')}</button>
                </td>
              </tr>
            ))}
          </tbody>
          <tfoot><tr><th colSpan={4}>{t('ec.col.total')}</th><th className="number">{formatAmount(formTotal(form))}</th><th /></tr></tfoot>
        </table>
      </div>
      <button className="button secondary" type="button" onClick={() => onChange({ ...form, lines: [...form.lines, newLine(form.claimDate)] })}>{t('ec.addLine')}</button>
    </>
  );
}
