'use client';

import { Plus } from 'lucide-react';
import { FormEvent, useState, type ReactNode } from 'react';
import { formatAmount } from '../lib/amounts';
import {
  CATEGORY_ACCOUNT_TYPES, DEPRECIATION_METHODS, assetSideState, blankCategory, categoryRequest, createCategory,
  type AssetCategory, type AssetReconciliation, type AssetReconciliationSide, type CategoryForm,
} from '../lib/assets';
import { accountName, type Account } from '../lib/fx-revaluation';
import { describeSource } from '../lib/journals';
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
  const [problem, setProblem] = useState('');
  const [busy, setBusy] = useState(false);
  const { t, locale } = useLocale();
  const set = (change: Partial<CategoryForm>) => setForm((f) => (f ? { ...f, ...change } : f));

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!form) return;
    const request = categoryRequest(form);
    if ('problem' in request) { setProblem(t(`p4.cat.problem.${request.problem}`)); return; }
    setProblem('');
    setBusy(true);
    try {
      await createCategory(token, entityId, request.body);
      notify(t('p4.cat.added', { code: form.code.trim() }), true);
      setForm(null);
      await onChanged();
    } catch (e) {
      setProblem(e instanceof Error && e.message ? e.message : t('p4.cat.failed'));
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
                {(accounts ?? []).filter((a) => a.accountType === CATEGORY_ACCOUNT_TYPES[field])
                  .map((a) => <option key={a.id} value={a.id}>{accountName(a, locale)}</option>)}
              </select>
            </div>
          ))}
          {problem && <p className="error full-line" role="alert">{problem}</p>}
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
              <tr><th>{t('p4.cat.code')}</th><th>{t('p4.cat.name')}</th><th>{t('p4.cat.colMethod')}</th><th>{t('p4.cat.colLife')}</th><th>{t('p4.cat.asset')}</th></tr>
            </thead>
            <tbody>
              {categories.map((c) => {
                const complete = c.asset_account_id && c.accumulated_depreciation_account_id && c.depreciation_expense_account_id;
                const asset = (accounts ?? []).find((a) => a.id === c.asset_account_id);
                return (
                  <tr key={c.id}>
                    <td><span className="account-code">{c.code}</span></td>
                    <td><strong className="cell-title">{c.name}</strong></td>
                    <td>{(DEPRECIATION_METHODS as readonly string[]).includes(c.depreciation_method) ? t(`p4.cat.method.${c.depreciation_method}`) : c.depreciation_method}</td>
                    <td>{t('p4.cat.months', { n: c.useful_life_months })}</td>
                    <td>{complete ? (asset ? accountName(asset, locale) : '') : <span className="state tone-warning">{t('p4.cat.noAccounts')}</span>}</td>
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

/** Cost and accumulated depreciation in the register against the ledger. */
export function AssetLedgerPanel({ r, controls }: { r: AssetReconciliation | null; controls: ReactNode }) {
  const { t } = useLocale();
  return (
    <section className="panel">
      <div className="panel-head">
        <h2>{t('p4.rec.title')}</h2>
        {controls}
      </div>
      {!r && <p className="error">{t('p4.rec.loadFailed')}</p>}
      {r && <>
      <p className="muted">{t('p4.rec.intro')} {t('cash.currency', { currency: r.currency })}</p>
      <SideTable title={t('p4.rec.cost')} side={r.cost} />
      <SideTable title={t('p4.rec.accumulated')} side={r.accumulated} />
      <p className="muted">{t('p4.rec.nbv', { register: formatAmount(r.netBookValue.register), ledger: formatAmount(r.netBookValue.ledger) })}</p>
      </>}
    </section>
  );
}
