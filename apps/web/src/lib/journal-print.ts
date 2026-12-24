/**
 * The printable journal voucher: the entry as it goes into the file, signed, worked out from the
 * journal and the company. The page (app/journals/print) only lays it out; the browser prints it or
 * saves it as a PDF. It names who prepared, approved and posted it, and leaves lines to sign.
 */
import { amountString, formatAmount, parseAmount } from './amounts';
import type { Account } from './fx-revaluation';
import { translate, type Locale, type MessageKey } from './i18n';
import type { PrintSeller } from './invoice-print';
import { describeSource, describeStatus, type Journal } from './journals';

export type VoucherLine = {
  number: number; account: string; description: string; debit: string; credit: string;
  /** A line in another currency: its own amount, e.g. "100.00 EUR" ('' when in the company's currency). */
  original: string;
};

export type JournalVoucher = {
  number: string; accountingDate: string; documentDate: string; status: string; source: string;
  company: { name: string; details: string[] };
  description: string | null;
  /** The company's currency (the amounts), and the journal's own when another, with its rate. */
  currency: string; foreign: { currency: string; rate: string } | null;
  lines: VoucherLine[];
  /** Whether some line is in another currency (then the voucher shows the original amounts too). */
  originals: boolean;
  totalDebit: string; totalCredit: string;
  /** Who did each step, by name, and when (YYYY-MM-DD). */
  steps: Array<{ label: MessageKey; name: string; on: string }>;
  /** Across the page when the voucher is not (or no longer) a standing entry: draft, rejected, cancelled, reversed. */
  stamp: MessageKey | null;
};

const nonEmpty = (value: string | null | undefined): value is string => !!value && value.trim() !== '';
const day = (value: string | null | undefined) => (value ? value.slice(0, 10) : '');
const ZERO = BigInt(0);
const amount = (value: string | null | undefined) => (value && (parseAmount(value) ?? ZERO) !== ZERO ? formatAmount(value) : '');

const STAMPS: Partial<Record<string, MessageKey>> = {
  DRAFT: 'jvprint.stamp.draft', SUBMITTED: 'jvprint.stamp.unposted', APPROVED: 'jvprint.stamp.unposted',
  REJECTED: 'jvprint.stamp.rejected', CANCELLED: 'jvprint.stamp.cancelled', REVERSED: 'jvprint.stamp.reversed',
};

/** Lays out the journal; `accounts` (the chart) gives the accounts' Arabic names, else the English names stay. */
export function journalVoucher(journal: Journal, company: PrintSeller, locale: Locale = 'en', accounts: Account[] = []): JournalVoucher {
  const T = (key: MessageKey, params?: Record<string, string>) => translate(locale, key, params);
  const byId = new Map(accounts.map((a) => [a.id, a]));
  const people = journal.people ?? {};
  const named = (id: string | null) => (id ? people[id] ?? '' : '');
  const steps: JournalVoucher['steps'] = [];
  const step = (label: MessageKey, id: string | null, at: string | null) => { if (id && at) steps.push({ label, name: named(id), on: day(at) }); };
  step('jvprint.preparedBy', journal.createdBy, journal.createdAt);
  step('jvprint.approvedBy', journal.approvedBy, journal.approvedAt);
  step('jvprint.postedBy', journal.postedBy, journal.postedAt);
  const sum = (pick: (l: Journal['lines'][number]) => string) => formatAmount(amountString(journal.lines.reduce((total, l) => total + (parseAmount(pick(l)) ?? ZERO), ZERO)));
  const lines = journal.lines.map((l): VoucherLine => {
    const account = byId.get(l.accountId);
    const name = locale === 'ar' && account?.nameAr ? account.nameAr : l.accountNameEn;
    const own = l.currency.trim() !== journal.functionalCurrency.trim() ? amount(l.debitTxn) || amount(l.creditTxn) : '';
    return {
      number: l.lineNumber, account: `${l.accountCode} ${name}`, description: l.description?.trim() ?? '',
      debit: amount(l.debitFunc), credit: amount(l.creditFunc), original: own ? `${own} ${l.currency.trim()}` : '',
    };
  });
  const foreign = journal.transactionCurrency.trim() !== journal.functionalCurrency.trim();
  return {
    number: journal.journalNumber, accountingDate: day(journal.accountingDate), documentDate: day(journal.documentDate),
    status: describeStatus(journal.status, locale), source: describeSource(journal.source, locale),
    company: {
      name: company.legalName || company.name,
      details: [nonEmpty(company.taxId) ? T('print.taxId', { value: company.taxId }) : null,
        nonEmpty(company.registrationNumber) ? T('print.registration', { value: company.registrationNumber }) : null].filter(nonEmpty),
    },
    description: nonEmpty(journal.description) ? journal.description.trim() : null,
    currency: journal.functionalCurrency.trim(),
    foreign: foreign ? { currency: journal.transactionCurrency.trim(), rate: journal.exchangeRate } : null,
    lines, originals: lines.some((l) => l.original !== ''),
    totalDebit: sum((l) => l.debitFunc), totalCredit: sum((l) => l.creditFunc),
    steps, stamp: STAMPS[journal.status] ?? null,
  };
}

export const journalPrintHref = (id: string) => `/journals/print?id=${encodeURIComponent(id)}`;
