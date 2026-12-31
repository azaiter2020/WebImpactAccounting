'use client';

import { SeriesHint } from './SeriesHint';
import { useSeries } from './useSeries';
import { Archive, ArchiveRestore, List, Pencil, Plus } from 'lucide-react';
import { FormEvent, useCallback, useEffect, useState } from 'react';
import { FormDialog } from './FormDialog';
import { RenameDialog } from './RenameDialog';
import { ScreenMessage } from './ScreenMessage';
import { LoadProblem } from './LoadProblem';
import { FormProblem } from './FormProblem';
import { useLocale } from './LocaleProvider';
import { useSession } from './SessionProvider';
import { CashAccountActivity } from './CashAccountActivity';
import { can } from '../lib/access';
import { errorText } from '../lib/api-error';
import { cashAccountProblem, createCashAccount, listCashAccounts, updateCashAccount, type CashAccount, type CashAccountForm } from '../lib/ar-ap';
import { listCurrencies, type Currency } from '../lib/currencies';
import { accountLabel, listAccounts, postableAccounts, type Account } from '../lib/fx-revaluation';
import { listEntities } from '../lib/session';
import { useLoads } from '../lib/use-loads';

const blank = (currency: string): CashAccountForm => ({ code: '', name: '', accountType: 'BANK', currency, glAccountId: '', bankName: '', iban: '' });

/**
 * The company's cash and bank accounts: what receipts and payments are taken
 * into or paid from. Each keeps its money on an asset account of the ledger.
 */
