/**
 * The printable subledger reconciliation: receivables and payables from the posted documents against
 * their control accounts as of a date, as a working paper to file with the month-end. For each side:
 * whether it agrees, the totals, each control account, and the entries posted to them without a
 * document (which explain the difference). Worked out from GET ar-ap-reconciliation; the page
 * (app/cash/reconciliation) only lays it out.
 */
import { formatAmount, isZeroAmount } from './amounts';
import { translate, type Locale, type MessageKey } from './i18n';
import type { PrintSeller } from './invoice-print';
import { describeSource } from './journals';
import { reconciliationState, type Reconciliation, type ReconciliationSide } from './reconciliation';

export type ReconciliationSideDocument = {
  title: MessageKey; state: MessageKey; attention: boolean; invoices: number;
  totals: Array<{ label: MessageKey; amount: string; strong?: boolean }>;
  accounts: Array<{ key: string; account: string; subledger: string; ledger: string; difference: string }>;
  entries: Array<{ key: string; date: string; journal: string; source: string; description: string; account: string; amount: string }>;
};
export type SubledgerReconciliationDocument = {
  asOf: string; currency: string; company: { name: string; details: string[] };
  sides: [ReconciliationSideDocument, ReconciliationSideDocument];
  signatures: [MessageKey, MessageKey];
};

const present = (value: string | null | undefined): value is string => !!value && value.trim() !== '';

function side(s: ReconciliationSide, title: MessageKey, locale: Locale): ReconciliationSideDocument {
  const state = reconciliationState(s);
  return {
    title, state: `cash.state.${state}`, attention: state === 'unexplained', invoices: s.invoiceCount,
    totals: [
      { label: 'cash.subledger', amount: formatAmount(s.openBalance) },
      { label: 'cash.ledger', amount: formatAmount(s.ledgerBalance) },
      { label: 'cash.difference', amount: formatAmount(s.difference) },
      { label: 'cash.otherTotal', amount: formatAmount(s.otherEntriesTotal) },
      { label: 'cash.unexplained', amount: formatAmount(s.unexplained), strong: true },
    ],
    accounts: s.accounts.map((a) => ({
      key: a.accountId, account: `${a.code} ${a.name}`.trim(), subledger: formatAmount(a.subledger), ledger: formatAmount(a.ledger),
      difference: isZeroAmount(a.difference) ? '' : formatAmount(a.difference),
    })),
    entries: [...s.otherEntries]
      .sort((a, b) => a.accountingDate.localeCompare(b.accountingDate) || a.journalNumber.localeCompare(b.journalNumber))
      .map((e) => ({
        key: `${e.journalId}-${e.accountCode}`, date: e.accountingDate, journal: e.journalNumber, source: describeSource(e.source, locale),
        description: e.description ?? '', account: e.accountCode, amount: formatAmount(e.amount),
      })),
  };
}

export function subledgerReconciliationDocument(r: Reconciliation, company: PrintSeller, locale: Locale = 'en'): SubledgerReconciliationDocument {
  const T = (key: MessageKey, params?: Record<string, string>) => translate(locale, key, params);
  return {
    asOf: r.asOfDate, currency: r.currency,
    company: {
      name: company.legalName || company.name,
      details: [present(company.taxId) ? T('print.taxId', { value: company.taxId }) : null,
        present(company.registrationNumber) ? T('print.registration', { value: company.registrationNumber }) : null].filter(present),
    },
    sides: [side(r.ar, 'cash.ar', locale), side(r.ap, 'cash.ap', locale)],
    signatures: ['valprint.sign.prepared', 'valprint.sign.reviewed'],
  };
}

export const subledgerReconciliationHref = (asOf: string) => `/cash/reconciliation?asOf=${encodeURIComponent(asOf)}`;
