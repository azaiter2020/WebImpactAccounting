'use client';

import { useLocale } from './LocaleProvider';
import { accountName, postableAccounts, type Account } from '../lib/fx-revaluation';
import { DEFAULT_ACCOUNT_TYPES, type DefaultAccountField, type DefaultAccounts } from '../lib/default-accounts';
import { lineTaxCodes } from '../lib/invoice-tax';
import { localToday } from '../lib/periods';
import type { TaxCode } from '../lib/tax-codes';

export const DEFAULT_ACCOUNT_GROUPS = [
  { id: 'sold', fields: ['salesAccountId', 'salesTaxCodeId', 'salesTaxAccountId'] },
  { id: 'bought', fields: ['purchaseAccountId', 'purchaseTaxCodeId', 'purchaseTaxAccountId'] },
  { id: 'stock', fields: ['inventoryAccountId', 'cogsAccountId'] },
] as const satisfies readonly { id: string; fields: readonly DefaultAccountField[] }[];

/**
 * The accounts and tax codes used when selling, when buying and for stock: the company's default ones, or an item's
 * own. `fallback`: what is used where none is chosen, named in the empty choice.
 */
export function DefaultAccountSelects({ accounts, taxCodes, value, onChange, idPrefix, fallback, locked, lockedHint, groups }: {
  accounts: Account[] | null; taxCodes: TaxCode[]; value: DefaultAccounts; onChange: (field: DefaultAccountField, id: string | null) => void; idPrefix: string;
  fallback?: DefaultAccounts; locked?: DefaultAccountField; lockedHint?: string; groups?: readonly string[];
}) {
  const { t, locale } = useLocale();
  const nameOf = (field: DefaultAccountField, id: string | null | undefined): string | null => {
    if (!id) return null;
    if (!DEFAULT_ACCOUNT_TYPES[field]) return taxCodes.find((c) => c.id === id)?.code ?? null;
    const account = accounts?.find((a) => a.id === id);
    return account ? accountName(account, locale) : null;
  };
  return (
    <div className="full-line account-groups">
      {DEFAULT_ACCOUNT_GROUPS.filter((g) => !groups || groups.includes(g.id)).map((group) => (
        <fieldset key={group.id} className="form-group">
          <legend>{t(`dacc.group.${group.id}`)}</legend>
          {group.fields.map((field) => {
            const types = DEFAULT_ACCOUNT_TYPES[field];
            const usual = nameOf(field, fallback?.[field]);
            return (
              <div className="field" key={field}>
                <label htmlFor={`${idPrefix}-${field}`}>{t(`dacc.${field}`)}</label>
                <select id={`${idPrefix}-${field}`} value={value[field] ?? ''} disabled={field === locked} onChange={(e) => onChange(field, e.target.value || null)}>
                  <option value="">{usual ? t('dacc.company', { name: usual }) : t('stk.ia.none')}</option>
                  {types
                    ? postableAccounts((accounts ?? []).filter((a) => types.includes(a.accountType) || a.id === value[field]), undefined, value[field])
                      .map((a) => <option key={a.id} value={a.id}>{accountName(a, locale)}</option>)
                    : lineTaxCodes(taxCodes, localToday(new Date()), value[field] ?? undefined)
                      .map((c) => <option key={c.id} value={c.id}>{c.code} ({c.rate}%)</option>)}
                </select>
                {field === locked && lockedHint && <p className="muted">{lockedHint}</p>}
                {field === 'purchaseAccountId' && <p className="muted">{t('dacc.purchaseHint')}</p>}
              </div>
            );
          })}
        </fieldset>
      ))}
    </div>
  );
}
