/**
 * The printable fixed asset card: the asset's register entry on one page. What it is and its category
 * and depreciation method, where it is and who holds it, its cost, residual value, depreciation and
 * impairment to date and book value, every month's depreciation charged, any impairments and reversals,
 * and its disposal. Worked out from the asset, its impairments and placements and the company; the page
 * (app/phase4/asset-card) only lays it out.
 */
import { amountString, formatAmount, parseAmount } from './amounts';
import { placementParts, type AssetDetail, type AssetPlacement, type Impairment } from './assets';
import { translate, type Locale, type MessageKey } from './i18n';
import type { PrintSeller } from './invoice-print';

const STATUSES = ['ACTIVE', 'DRAFT', 'FULLY_DEPRECIATED', 'DISPOSED', 'IMPAIRED'];
const METHODS = ['STRAIGHT_LINE', 'DECLINING_BALANCE', 'UNITS_OF_PRODUCTION'];

export type AssetCardDocument = {
  number: string; name: string; description: string | null; status: string; currency: string;
  category: string; method: string;
  acquisitionDate: string; inServiceDate: string | null; acquisitionJournal: string | null;
  where: string | null; custodian: string | null;
  /** Said of an asset loaded as an opening balance. */
  opening: string | null;
  figures: Array<{ label: MessageKey; value: string; strong?: boolean }>;
  depreciation: Array<{ period: string; periodEnd: string; amount: string; closing: string; journal: string }>;
  depreciationTotal: string;
  impairments: Array<{ date: string; kind: MessageKey; amount: string; after: string; reason: string; journal: string }>;
  disposal: { date: string; proceeds: string; result: string; journal: string } | null;
  company: { name: string; details: string[] };
  recordedBy: string; recordedOn: string;
};

const present = (value: string | null | undefined): value is string => !!value && value.trim() !== '';
const isZero = (value: string) => (parseAmount(value) ?? BigInt(0)) === BigInt(0);

export function assetCardDocument(
  asset: AssetDetail, impairments: Impairment[], placements: AssetPlacement[], company: PrintSeller, currency: string | null, today: string, locale: Locale = 'en',
): AssetCardDocument {
  const T = (key: MessageKey, params?: Record<string, string>) => translate(locale, key, params);
  const c = asset.category;
  const method = METHODS.includes(c.method) ? T(`p4.cat.method.${c.method}` as MessageKey) : c.method;
  const methodParts = [method, c.usefulLifeMonths ? T('acard.life', { months: String(c.usefulLifeMonths) }) : null,
    c.method === 'DECLINING_BALANCE' && present(c.decliningFactor) ? T('acard.factor', { factor: c.decliningFactor }) : null].filter(present);
  // Where it is today: the latest move not in the future.
  const current = [...placements].filter((p) => p.effectiveDate <= today).sort((a, b) => a.effectiveDate.localeCompare(b.effectiveDate)).at(-1) ?? null;
  const { where, custodian } = placementParts(current, locale);
  const figures: AssetCardDocument['figures'] = [
    { label: 'p4.cost', value: formatAmount(asset.cost) },
    { label: 'p4.view.residual', value: formatAmount(asset.residualValue) },
    { label: 'acard.accumulated', value: formatAmount(asset.accumulatedDepreciation) },
  ];
  if (!isZero(asset.accumulatedImpairment)) figures.push({ label: 'p4.imp.accumulated', value: formatAmount(asset.accumulatedImpairment) });
  figures.push({ label: 'p4.bookValue', value: formatAmount(asset.bookValue), strong: true });
  const total = asset.depreciation.reduce((sum, d) => sum + (parseAmount(d.amount) ?? BigInt(0)), BigInt(0));
  const gainLoss = asset.disposal ? asset.disposal.gainLoss : '0';
  return {
    number: asset.number, name: asset.name, description: present(asset.description) ? asset.description.trim() : null,
    status: STATUSES.includes(asset.status) ? T(`p4.status.${asset.status}` as MessageKey) : asset.status, currency: (currency ?? '').trim(),
    category: `${c.code} ${c.name}`, method: methodParts.join(' · '),
    acquisitionDate: asset.acquisitionDate.slice(0, 10), inServiceDate: asset.inServiceDate, acquisitionJournal: asset.journalNumber,
    where: where.length ? where.join(' · ') : null, custodian,
    opening: asset.opening ? T('acard.opening', { amount: formatAmount(asset.opening.accumulatedDepreciation), date: asset.opening.date }) : null,
    figures,
    depreciation: asset.depreciation.map((d) => ({ period: d.period, periodEnd: d.periodEnd, amount: formatAmount(d.amount), closing: formatAmount(d.closing), journal: d.journalNumber ?? '' })),
    depreciationTotal: formatAmount(amountString(total)),
    impairments: impairments.map((i) => ({
      date: i.impairment_date, kind: i.kind === 'REVERSAL' ? 'acard.reversal' : 'acard.impairment', amount: formatAmount(i.amount),
      after: formatAmount(i.book_value_after), reason: i.reason, journal: i.journal_number ?? '',
    })),
    disposal: asset.disposal ? {
      date: asset.disposal.date, proceeds: formatAmount(asset.disposal.proceeds), journal: asset.disposal.journalNumber ?? '',
      result: gainLoss.startsWith('-') ? T('p4.disp.loss', { amount: formatAmount(gainLoss.slice(1)) }) : T('p4.disp.gain', { amount: formatAmount(gainLoss) }),
    } : null,
    company: {
      name: company.legalName || company.name,
      details: [present(company.taxId) ? T('print.taxId', { value: company.taxId }) : null,
        present(company.registrationNumber) ? T('print.registration', { value: company.registrationNumber }) : null].filter(present),
    },
    recordedBy: asset.createdByName ?? '', recordedOn: asset.createdAt.slice(0, 10),
  };
}

export const assetCardPrintHref = (id: string) => `/phase4/asset-card?id=${encodeURIComponent(id)}`;
