/**
 * The printable payment run: the supplier invoices a run pays, by supplier, with where each
 * supplier is paid, for whoever approves the run to check and sign. Worked out from the run and
 * the company; the page (app/ap/payment-runs/print) only lays it out. Amounts are in the run's
 * currency.
 */
import { amountInWords } from './amount-words';
import { formatAmount } from './amounts';
import { paymentMethodLabel } from './ar-ap';
import { translate, type Locale, type MessageKey } from './i18n';
import type { PrintSeller } from './invoice-print';
import { bySupplier, type PaymentRunDetail } from './payment-runs';
import { formatIban } from '@impact-erp/domain/bank-account';

export type RunDocument = {
  number: string; date: string; status: string; currency: string; method: string;
  company: { name: string; details: string[] };
  account: string; dueBy: string | null; note: string | null;
  /** The rate a released foreign-currency run was paid at. */
  rate: string | null;
  /** One group per supplier: one payment each when released. */
  suppliers: Array<{
    name: string; total: string; payment: string | null;
    lines: Array<{ invoice: string; invoiceDate: string; dueDate: string; amount: string }>;
  }>;
  /** Where each supplier is paid; empty when the API sends none. */
  payees: Array<{ name: string; holder: string; bank: string; account: string; amount: string; missing: boolean }>;
  total: string; inWords: string | null; invoices: number;
  /** Who did each step, by name, and when (YYYY-MM-DD). */
  steps: Array<{ label: MessageKey; name: string; on: string }>;
  /** Across the page when the run is not released: waiting or cancelled. */
  stamp: MessageKey | null;
};

const present = (value: string | null | undefined): value is string => !!value && value.trim() !== '';
const day = (value: string | null | undefined) => (value ? value.slice(0, 10) : '');

export function runDocument(run: PaymentRunDetail, company: PrintSeller, locale: Locale = 'en', /** Whether the reader may see bank details. */ seesBank = true): RunDocument {
  const T = (key: MessageKey, params?: Record<string, string>) => translate(locale, key, params);
  const currency = run.currency.trim();
  const steps: RunDocument['steps'] = [{ label: 'prun.preparedBy', name: run.preparedBy.name, on: day(run.createdAt) }];
  if (run.updatedBy) steps.push({ label: 'prun.changedBy', name: run.updatedBy.name, on: '' });
  if (run.releasedBy) steps.push({ label: 'prun.releasedBy', name: run.releasedBy.name, on: day(run.releasedAt) });
  if (run.cancelledBy) steps.push({ label: 'prun.cancelledBy', name: run.cancelledBy.name, on: day(run.cancelledAt) });
  return {
    number: run.runNumber, date: run.paymentDate, status: T(`prun.status.${run.status}`), currency,
    method: paymentMethodLabel(run.paymentMethod, locale),
    company: {
      name: company.legalName || company.name,
      details: [present(company.taxId) ? T('print.taxId', { value: company.taxId }) : null,
        present(company.registrationNumber) ? T('print.registration', { value: company.registrationNumber }) : null].filter(present),
    },
    account: `${run.cashAccount.code} ${run.cashAccount.name}`, dueBy: run.dueBy, note: present(run.note) ? run.note.trim() : null,
    rate: run.status === 'RELEASED' && present(run.exchangeRate) ? run.exchangeRate : null,
    suppliers: bySupplier(run.lines).map((g) => ({
      name: `${g.supplier.code} ${g.supplier.name}`, total: formatAmount(g.total), payment: g.payment?.number ?? null,
      lines: g.lines.map((l) => ({ invoice: l.invoiceNumber, invoiceDate: l.invoiceDate, dueDate: l.dueDate, amount: formatAmount(l.amount) })),
    })),
    payees: (run.payees ?? []).map((p) => {
      const account = [p.bank?.iban ? formatIban(p.bank.iban) : null, p.bank?.accountNumber ?? null].filter(present);
      return {
        name: `${p.supplier.code} ${p.supplier.name}`, holder: p.bank?.accountName?.trim() ?? '',
        bank: !seesBank ? T('fld.hidden') : [p.bank?.bankName, p.bank?.swiftBic].filter(present).join(' · '),
        account: seesBank ? account.join(' · ') : T('fld.hidden'), amount: formatAmount(p.amount), missing: seesBank && account.length === 0,
      };
    }),
    total: formatAmount(run.total), inWords: currency ? amountInWords(run.total, currency, locale) : null, invoices: run.lines.length,
    steps,
    stamp: run.status === 'DRAFT' ? 'runprint.stamp.waiting' : run.status === 'CANCELLED' ? 'runprint.stamp.cancelled' : null,
  };
}

export const runPrintHref = (id: string) => `/ap/payment-runs/print?id=${encodeURIComponent(id)}`;
