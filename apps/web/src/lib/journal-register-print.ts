/**
 * The printable journal register (day book): the entity's journals in a window of accounting dates,
 * optionally of one status, oldest first, each with its number, source, description, status,
 * currency, total in the company's currency and who prepared it, the total of the totals, and lines for
 * who prepared and who reviewed it. The journals come a page at a time: `collectJournals` reads them
 * all up to a limit and says when there are more, so a cut-short register is never printed. Worked out
 * from GET journals; the page (app/journals/register) only lays it out.
 */
import { amountString, formatAmount, scaledAmount } from './amounts';
import { translate, type Locale, type MessageKey } from './i18n';
import type { PrintSeller } from './invoice-print';
import { describeSource, describeStatus, type JournalFilter, type JournalPage, type JournalSummary } from './journals';

/** The most journals one register prints. */
export const REGISTER_MAX = 2000;

/** Every journal matching the filter, a page at a time, up to `max`; `more` when there were others left. */
export async function collectJournals(
  load: (cursor: string | null) => Promise<JournalPage>, max = REGISTER_MAX,
): Promise<{ journals: JournalSummary[]; more: boolean }> {
  const journals: JournalSummary[] = [];
  const seen = new Set<string>();
  let cursor: string | null = null;
  do {
    const page: JournalPage = await load(cursor);
    for (const j of page.journals) if (!seen.has(j.id)) { seen.add(j.id); journals.push(j); }
    cursor = page.nextCursor;
    if (journals.length > max) return { journals: journals.slice(0, max), more: true };
  } while (cursor);
  return { journals, more: false };
}

export type RegisterRow = { key: string; date: string; number: string; source: string; description: string; status: string; currency: string; total: string; by: string };
export type JournalRegisterDocument = {
  from: string; to: string; status: string; currency: string;
  /** The files filter, in words ('' when none). */
  files: string;
  /** The source filter, in words ('' when none). */
  source: string;
  company: { name: string; details: string[] };
  rows: RegisterRow[]; count: number; total: string;
  signatures: [MessageKey, MessageKey];
};

const present = (value: string | null | undefined): value is string => !!value && value.trim() !== '';

export function journalRegisterDocument(
  journals: JournalSummary[], filter: JournalFilter, company: PrintSeller, currency: string, locale: Locale = 'en',
): JournalRegisterDocument {
  const T = (key: MessageKey, params?: Record<string, string>) => translate(locale, key, params);
  const sorted = [...journals].sort((a, b) => a.accountingDate.localeCompare(b.accountingDate) || a.journalNumber.localeCompare(b.journalNumber));
  const total = sorted.reduce((sum, j) => sum + scaledAmount(j.totalDebitFunc), BigInt(0));
  return {
    from: filter.from ?? '', to: filter.to ?? '', status: filter.status ? describeStatus(filter.status, locale) : '', currency: currency.trim(),
    files: filter.files ? T(filter.files === 'with' ? 'jr.filesWith' : 'jr.filesWithout') : '',
    source: filter.source ? describeSource(filter.source, locale) : '',
    company: {
      name: company.legalName || company.name,
      details: [present(company.taxId) ? T('print.taxId', { value: company.taxId }) : null,
        present(company.registrationNumber) ? T('print.registration', { value: company.registrationNumber }) : null].filter(present),
    },
    rows: sorted.map((j) => ({
      key: j.id, date: j.accountingDate, number: j.journalNumber, source: describeSource(j.source, locale), description: j.description,
      status: describeStatus(j.status, locale), currency: j.transactionCurrency, total: formatAmount(j.totalDebitFunc), by: j.createdByEmail ?? '',
    })),
    count: sorted.length, total: formatAmount(amountString(total)),
    signatures: ['valprint.sign.prepared', 'valprint.sign.reviewed'],
  };
}

export const journalRegisterHref = (filter: JournalFilter) => {
  const q = new globalThis.URLSearchParams();
  if (filter.from) q.set('from', filter.from);
  if (filter.to) q.set('to', filter.to);
  if (filter.status) q.set('status', filter.status);
  if (filter.files) q.set('files', filter.files);
  if (filter.source) q.set('source', filter.source);
  return `/journals/register${q.size ? `?${q.toString()}` : ''}`;
};
