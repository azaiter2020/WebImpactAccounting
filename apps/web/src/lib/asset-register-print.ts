/**
 * The printable fixed asset register for a window of dates: first the movement schedule as the notes
 * to the accounts show it (cost and accumulated depreciation from the start to the end, a column per
 * category and the total), then each asset by category with its carrying amount at the start, the
 * additions, the depreciation charge, the carrying amount disposed of and the carrying amount at the
 * end, with category subtotals and the total, and lines for who prepared and who reviewed it. Worked
 * out from GET asset-schedule; the page (app/phase4/asset-register) only lays it out.
 */
import { formatAmount, subtractAmounts } from './amounts';
import { SCHEDULE_ROWS, type AssetSchedule, type ScheduleFigures } from './assets';
import { translate, type Locale, type MessageKey } from './i18n';
import type { PrintSeller } from './invoice-print';

type ScheduleLabel = (typeof SCHEDULE_ROWS)[number][0];
export type RegisterFigures = { opening: string; additions: string; charge: string; disposed: string; closing: string };
export type RegisterAsset = RegisterFigures & { key: string; number: string; name: string; acquired: string; disposedOn: string | null };
export type AssetRegisterDocument = {
  fromDate: string; toDate: string; currency: string;
  company: { name: string; details: string[] };
  heads: string[];
  schedule: Array<{ key: number; label: ScheduleLabel; kind: 'heading' | 'row' | 'total'; values: string[] }>;
  groups: Array<{ key: string; title: string; assets: RegisterAsset[]; subtotal: RegisterFigures }>;
  total: RegisterFigures;
  signatures: [MessageKey, MessageKey];
};

const present = (value: string | null | undefined): value is string => !!value && value.trim() !== '';
const register = (f: ScheduleFigures): RegisterFigures => ({
  opening: formatAmount(f.netBookValueOpening), additions: formatAmount(f.additions), charge: formatAmount(f.charge),
  disposed: formatAmount(subtractAmounts(f.costDisposals, f.depreciationDisposals)), closing: formatAmount(f.netBookValueClosing),
});

export function assetRegisterDocument(s: AssetSchedule, company: PrintSeller, locale: Locale = 'en'): AssetRegisterDocument {
  const T = (key: MessageKey, params?: Record<string, string>) => translate(locale, key, params);
  const columns = [...s.categories.map((c) => c as ScheduleFigures), s.totals];
  return {
    fromDate: s.fromDate, toDate: s.toDate, currency: s.currency.trim(),
    company: {
      name: company.legalName || company.name,
      details: [present(company.taxId) ? T('print.taxId', { value: company.taxId }) : null,
        present(company.registrationNumber) ? T('print.registration', { value: company.registrationNumber }) : null].filter(present),
    },
    heads: [...s.categories.map((c) => c.name || c.code), T('p4.sch.total')],
    schedule: SCHEDULE_ROWS.map(([label, figure], key) => ({
      key, label, kind: figure === null ? 'heading' as const : label === 'p4.sch.atEnd' ? 'total' as const : 'row' as const,
      values: figure === null ? [] : columns.map((c) => formatAmount(c[figure])),
    })),
    groups: s.categories.map((c) => ({
      key: c.categoryId, title: [c.code, c.name].filter(present).join(' '),
      assets: c.assets.map((a) => ({ key: a.assetId, number: a.assetNumber, name: a.name, acquired: a.acquisitionDate, disposedOn: a.disposalDate, ...register(a) })),
      subtotal: register(c),
    })),
    total: register(s.totals),
    signatures: ['valprint.sign.prepared', 'valprint.sign.reviewed'],
  };
}

export const assetRegisterHref = (fromDate: string, toDate: string) =>
  `/phase4/asset-register?from=${encodeURIComponent(fromDate)}&to=${encodeURIComponent(toDate)}`;
