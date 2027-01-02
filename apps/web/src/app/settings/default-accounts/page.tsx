'use client';

import { Pencil } from 'lucide-react';
import { useEffect, useState, type FormEvent } from 'react';
import { DEFAULT_ACCOUNT_GROUPS, DefaultAccountSelects } from '../../../components/DefaultAccountSelects';
import { FormDialog } from '../../../components/FormDialog';
import { LoadProblem } from '../../../components/LoadProblem';
import { useLocale } from '../../../components/LocaleProvider';
import { PageHeader } from '../../../components/PageHeader';
import { ScreenMessage } from '../../../components/ScreenMessage';
import { SessionNotice } from '../../../components/SessionNotice';
import { useSession } from '../../../components/SessionProvider';
import { Sidebar } from '../../../components/Sidebar';
import { can } from '../../../lib/access';
import { errorText } from '../../../lib/api-error';
import {
  DEFAULT_ACCOUNT_TYPES, NO_DEFAULT_ACCOUNTS, getDefaultAccounts, saveDefaultAccounts, type DefaultAccountField, type DefaultAccounts, type SavedDefaultAccounts,
} from '../../../lib/default-accounts';
import { accountLabel } from '../../../lib/fx-revaluation';
import { useAccounts } from '../../../lib/use-accounts';
import { useLoads } from '../../../lib/use-loads';
import { useTaxCodes } from '../../../lib/use-tax-codes';

/**
 * Settings › Default accounts: the income, expense, tax and stock accounts and the tax codes invoices take by
 * themselves, for the whole company. An item can name its own instead (Inventory, the item's accounts).
 */
export default function DefaultAccountsPage() {
  const { token, entityId, access } = useSession();
  const { t, locale } = useLocale();
  const loads = useLoads();
  const accounts = useAccounts(token, entityId, loads.watch);
  const taxCodes = useTaxCodes(token, entityId, true);
  const [saved, setSaved] = useState<SavedDefaultAccounts | null>(null);
  const [form, setForm] = useState<DefaultAccounts | null>(null);
  const [fillItems, setFillItems] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const mayManage = can(access, 'manageAccounts');
  const groups = DEFAULT_ACCOUNT_GROUPS.filter((g) => g.id !== 'stock' || !access?.modulesOff?.includes('inventory'));

  useEffect(() => {
    if (!token || !entityId) return;
    let current = true;
    getDefaultAccounts(token, entityId).then((found) => { if (current) setSaved(found); }, (e: unknown) => { if (current) setError(errorText(e, t, t('dacc.loadFailed'))); });
    return () => { current = false; };
  }, [token, entityId, t]);

  const nameOf = (field: DefaultAccountField) => {
    const id = saved?.[field];
    if (!id) return <span className="muted">{t('stk.ia.notSet')}</span>;
    if (DEFAULT_ACCOUNT_TYPES[field]) return accounts ? accountLabel(accounts, id, locale) : '…';
    const code = taxCodes.find((c) => c.id === id);
    return code ? `${code.code} · ${locale === 'ar' && code.nameAr ? code.nameAr : code.nameEn}` : '…';
  };

  // Offered when there are such items, the person may change items, and there is an account to give them.
  const incomplete = saved?.itemsWithoutAccounts ?? 0;
  const mayFill = incomplete > 0 && can(access, 'createItem') && Boolean(form?.inventoryAccountId || form?.cogsAccountId);
  async function save(event: FormEvent) {
    event.preventDefault();
    if (!form) return;
    setBusy(true); setError(''); setNotice('');
    try {
      const done = await saveDefaultAccounts(token, entityId, { ...form, fillItems: mayFill && fillItems });
      setSaved(done.saved);
      setForm(null);
      setNotice(done.itemsFilled > 0 ? t('dacc.savedItems', { count: done.itemsFilled }) : t('dacc.saved'));
    } catch (e) {
      setError(errorText(e, t, t('dacc.saveFailed')));
    } finally {
      setBusy(false);
    }
  }
  const open = () => {
    if (!saved) return;
    const { itemsWithoutAccounts: _count, ...chosen } = saved;
    setError(''); setNotice(''); setFillItems(true);
    setForm({ ...NO_DEFAULT_ACCOUNTS, ...chosen });
  };

  return (
    <div className="shell">
      <Sidebar active="default-accounts" />
      <main className="main">
        <PageHeader screen="default-accounts" title="Default accounts" actions={mayManage && saved ? (
          <button className="button" type="button" onClick={open}><Pencil size={16} aria-hidden="true" /> {t('dacc.change')}</button>
        ) : undefined} />
        <SessionNotice />
        <LoadProblem loads={loads} />
        <ScreenMessage text={error} />
        <ScreenMessage ok text={notice} />
        {saved && groups.map((group) => (
          <section key={group.id} className="panel" aria-labelledby={`dacc-${group.id}`}>
            <h2 id={`dacc-${group.id}`}>{t(`dacc.group.${group.id}`)}</h2>
            <p className="muted">{t(`dacc.intro.${group.id}`)}</p>
            <dl className="facts">
              {group.fields.map((field) => <div key={field}><dt>{t(`dacc.${field}`)}</dt><dd>{nameOf(field)}</dd></div>)}
            </dl>
            {group.id === 'stock' && incomplete > 0 && <p className="muted">{t('dacc.incomplete', { count: incomplete })}</p>}
          </section>
        ))}
        {form && (
          <FormDialog title={t('dacc.title')} onClose={() => setForm(null)}>
            <p className="muted">{t('dacc.formIntro')}</p>
            <form className="form" onSubmit={(e) => void save(e)}>
              <DefaultAccountSelects accounts={accounts} taxCodes={taxCodes} value={form} idPrefix="dacc" groups={groups.map((g) => g.id)}
                onChange={(field, id) => setForm({ ...form, [field]: id })} />
              {mayFill && (
                <label className="checkbox full-line">
                  <input type="checkbox" checked={fillItems} onChange={(e) => setFillItems(e.target.checked)} /> {t('dacc.fillItems', { count: incomplete })}
                </label>
              )}
              <div className="actions">
                <button className="button" type="submit" disabled={busy}>{t('stk.ia.save')}</button>
                <button className="button secondary" type="button" onClick={() => setForm(null)}>{t('stk.cancel')}</button>
              </div>
            </form>
          </FormDialog>
        )}
      </main>
    </div>
  );
}
