/**
 * The printable chart of accounts, for the accounting manual and the audit file: the accounts by type
 * (assets, liabilities, equity, revenue, expenses), each indented under its parent as on the screen,
 * with its English and Arabic names side by side, its normal balance and its flags (inactive, control,
 * blocked, to reconcile, one currency only, active until), then lines for who prepared and who approved
 * it. Inactive accounts are left out unless asked for. Worked out from GET accounts; the page
 * (app/accounts/print) only lays it out.
 */
import { ACCOUNT_TYPES, accountTree, defaultNormalBalance, typePlural, type Account, type AccountType } from './accounts';
import { translate, type Locale, type MessageKey } from './i18n';
import type { PrintSeller } from './invoice-print';

export type ChartPrintRow = { key: string; code: string; depth: number; heading: boolean; nameEn: string; nameAr: string; normal: string; flags: string[] };
export type ChartDocument = {
  company: { name: string; details: string[] };
  inactive: boolean; count: number;
  sections: Array<{ type: AccountType; title: string; rows: ChartPrintRow[] }>;
  signatures: [MessageKey, MessageKey];
};

const present = (value: string | null | undefined): value is string => !!value && value.trim() !== '';

export function chartDocument(accounts: Account[], company: PrintSeller, inactive: boolean, locale: Locale = 'en'): ChartDocument {
  const T = (key: MessageKey, params?: Record<string, string>) => translate(locale, key, params);
  const kept = inactive ? accounts : accounts.filter((a) => a.isActive);
  const tree = accountTree(kept);
  const flags = (a: Account) => [
    !a.isActive ? T('ca.inactive') : null,
    a.normalBalance !== defaultNormalBalance(a.accountType) ? T('ca.contra') : null,
    a.isControlAccount ? T('ca.controlTag') : null,
    a.blockedForPosting ? T('ca.blocked') : null,
    a.reconciliationRequired ? T('ca.reconcileTag') : null,
    a.currencyRestriction ? T('ca.onlyTag', { code: a.currencyRestriction }) : null,
    a.activeTo ? T('ca.until', { date: a.activeTo }) : null,
  ].filter(present);
  return {
    company: {
      name: company.legalName || company.name,
      details: [present(company.taxId) ? T('print.taxId', { value: company.taxId }) : null,
        present(company.registrationNumber) ? T('print.registration', { value: company.registrationNumber }) : null].filter(present),
    },
    inactive, count: kept.length,
    sections: ACCOUNT_TYPES.map((type) => ({
      type, title: typePlural(type, locale),
      rows: tree.filter((r) => r.account.accountType === type).map(({ account: a, depth, hasChildren }) => ({
        key: a.id, code: a.code, depth, heading: hasChildren, nameEn: a.nameEn, nameAr: a.nameAr,
        normal: T(a.normalBalance === 'DEBIT' ? 'ca.debit' : 'ca.credit'), flags: flags(a),
      })),
    })).filter((s) => s.rows.length > 0),
    signatures: ['valprint.sign.prepared', 'rordprint.approved'],
  };
}

export const chartPrintHref = (inactive: boolean) => `/accounts/print${inactive ? '?inactive=1' : ''}`;
