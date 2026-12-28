/**
 * The printable asset count: the sheet the counter takes round a branch (or the whole company),
 * one row per asset with where it should be and who holds it, and boxes to tick found, missing or
 * damaged. A sheet already filled in or completed prints its results instead. Worked out from the
 * count and the company; the page (app/phase4/asset-count) only lays it out.
 */
import type { Verification } from './asset-verification';
import { translate, type Locale, type MessageKey } from './i18n';
import type { PrintSeller } from './invoice-print';

export type AssetCountDocument = {
  number: string; date: string; status: string; branch: string; note: string | null;
  company: { name: string; details: string[] };
  lines: Array<{ number: number; asset: string; name: string; expectedAt: string; custodian: string;
    /** The result as marked; null leaves boxes to tick. */
    result: string | null; note: string }>;
  tally: string;
  /** Who did each step, by name, and when (YYYY-MM-DD). */
  steps: Array<{ label: MessageKey; name: string; on: string }>;
  /** Across the page when the count was cancelled. */
  stamp: MessageKey | null;
};

const present = (value: string | null | undefined): value is string => !!value && value.trim() !== '';
const day = (value: string | null | undefined) => (value ? value.slice(0, 10) : '');

export function assetCountDocument(count: Verification, company: PrintSeller, locale: Locale = 'en'): AssetCountDocument {
  const T = (key: MessageKey, params?: Record<string, string>) => translate(locale, key, params);
  const place = (b: { name: string; nameAr: string | null } | null, none: string) => (b ? (locale === 'ar' && present(b.nameAr) ? b.nameAr : b.name) : none);
  const steps: AssetCountDocument['steps'] = [{ label: 'acprint.madeBy', name: count.createdBy, on: day(count.createdAt) }];
  if (count.countedBy) steps.push({ label: 'acprint.countedBy', name: count.countedBy, on: day(count.countedAt) });
  if (count.completedBy) steps.push({ label: 'acprint.completedBy', name: count.completedBy, on: day(count.completedAt) });
  const { found, missing, damaged, open } = count.totals;
  return {
    number: count.number, date: count.date, status: T(`acount.status.${count.status}`),
    branch: place(count.branch, T('acount.allBranches')), note: present(count.note) ? count.note.trim() : null,
    company: {
      name: company.legalName || company.name,
      details: [present(company.taxId) ? T('print.taxId', { value: company.taxId }) : null,
        present(company.registrationNumber) ? T('print.registration', { value: company.registrationNumber }) : null].filter(present),
    },
    lines: count.lines.map((l) => ({
      number: l.lineNumber, asset: l.assetNumber, name: l.name, expectedAt: place(l.branch, '—'),
      custodian: l.custodian ? `${l.custodian.number} ${l.custodian.name}` : '—',
      result: l.result ? T(`acount.result.${l.result}`) : null, note: l.note?.trim() ?? '',
    })),
    tally: T('acount.tally', { found: String(found), missing: String(missing), damaged: String(damaged), open: String(open) }),
    steps,
    stamp: count.status === 'CANCELLED' ? 'acprint.stamp.cancelled' : null,
  };
}

export const assetCountPrintHref = (id: string) => `/phase4/asset-count?id=${encodeURIComponent(id)}`;