export function CashAccountsPanel({ version = 0 }: { version?: number }) {
  const { token, entityId, access } = useSession();
  const { t, locale } = useLocale();
  const canManage = can(access, 'manageCashAccounts');
  const [accounts, setAccounts] = useState<CashAccount[] | null>(null);
  const [ledger, setLedger] = useState<Account[]>([]);
  const [currencies, setCurrencies] = useState<Currency[]>([]);
  const [baseCurrency, setBaseCurrency] = useState('');
  const [form, setForm] = useState<CashAccountForm | null>(null);
  const series = useSeries(token, entityId, 'CASH_ACCOUNT', canManage, form === null);
  const [renaming, setRenaming] = useState<{ id: string; name: string } | null>(null);
  const [viewing, setViewing] = useState<CashAccount | null>(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ text: string; ok: boolean; field?: string } | null>(null);

  const loads = useLoads();
  const { settle, watch } = loads;

  const load = useCallback(async () => {
    if (!token || !entityId) return;
    setAccounts(await settle('listCashAccounts', listCashAccounts(token, entityId), []));
  }, [token, entityId, settle]);

  useEffect(() => { void load(); }, [load]);
  useEffect(() => {
    if (!token || !entityId || !canManage) return;
    let current = true;
    watch('listAccounts', listAccounts(token, entityId).then((list) => { if (current) setLedger(list); }));
    watch('listCurrencies', listCurrencies(token).then((list) => { if (current) setCurrencies(list); }));
    watch('listEntities', listEntities(token).then((list) => { if (current) setBaseCurrency(list.find((e) => e.id === entityId)?.baseCurrency ?? ''); }));
    return () => { current = false; };
  }, [token, entityId, canManage, watch]);

  const assets = postableAccounts(ledger.filter((a) => a.accountType === 'ASSET'));
  const edit = (change: Partial<CashAccountForm>) => setForm((f) => (f ? { ...f, ...change } : f));

  async function add(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!form) return;
    const problem = cashAccountProblem(form);
    if (problem) { setMessage({ text: t(`cashacc.problem.${problem}`), ok: false, field: problem }); return; }
    setBusy(true);
    try {
      const made = await createCashAccount(token, entityId, form);
      setMessage({ text: t('cashacc.added', { code: made.code }), ok: true });
      setForm(null);
      await load();
    } catch (e) {
      setMessage({ text: errorText(e, t, t('cashacc.failed')), ok: false });
    } finally {
      setBusy(false);
    }
  }

  async function change(account: CashAccount, patch: { name?: string; isActive?: boolean }, done: 'cashacc.renamed' | 'cashacc.retired' | 'cashacc.restored') {
    setBusy(true);
    try {
      await updateCashAccount(token, entityId, account.id, patch);
      setRenaming(null);
      setMessage({ text: t(done, { code: account.code }), ok: true });
      await load();
    } catch (e) {
      setMessage({ text: errorText(e, t, t('cashacc.failed')), ok: false });
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="panel">
      <div className="panel-head">
        <h2>{t('cashacc.title')} {accounts && <span className="tab-count">{accounts.length}</span>}</h2>
        {canManage && (
          <button className="button secondary" type="button" onClick={() => { setForm(blank(currencies.some((c) => c.code === baseCurrency) ? baseCurrency : currencies[0]?.code ?? '')); setMessage(null); }}>
            <Plus size={16} aria-hidden="true" /> {t('cashacc.add')}
          </button>
        )}
      </div>
      <p className="muted">{t('cashacc.intro')}</p>
      <LoadProblem loads={loads} />
      {message && (message.ok ? <ScreenMessage ok text={message.text} /> : <FormProblem problem={message} form="ca" className="error" />)}

      {form && (
        <FormDialog title={t('cashacc.add')} onClose={() => setForm(null)}>
          <form className="form" onSubmit={(e) => void add(e)} noValidate>
            <div className="field"><label htmlFor="ca-code">{t('cashacc.code')}</label><input id="ca-code" placeholder={series?.next} aria-describedby={series ? 'ca-code-hint' : undefined} maxLength={50} value={form.code} onChange={(e) => edit({ code: e.target.value })} />
              <SeriesHint id="ca-code-hint" series={series} /></div>
            <div className="field"><label htmlFor="ca-name">{t('cashacc.name')}</label><input id="ca-name" maxLength={255} value={form.name} onChange={(e) => edit({ name: e.target.value })} /></div>
            <div className="field">
              <label htmlFor="ca-type">{t('cashacc.type')}</label>
              <select id="ca-type" value={form.accountType} onChange={(e) => edit({ accountType: e.target.value as CashAccountForm['accountType'] })}>
                <option value="BANK">{t('cashacc.type.BANK')}</option>
                <option value="CASH">{t('cashacc.type.CASH')}</option>
              </select>
            </div>
            <div className="field">
              <label htmlFor="ca-currency">{t('cashacc.currency')}</label>
              <select id="ca-currency" value={form.currency} onChange={(e) => edit({ currency: e.target.value })}>
                {currencies.map((c) => <option key={c.code} value={c.code}>{c.code} {c.nameEn}</option>)}
              </select>
            </div>
            <div className="field">
              <label htmlFor="ca-ledger">{t('cashacc.ledger')}</label>
              <select id="ca-ledger" value={form.glAccountId} onChange={(e) => edit({ glAccountId: e.target.value })}>
                <option value="">{t('cashacc.chooseLedger')}</option>
                {assets.map((a) => <option key={a.id} value={a.id}>{accountLabel(ledger, a.id, locale)}</option>)}
              </select>
            </div>
            {form.accountType === 'BANK' && (
              <>
                <div className="field"><label htmlFor="ca-bank">{t('cashacc.bank')}</label><input id="ca-bank" maxLength={255} value={form.bankName} onChange={(e) => edit({ bankName: e.target.value })} /></div>
                <div className="field"><label htmlFor="ca-iban">{t('cashacc.iban')}</label><input id="ca-iban" maxLength={100} dir="ltr" value={form.iban} onChange={(e) => edit({ iban: e.target.value })} /></div>
              </>
            )}
            <div className="actions">
              <button className="button" type="submit" disabled={busy}>{t('cashacc.save')}</button>
              <button className="button secondary" type="button" onClick={() => setForm(null)}>{t('stk.cancel')}</button>
            </div>
          </form>
        </FormDialog>
      )}

      {accounts && accounts.length === 0 && <p className="empty">{t('cashacc.none')}</p>}
      {accounts && accounts.length > 0 && (
        <div className="table-wrap">
          <table>
            <thead>
              <tr>
                <th>{t('cashacc.code')}</th><th>{t('cashacc.name')}</th><th>{t('cashacc.type')}</th><th>{t('cashacc.currency')}</th>
                <th>{t('cashacc.ledger')}</th><th>{t('cashacc.bank')}</th><th>{t('stk.wh.status')}</th><th aria-label={t('stk.wh.actions')} />
              </tr>
            </thead>
            <tbody>
              {accounts.map((a) => (
                <tr key={a.id}>
                  <td className="nowrap"><span className="account-code">{a.code}</span></td>
                  <td>
                    {a.name}
                    {renaming?.id === a.id && (
                      <RenameDialog code={a.code} label={t('cashacc.name')} name={renaming.name} busy={busy} onChange={(name) => setRenaming({ id: a.id, name })}
                        onSave={(name) => void change(a, { name }, 'cashacc.renamed')} onClose={() => setRenaming(null)} />
                    )}
                  </td>
                  <td>{t(a.accountType === 'CASH' ? 'cashacc.type.CASH' : 'cashacc.type.BANK')}</td>
                  <td>{a.currency}</td>
                  <td>{ledger.some((l) => l.id === a.glAccountId) ? accountLabel(ledger, a.glAccountId!, locale) : '—'}</td>
                  <td>{[a.bankName, a.iban].filter(Boolean).join(' · ')}</td>
                  <td><span className={`state ${a.isActive ? 'tone-success' : 'tone-neutral'}`}>{t(a.isActive ? 'stk.wh.active' : 'stk.wh.retired')}</span></td>
                  <td className="row-actions">
                    <button className="icon-button" type="button" title={t('cashact.open')} aria-label={`${t('cashact.open')} ${a.code}`}
                      aria-pressed={viewing?.id === a.id} onClick={() => setViewing(viewing?.id === a.id ? null : a)}><List size={16} aria-hidden="true" /></button>
                    {canManage && (
                        <>
                          <button className="icon-button" type="button" disabled={busy} title={t('stk.wh.rename')} aria-label={`${t('stk.wh.rename')} ${a.code}`}
                            onClick={() => setRenaming({ id: a.id, name: a.name })}><Pencil size={16} aria-hidden="true" /></button>
                          <button className="icon-button" type="button" disabled={busy}
                            title={t(a.isActive ? 'stk.wh.retire' : 'stk.wh.restore')} aria-label={`${t(a.isActive ? 'stk.wh.retire' : 'stk.wh.restore')} ${a.code}`}
                            onClick={() => void change(a, { isActive: !a.isActive }, a.isActive ? 'cashacc.retired' : 'cashacc.restored')}>
                            {a.isActive ? <Archive size={16} aria-hidden="true" /> : <ArchiveRestore size={16} aria-hidden="true" />}
                          </button>
                        </>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {viewing && <CashAccountActivity key={`${viewing.id}-${version}`} account={viewing} onClose={() => setViewing(null)} />}
    </section>
  );
}
