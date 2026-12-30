'use client';

import { Download, Plus, Printer } from 'lucide-react';
import Link from 'next/link';
import { FormEvent, useEffect, useState, type ReactNode } from 'react';
import { formatAmount, isNegativeAmount, scaledAmount, subtractAmounts, sumAmounts } from '../lib/amounts';
import { errorText } from '../lib/api-error';
import {
  CATEGORY_ACCOUNT_TYPES, DEPRECIATION_METHODS, DISPOSAL_ACCOUNT_TYPES, assetSideState, blankCategory, categoryRequest, createCategory,
  disposalGainLoss, disposalRequest, disposeAsset, setCategoryDisposalAccount, setCategoryImpairmentAccount, SCHEDULE_ROWS,
  impairAsset, impairmentPreview, impairmentRequest, listImpairments, reverseImpairment, type Impairment, type ImpairmentForm, assetScheduleCsv, loadAssetSchedule,
  type AssetSchedule, type ScheduleFigures,
  type AssetCategory, type AssetReconciliation, type AssetReconciliationSide, type CategoryForm, type DisposalForm,
} from '../lib/assets';
import { today } from '../lib/reconciliation';
import { assetRegisterHref } from '../lib/asset-register-print';
import { accountName, postableAccounts, type Account } from '../lib/fx-revaluation';
import { describeSource } from '../lib/journals';
import { FormProblem } from './FormProblem';
import { problemIn, type Problem } from '../lib/form-problem';
import { useLocale } from './LocaleProvider';

const STATE_TONE = { agrees: 'tone-success', explained: 'tone-info', unexplained: 'tone-danger' } as const;
type Notify = (text: string, ok: boolean) => void;

const ACCOUNT_FIELDS = [
  { field: 'assetAccountId', label: 'p4.cat.asset' },
  { field: 'accumulatedDepreciationAccountId', label: 'p4.cat.accumulated' },
  { field: 'depreciationExpenseAccountId', label: 'p4.cat.expense' },
] as const;

