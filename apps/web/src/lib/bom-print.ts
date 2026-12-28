/**
 * The printable bill of materials: what it makes and how much, and the materials it takes, each
 * with its scrap allowance and what to issue for the quantity chosen on the page (the bill's own
 * output unless another is given). No costs: it is a recipe for the floor. Worked out from the bill
 * and the company; the page (app/manufacturing/bom) only lays it out.
 */
import { translate, type Locale, type MessageKey } from './i18n';
import type { PrintSeller } from './invoice-print';
import { quantityText } from './inventory';
import { plannedNeeds, trimQuantity, type BomDetail } from './manufacturing';

export type BomDocument = {
  code: string; name: string; inactive: boolean;
  makes: { quantity: string; item: string };
  /** The quantity the "to issue" column is worked out for, and whether it is other than the bill's own. */
  forQuantity: string; scaled: boolean;
  company: { name: string; details: string[] };
  lines: Array<{ number: number; code: string; name: string; unit: string; quantity: string; scrap: string; toIssue: string }>;
};

const present = (value: string | null | undefined): value is string => !!value && value.trim() !== '';

/** The quantity to work out for: a positive number given on the page, otherwise the bill's own output. */
export function bomQuantity(bom: Pick<BomDetail, 'output_quantity'>, given: string | null | undefined): string {
  const value = (given ?? '').trim();
  return /^\d+(\.\d{1,6})?$/.test(value) && Number(value) > 0 ? value : trimQuantity(bom.output_quantity);
}

export function bomDocument(bom: BomDetail, company: PrintSeller, forQuantity: string | null, locale: Locale = 'en'): BomDocument {
  const T = (key: MessageKey, params?: Record<string, string>) => translate(locale, key, params);
  const name = (row: { item_name: string; item_name_ar?: string | null | undefined }) => (locale === 'ar' && present(row.item_name_ar) ? row.item_name_ar : row.item_name).trim();
  const planned = bomQuantity(bom, forQuantity);
  const needs = plannedNeeds(bom, planned);
  return {
    code: bom.code, name: bom.name, inactive: !bom.is_active,
    makes: { quantity: quantityText(bom.output_quantity), item: `${bom.item_code} ${name(bom)}` },
    forQuantity: quantityText(planned), scaled: Number(planned) !== Number(bom.output_quantity),
    company: {
      name: company.legalName || company.name,
      details: [present(company.taxId) ? T('print.taxId', { value: company.taxId }) : null,
        present(company.registrationNumber) ? T('print.registration', { value: company.registrationNumber }) : null].filter(present),
    },
    lines: bom.lines.map((l, i) => ({
      number: l.line_number, code: l.item_code, name: name(l), unit: l.uom.trim(),
      quantity: quantityText(l.quantity), scrap: `${trimQuantity(l.scrap_percent)}%`, toIssue: needs[i] ? quantityText(needs[i].quantity) : '',
    })),
  };
}

export const bomPrintHref = (id: string, quantity?: string) =>
  `/manufacturing/bom?id=${encodeURIComponent(id)}${quantity ? `&quantity=${encodeURIComponent(quantity)}` : ''}`;