/** The categories of the register, and adding one with its three accounts. */
export function CategoriesPanel({ token, entityId, categories, accounts, canManage, onChanged, notify }: {
  token: string | null; entityId: string; categories: AssetCategory[] | null; accounts: Account[] | null;
  canManage: boolean; onChanged: () => Promise<void>; notify: Notify;
}) {
  const [form, setForm] = useState<CategoryForm | null>(null);
  const [problem, setProblem] = useState<Problem | string>('');
  const [busy, setBusy] = useState(false);
  const { t, locale } = useLocale();
  const set = (change: Partial<CategoryForm>) => setForm((f) => (f ? { ...f, ...change } : f));
  const disposalAccounts = (accounts ?? []).filter((a) => (DISPOSAL_ACCOUNT_TYPES as readonly string[]).includes(a.accountType));
  const impairmentAccounts = (accounts ?? []).filter((a) => a.accountType === 'EXPENSE');
  const [editingDisposal, setEditingDisposal] = useState<{ categoryId: string; accountId: string; field: 'disposal' | 'impairment' } | null>(null);

  async function saveDisposal() {
    if (!editingDisposal) return;
    setBusy(true);
    try {
      const change = editingDisposal.field === 'impairment' ? setCategoryImpairmentAccount : setCategoryDisposalAccount;
      const saved = await change(token, entityId, editingDisposal.categoryId, editingDisposal.accountId || null);
      notify(t(editingDisposal.field === 'impairment' ? 'p4.cat.impairmentSaved' : 'p4.cat.disposalSaved', { code: saved.code }), true);
      setEditingDisposal(null);
      await onChanged();
    } catch (e) {
      notify(errorText(e, t, t('p4.cat.failed')), false);
    } finally {
      setBusy(false);
    }
  }

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!form) return;
    const request = categoryRequest(form);
    if ('problem' in request) {
      const wrong = request.problem === 'accounts' ? ACCOUNT_FIELDS.find(({ field }) => !form[field])?.field
        : request.problem === 'sameAccount' ? 'accumulatedDepreciationAccountId' : request.problem;
      setProblem(problemIn(wrong, t(`p4.cat.problem.${request.problem}`)));
      return;
    }
    setProblem('');
    setBusy(true);
    try {
      await createCategory(token, entityId, request.body);
      notify(t('p4.cat.added', { code: form.code.trim() }), true);
      setForm(null);
      await onChanged();
    } catch (e) {
      setProblem(errorText(e, t, t('p4.cat.failed')));
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="panel">
      <div className="panel-head">
        <h2>{t('p4.cat.title')} {categories && <span className="tab-count">{categories.length}</span>}</h2>
        {canManage && !form && (
          <button className="button secondary" type="button" onClick={() => { setForm(blankCategory()); setProblem(''); }}>
            <Plus size={16} aria-hidden="true" /> {t('p4.cat.add')}
          </button>
        )}
      </div>
      {form && (
        <form className="form" onSubmit={(e) => void save(e)} noValidate>
          <div className="field"><label htmlFor="cat-code">{t('p4.cat.code')}</label><input id="cat-code" maxLength={50} value={form.code} onChange={(e) => set({ code: e.target.value })} autoFocus /></div>
          <div className="field"><label htmlFor="cat-name">{t('p4.cat.name')}</label><input id="cat-name" maxLength={255} value={form.name} onChange={(e) => set({ name: e.target.value })} /></div>
          <div className="field">
            <label htmlFor="cat-method">{t('p4.cat.method')}</label>
            <select id="cat-method" value={form.depreciationMethod} onChange={(e) => set({ depreciationMethod: e.target.value as CategoryForm['depreciationMethod'] })}>
              {DEPRECIATION_METHODS.map((m) => <option key={m} value={m}>{t(`p4.cat.method.${m}`)}</option>)}
            </select>
          </div>
          <div className="field"><label htmlFor="cat-life">{t('p4.cat.life')}</label><input id="cat-life" type="number" min="1" step="1" value={form.usefulLifeMonths} onChange={(e) => set({ usefulLifeMonths: e.target.value })} /></div>
          {form.depreciationMethod === 'DECLINING_BALANCE' && (
            <div className="field"><label htmlFor="cat-factor">{t('p4.cat.factor')}</label><input id="cat-factor" type="number" min="0" max="10" step="any" value={form.decliningBalanceFactor} onChange={(e) => set({ decliningBalanceFactor: e.target.value })} /></div>
          )}
          {ACCOUNT_FIELDS.map(({ field, label }) => (
            <div className="field" key={field}>
              <label htmlFor={`cat-${field}`}>{t(label)}</label>
              <select id={`cat-${field}`} value={form[field]} onChange={(e) => set({ [field]: e.target.value })}>
                <option value="">{t('fx.chooseAccount')}</option>
                {postableAccounts((accounts ?? []).filter((a) => a.accountType === CATEGORY_ACCOUNT_TYPES[field]), undefined, form[field])
                  .map((a) => <option key={a.id} value={a.id}>{accountName(a, locale)}</option>)}
              </select>
            </div>
          ))}
          <div className="field">
            <label htmlFor="cat-disposalAccountId">{t('p4.cat.disposal')}</label>
            <select id="cat-disposalAccountId" value={form.disposalAccountId} onChange={(e) => set({ disposalAccountId: e.target.value })}>
              <option value="">{t('p4.cat.disposalLater')}</option>
              {postableAccounts(disposalAccounts, undefined, form.disposalAccountId).map((a) => <option key={a.id} value={a.id}>{accountName(a, locale)}</option>)}
            </select>
          </div>
          <div className="field">
            <label htmlFor="cat-impairmentAccountId">{t('p4.cat.impairment')}</label>
            <select id="cat-impairmentAccountId" value={form.impairmentAccountId} onChange={(e) => set({ impairmentAccountId: e.target.value })}>
              <option value="">{t('p4.cat.impairmentNone')}</option>
              {postableAccounts(impairmentAccounts, undefined, form.impairmentAccountId).map((a) => <option key={a.id} value={a.id}>{accountName(a, locale)}</option>)}
            </select>
          </div>
          <FormProblem problem={problem} form="cat" />
          <div className="actions">
            <button className="button" type="submit" disabled={busy}>{t('p4.cat.save')}</button>
            <button className="button secondary" type="button" onClick={() => setForm(null)}>{t('p4.cancel')}</button>
          </div>
        </form>
      )}
      {categories && categories.length === 0 && !form && <p className="empty">{t('p4.cat.none')}</p>}
      {categories && categories.length > 0 && (
        <div className="table-wrap">
          <table>
            <thead>
              <tr><th>{t('p4.cat.code')}</th><th>{t('p4.cat.name')}</th><th>{t('p4.cat.colMethod')}</th><th>{t('p4.cat.colLife')}</th><th>{t('p4.cat.asset')}</th><th>{t('p4.cat.disposal')}</th><th>{t('p4.cat.impairment')}</th></tr>
            </thead>
            <tbody>
              {categories.map((c) => {
                const complete = c.asset_account_id && c.accumulated_depreciation_account_id && c.depreciation_expense_account_id;
                const asset = (accounts ?? []).find((a) => a.id === c.asset_account_id);
                const disposal = (accounts ?? []).find((a) => a.id === c.disposal_account_id);
                const impairment = (accounts ?? []).find((a) => a.id === c.impairment_account_id);
                const editing = editingDisposal?.categoryId === c.id && editingDisposal.field === 'disposal' ? editingDisposal : null;
                const editingImpairment = editingDisposal?.categoryId === c.id && editingDisposal.field === 'impairment' ? editingDisposal : null;
                return (
                  <tr key={c.id}>
                    <td><span className="account-code">{c.code}</span></td>
                    <td><strong className="cell-title">{c.name}</strong></td>
                    <td>{(DEPRECIATION_METHODS as readonly string[]).includes(c.depreciation_method) ? t(`p4.cat.method.${c.depreciation_method}`) : c.depreciation_method}</td>
                    <td>{t('p4.cat.months', { n: c.useful_life_months })}</td>
                    <td>{complete ? (asset ? accountName(asset, locale) : '') : <span className="state tone-warning">{t('p4.cat.noAccounts')}</span>}</td>
                    <td>
                      {editing ? (
                        <span className="row-actions">
                          <select aria-label={t('p4.cat.disposalFor', { code: c.code })} value={editing.accountId} autoFocus
                            onChange={(e) => setEditingDisposal({ categoryId: c.id, accountId: e.target.value, field: 'disposal' })}>
                            <option value="">{t('p4.cat.disposalNone')}</option>
                            {postableAccounts(disposalAccounts, undefined, editing.accountId).map((a) => <option key={a.id} value={a.id}>{accountName(a, locale)}</option>)}
                          </select>
                          <button className="button" type="button" disabled={busy} onClick={() => void saveDisposal()}>{t('p4.cat.disposalSave')}</button>
                          <button className="button secondary" type="button" onClick={() => setEditingDisposal(null)}>{t('p4.cancel')}</button>
                        </span>
                      ) : (
                        <span className="row-actions">
                          {disposal ? accountName(disposal, locale) : <span className="muted">{t('p4.cat.disposalNone')}</span>}
                          {canManage && (
                            <button className="button secondary" type="button" onClick={() => setEditingDisposal({ categoryId: c.id, accountId: c.disposal_account_id ?? '', field: 'disposal' })}>
                              {disposal ? t('p4.cat.disposalChange') : t('p4.cat.disposalSet')}
                            </button>
                          )}
                        </span>
                      )}
                    </td>
                    <td>
                      {editingImpairment ? (
                        <span className="row-actions">
                          <select aria-label={t('p4.cat.impairmentFor', { code: c.code })} value={editingImpairment.accountId} autoFocus
                            onChange={(e) => setEditingDisposal({ categoryId: c.id, accountId: e.target.value, field: 'impairment' })}>
                            <option value="">{t('p4.cat.impairmentNone')}</option>
                            {postableAccounts(impairmentAccounts, undefined, editingImpairment.accountId).map((a) => <option key={a.id} value={a.id}>{accountName(a, locale)}</option>)}
                          </select>
                          <button className="button" type="button" disabled={busy} onClick={() => void saveDisposal()}>{t('p4.cat.disposalSave')}</button>
                          <button className="button secondary" type="button" onClick={() => setEditingDisposal(null)}>{t('p4.cancel')}</button>
                        </span>
                      ) : (
                        <span className="row-actions">
                          {impairment ? accountName(impairment, locale) : <span className="muted">{t('p4.cat.impairmentNone')}</span>}
                          {canManage && (
                            <button className="button secondary" type="button" onClick={() => setEditingDisposal({ categoryId: c.id, accountId: c.impairment_account_id ?? '', field: 'impairment' })}>
                              {impairment ? t('p4.cat.disposalChange') : t('p4.cat.disposalSet')}
                            </button>
                          )}
                        </span>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}

function SideTable({ title, side }: { title: string; side: AssetReconciliationSide }) {
  const { t, locale } = useLocale();
  const state = assetSideState(side);
  return (
    <>
      <div className="panel-head">
        <h3>{title}</h3>
        <span className={`state ${STATE_TONE[state]}`}>{t(`cash.state.${state}`)}</span>
      </div>
      <div className="table-wrap">
        <table>
          <tbody>
            <tr><th scope="row">{t('p4.rec.register')}</th><td className="number">{formatAmount(side.register)}</td></tr>
            <tr><th scope="row">{t('p4.rec.ledger')}</th><td className="number">{formatAmount(side.ledgerBalance)}</td></tr>
            <tr><th scope="row">{t('cash.difference')}</th><td className="number">{formatAmount(side.difference)}</td></tr>
            <tr><th scope="row">{t('p4.rec.other')}</th><td className="number">{formatAmount(side.otherEntriesTotal)}</td></tr>
            {Number(side.unpostedTotal) !== 0 && <tr><th scope="row">{t('p4.rec.unposted')}</th><td className="number">{formatAmount(side.unpostedTotal)}</td></tr>}
            <tr><th scope="row">{t('cash.unexplained')}</th><td className="number"><strong>{formatAmount(side.unexplained)}</strong></td></tr>
          </tbody>
        </table>
      </div>
      {side.unpostedAssets.length > 0 && (
        <>
          <h3>{t('p4.rec.unposted')}</h3>
          <div className="table-wrap">
            <table>
              <thead><tr><th>{t('cash.col.date')}</th><th>{t('p4.rec.colAsset')}</th><th>{t('cash.col.account')}</th><th className="number">{t('cash.col.amount')}</th></tr></thead>
              <tbody>
                {side.unpostedAssets.map((u) => (
                  <tr key={u.assetId}>
                    <td className="nowrap">{u.acquisitionDate}</td><td><span className="account-code">{u.assetNumber}</span> {u.name}</td>
                    <td><span className="account-code">{u.accountCode ?? ''}</span></td><td className="number">{formatAmount(u.amount)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      )}
      {side.otherEntries.length > 0 && (
        <>
          <h3>{t('p4.rec.other')}</h3>
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>{t('cash.col.date')}</th><th>{t('cash.col.journal')}</th><th>{t('cash.col.source')}</th>
                  <th>{t('cash.col.description')}</th><th>{t('cash.col.account')}</th><th className="number">{t('cash.col.amount')}</th>
                </tr>
              </thead>
              <tbody>
                {side.otherEntries.map((e) => (
                  <tr key={`${e.journalId}-${e.accountCode}`}>
                    <td className="nowrap">{e.accountingDate}</td><td className="nowrap">{e.journalNumber}</td><td>{describeSource(e.source, locale)}</td>
                    <td>{e.description ?? ''}</td><td><span className="account-code">{e.accountCode}</span></td><td className="number">{formatAmount(e.amount)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      )}
    </>
  );
}

export type DisposableAsset = { id: string; assetNumber: string; name: string; bookValue: string };

/** Selling or writing off one asset: the date, what it fetched and where that went; shows the gain or loss. */
export function DisposeForm({ token, entityId, asset, accounts, notify, onDone, onClose, initialDate }: {
  token: string | null; entityId: string; asset: DisposableAsset; accounts: Account[] | null;
  notify: Notify; onDone: () => Promise<void>; onClose: () => void;
  /** The day to start from (a count's day, for a write-off); today otherwise. */
  initialDate?: string | undefined;
}) {
  const [form, setForm] = useState<DisposalForm>({ disposalDate: initialDate ?? today(), proceeds: '', proceedsAccountId: '' });
  const [problem, setProblem] = useState<Problem | string>('');
  const [busy, setBusy] = useState(false);
  const { t, locale } = useLocale();
  const set = (change: Partial<DisposalForm>) => setForm((f) => ({ ...f, ...change }));
  const result = disposalGainLoss(asset.bookValue, form.proceeds);
  const selling = Number(form.proceeds) > 0;

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const request = disposalRequest(form);
    if ('problem' in request) { setProblem(problemIn(request.problem, t(`p4.disp.problem.${request.problem}`))); return; }
    setProblem('');
    setBusy(true);
    try {
      const done = await disposeAsset(token, entityId, asset.id, request.body);
      const gain = Number(done.disposal_gain_loss);
      notify(t(gain < 0 ? 'p4.disp.doneLoss' : 'p4.disp.doneGain', { number: asset.assetNumber, amount: formatAmount(Math.abs(gain)) }), true);
      onClose();
      await onDone();
    } catch (e) {
      setProblem(errorText(e, t, t('p4.disp.failed')));
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="panel">
      <h2>{t('p4.disp.title', { number: asset.assetNumber, name: asset.name })}</h2>
      <form className="form" onSubmit={(e) => void save(e)} noValidate>
        <p className="muted full-line">{t('p4.disp.intro', { amount: formatAmount(asset.bookValue) })}</p>
        <div className="field"><label htmlFor="disp-date">{t('p4.disp.date')}</label><input id="disp-date" type="date" value={form.disposalDate} onChange={(e) => set({ disposalDate: e.target.value })} autoFocus /></div>
        <div className="field"><label htmlFor="disp-proceeds">{t('p4.disp.proceeds')}</label><input id="disp-proceeds" type="number" min="0" step="0.01" placeholder="0" value={form.proceeds} onChange={(e) => set({ proceeds: e.target.value })} /></div>
        <div className="field">
          <label htmlFor="disp-account">{t('p4.disp.account')}</label>
          <select id="disp-account" value={form.proceedsAccountId} disabled={!selling} onChange={(e) => set({ proceedsAccountId: e.target.value })}>
            <option value="">{selling ? t('fx.chooseAccount') : t('p4.disp.writeOff')}</option>
            {postableAccounts((accounts ?? []).filter((a) => a.accountType === 'ASSET'), form.disposalDate, form.proceedsAccountId).map((a) => <option key={a.id} value={a.id}>{accountName(a, locale)}</option>)}
          </select>
        </div>
        {result !== null && (
          <p className="full-line">
            <span className={`state ${isNegativeAmount(result) ? 'tone-warning' : 'tone-success'}`}>
              {t(isNegativeAmount(result) ? 'p4.disp.loss' : 'p4.disp.gain', { amount: formatAmount(result.replace('-', '')) })}
            </span>
          </p>
        )}
        <FormProblem problem={problem} form="disp" />
        <div className="actions">
          <button className="button" type="submit" disabled={busy}>{selling ? t('p4.disp.sell') : t('p4.disp.writeOffButton')}</button>
          <button className="button secondary" type="button" onClick={onClose}>{t('p4.cancel')}</button>
        </div>
      </form>
    </section>
  );
}

const newKey = () => globalThis.crypto?.randomUUID?.() ?? `imp-${Date.now()}-${Math.random().toString(36).slice(2)}`;

/**
 * Writing one asset down to its recoverable amount (or by an amount), with
 * why; shows the book value after. With `reversing`, writing some of its
 * impairment back up when the value has recovered (the API caps it).
 */
export function ImpairForm({ token, entityId, asset, notify, onDone, onClose, reversing = false }: {
  token: string | null; entityId: string; asset: DisposableAsset; notify: Notify; onDone: () => Promise<void>; onClose: () => void;
  reversing?: boolean;
}) {
  const [form, setForm] = useState<ImpairmentForm>({ impairmentDate: today(), by: 'recoverable', value: '', reason: '' });
  const [problem, setProblem] = useState<Problem | string>('');
  const [busy, setBusy] = useState(false);
  // One key per form: a second press while the first is on its way is the same impairment.
  const [key] = useState(newKey);
  const { t } = useLocale();
  const set = (change: Partial<ImpairmentForm>) => setForm((f) => ({ ...f, ...change }));
  const change = impairmentPreview(asset.bookValue, form, reversing);

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const request = impairmentRequest(form, asset.bookValue, key, reversing);
    if ('problem' in request) { setProblem(problemIn(request.problem === 'date' || request.problem === 'reason' ? request.problem : 'value', t(`p4.imp.problem.${request.problem}`))); return; }
    setProblem('');
    setBusy(true);
    try {
      const done = await (reversing ? reverseImpairment : impairAsset)(token, entityId, asset.id, request.body);
      notify(t(reversing ? 'p4.rev.done' : 'p4.imp.done', { number: asset.assetNumber, amount: formatAmount(done.amount), after: formatAmount(done.book_value_after) }), true);
      onClose();
      await onDone();
    } catch (e) {
      setProblem(errorText(e, t, t(reversing ? 'p4.rev.failed' : 'p4.imp.failed')));
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="panel">
      <h2>{t(reversing ? 'p4.rev.title' : 'p4.imp.title', { number: asset.assetNumber, name: asset.name })}</h2>
      <form className="form" onSubmit={(e) => void save(e)} noValidate>
        <p className="muted full-line">{t(reversing ? 'p4.rev.intro' : 'p4.imp.intro', { amount: formatAmount(asset.bookValue) })}</p>
        <div className="field"><label htmlFor="imp-date">{t('p4.imp.date')}</label><input id="imp-date" type="date" value={form.impairmentDate} onChange={(e) => set({ impairmentDate: e.target.value })} autoFocus /></div>
        <div className="field">
          <label htmlFor="imp-by">{t('p4.imp.by')}</label>
          <select id="imp-by" value={form.by} onChange={(e) => set({ by: e.target.value as ImpairmentForm['by'] })}>
            <option value="recoverable">{t('p4.imp.byRecoverable')}</option>
            <option value="amount">{t(reversing ? 'p4.rev.byAmount' : 'p4.imp.byAmount')}</option>
          </select>
        </div>
        <div className="field"><label htmlFor="imp-value">{form.by === 'recoverable' ? t('p4.imp.recoverable') : t(reversing ? 'p4.rev.amount' : 'p4.imp.amount')}</label><input id="imp-value" type="number" min="0" step="0.01" value={form.value} onChange={(e) => set({ value: e.target.value })} /></div>
        <div className="field full-line"><label htmlFor="imp-reason">{t('p4.imp.reason')}</label><textarea id="imp-reason" rows={2} maxLength={2000} value={form.reason} onChange={(e) => set({ reason: e.target.value })} /></div>
        {change !== null && scaledAmount(change) > BigInt(0) && (reversing || !isNegativeAmount(subtractAmounts(asset.bookValue, change))) && (
          <p className="full-line">
            <span className={`state ${reversing ? 'tone-success' : 'tone-warning'}`}>
              {t(reversing ? 'p4.rev.preview' : 'p4.imp.preview', { amount: formatAmount(change), after: formatAmount(reversing ? sumAmounts([asset.bookValue, change]) : subtractAmounts(asset.bookValue, change)) })}
            </span>
          </p>
        )}
        <FormProblem problem={problem} form="imp" />
        <div className="actions">
          <button className="button" type="submit" disabled={busy}>{t(reversing ? 'p4.rev.save' : 'p4.imp.save')}</button>
          <button className="button secondary" type="button" onClick={onClose}>{t('p4.cancel')}</button>
        </div>
      </form>
    </section>
  );
}

/** An asset's impairments, oldest first, with the journal each posted. */
export function ImpairmentsList({ token, entityId, assetId, version }: { token: string | null; entityId: string; assetId: string; version: string }) {
  const [rows, setRows] = useState<Impairment[] | null>(null);
  const [error, setError] = useState('');
  const { t } = useLocale();
  useEffect(() => {
    let current = true;
    listImpairments(token, entityId, assetId).then(
      (list) => { if (current) { setRows(list); setError(''); } },
      (e: unknown) => { if (current) setError(errorText(e, t, t('p4.imp.loadFailed'))); },
    );
    return () => { current = false; };
  }, [token, entityId, assetId, version, t]);
  if (error) return <p className="error" role="alert">{error}</p>;
  if (!rows || rows.length === 0) return null;
  return (
    <>
      <h3>{t('p4.imp.listTitle')}</h3>
      <div className="table-wrap">
        <table>
          <thead><tr><th>{t('p4.imp.date')}</th><th className="number">{t('p4.imp.amount')}</th><th className="number">{t('p4.imp.after')}</th><th>{t('p4.imp.reason')}</th><th>{t('p4.imp.journal')}</th></tr></thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.id}>
                <td className="nowrap">{r.impairment_date}</td>
                <td className="number">{r.kind === 'REVERSAL' ? <span className="state tone-success">{t('p4.rev.badge', { amount: formatAmount(r.amount) })}</span> : formatAmount(r.amount)}</td>
                <td className="number">{formatAmount(r.book_value_after)}</td>
                <td>{r.reason}</td>
                <td className="nowrap">{r.journal_number ?? ''}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </>
  );
}

/** Cost and accumulated depreciation in the register against the ledger. */
export function AssetLedgerPanel({ r, controls }: { r: AssetReconciliation | null; controls: ReactNode }) {
  const { t } = useLocale();
  return (
    <section className="panel">
      <div className="panel-head">
        <h2>{t('p4.rec.title')}</h2>
        {controls}
      </div>
      {!r && <p className="error" role="alert">{t('p4.rec.loadFailed')}</p>}
      {r && <>
      <p className="muted">{t('p4.rec.intro')} {t('cash.currency', { currency: r.currency })}</p>
      <SideTable title={t('p4.rec.cost')} side={r.cost} />
      <SideTable title={t('p4.rec.accumulated')} side={r.accumulated} />
      <p className="muted">{t('p4.rec.nbv', { register: formatAmount(r.netBookValue.register), ledger: formatAmount(r.netBookValue.ledger) })}</p>
      </>}
    </section>
  );
}

/**
 * The movement schedule for a window: cost and accumulated depreciation from
 * the start to the end, by category, as the notes to the accounts show it.
 */
export function AssetSchedulePanel({ token, entityId, refresh }: {
  token: string | null; entityId: string;
  /** Read again when it changes: the register's count and totals. */
  refresh?: string;
}) {
  const { t } = useLocale();
  const [fromDate, setFromDate] = useState(() => `${today().slice(0, 4)}-01-01`);
  const [toDate, setToDate] = useState(() => today());
  const [schedule, setSchedule] = useState<AssetSchedule | null>(null);
  const [error, setError] = useState('');
  const [showAssets, setShowAssets] = useState(false);

  useEffect(() => {
    if (!fromDate || !toDate) return;
    let current = true;
    loadAssetSchedule(token, entityId, fromDate, toDate).then(
      (loaded) => { if (current) { setSchedule(loaded); setError(''); } },
      (e: unknown) => { if (current) { setSchedule(null); setError(errorText(e, t, t('fail.loadTheAssetSchedule'))); } },
    );
    return () => { current = false; };
  }, [token, entityId, fromDate, toDate, refresh, t]);

  function exportCsv() {
    if (!schedule) return;
    const csv = assetScheduleCsv(schedule, (key) => t(key), t('p4.sch.total'));
    const blob = new globalThis.Blob([String.fromCharCode(0xfeff), csv], { type: 'text/csv;charset=utf-8' });
    const url = globalThis.URL.createObjectURL(blob);
    const link = globalThis.document.createElement('a');
    link.href = url;
    link.download = `asset-schedule_${schedule.fromDate}_${schedule.toDate}.csv`;
    link.click();
    globalThis.URL.revokeObjectURL(url);
  }

  const columns = schedule ? [...schedule.categories.map((c) => ({ key: c.categoryId, head: c.name || c.code, figures: c as ScheduleFigures })), { key: 'total', head: t('p4.sch.total'), figures: schedule.totals }] : [];
  return (
    <section className="panel asset-schedule">
      <div className="panel-head">
        <h2>{t('p4.sch.title')}</h2>
        <div className="inline-form">
          <label htmlFor="sch-from">{t('rep.from')}</label>
          <input id="sch-from" type="date" required value={fromDate} onChange={(e) => setFromDate(e.target.value)} />
          <label htmlFor="sch-to">{t('rep.to')}</label>
          <input id="sch-to" type="date" required value={toDate} onChange={(e) => setToDate(e.target.value)} />
          <button type="button" className="button secondary" disabled={!schedule} onClick={exportCsv}><Download size={16} aria-hidden="true" /> {t('report.exportCsv')}</button>
          {schedule && <Link className="button secondary" href={assetRegisterHref(schedule.fromDate, schedule.toDate)}><Printer size={16} aria-hidden="true" /> {t('report.print')}</Link>}
        </div>
      </div>
      {error && <p className="error" role="alert">{error}</p>}
      {schedule && <>
        <p className="muted">{t('p4.sch.intro')} {t('cash.currency', { currency: schedule.currency })}</p>
        {schedule.categories.length === 0 ? <p className="empty">{t('p4.sch.empty')}</p> : <>
          <div className="table-wrap">
            <table className="schedule-table">
              <thead>
                <tr><th />{columns.map((c) => <th key={c.key} className="number">{c.head}</th>)}</tr>
              </thead>
              <tbody>
                {SCHEDULE_ROWS.map(([key, figure], i) => figure === null ? (
                  <tr key={i} className="schedule-heading"><th colSpan={columns.length + 1} scope="rowgroup">{t(key)}</th></tr>
                ) : (
                  <tr key={i} className={key === 'p4.sch.atEnd' ? 'schedule-total' : undefined}>
                    <th scope="row">{t(key)}</th>
                    {columns.map((c) => <td key={c.key} className="number">{formatAmount(c.figures[figure])}</td>)}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <button type="button" className="link-button" aria-expanded={showAssets} onClick={() => setShowAssets((v) => !v)}>
            {t(showAssets ? 'p4.sch.hideAssets' : 'p4.sch.showAssets')}
          </button>
          {showAssets && (
            <div className="table-wrap">
              <table>
                <thead>
                  <tr>
                    <th>{t('p4.sch.asset')}</th>
                    <th className="number">{t('p4.sch.carryingStart')}</th><th className="number">{t('p4.sch.additions')}</th>
                    <th className="number">{t('p4.sch.charge')}</th><th className="number">{t('p4.sch.disposedValue')}</th>
                    <th className="number">{t('p4.sch.carryingEnd')}</th>
                  </tr>
                </thead>
                <tbody>
                  {schedule.categories.flatMap((c) => c.assets.map((a) => (
                    <tr key={a.assetId}>
                      <td><span className="account-code">{a.assetNumber}</span> {a.name}{a.disposalDate && <span className="tag">{t('p4.sch.disposedOn', { day: a.disposalDate })}</span>}</td>
                      <td className="number">{formatAmount(a.netBookValueOpening)}</td>
                      <td className="number">{formatAmount(a.additions)}</td>
                      <td className="number">{formatAmount(a.charge)}</td>
                      <td className="number">{formatAmount(subtractAmounts(a.costDisposals, a.depreciationDisposals))}</td>
                      <td className="number">{formatAmount(a.netBookValueClosing)}</td>
                    </tr>
                  )))}
                </tbody>
              </table>
            </div>
          )}
        </>}
      </>}
    </section>
  );
}
