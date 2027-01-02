/**
 * The printable stock movement voucher: a goods received voucher for stock coming in, a goods issue
 * voucher for stock going out, a transfer note for stock moving between warehouses, and a plain stock
 * movement voucher for the rest (adjustments, counts, write-downs, landed costs). One item per movement,
 * with its quantity, cost and value, signed by whoever handed the goods over and whoever took them.
 * Worked out from the movement and the company; the page (app/inventory/movement) only lays it out.
 */
import { formatAmount } from './amounts';
import { translate, type Locale, type MessageKey } from './i18n';
import { MOVEMENT_TYPES, OTHER_MOVEMENTS, PRODUCTION_MOVEMENTS, quantityText, type MovementDetail } from './inventory';
import type { PrintSeller } from './invoice-print';

export type MovementKind = 'in' | 'out' | 'transfer' | 'other';

const KIND: Record<string, MovementKind> = {
  RECEIPT: 'in', RETURN: 'in', PRODUCTION_RECEIPT: 'in', PRODUCTION_RETURN: 'in',
  ISSUE: 'out', SUPPLIER_RETURN: 'out', PRODUCTION_ISSUE: 'out',
  TRANSFER: 'transfer',
};
export const movementKind = (type: string): MovementKind => KIND[type] ?? 'other';

const SIGNATURES: Record<MovementKind, [MessageKey, MessageKey]> = {
  in: ['mvprint.sign.deliveredBy', 'mvprint.sign.storekeeperIn'],
  out: ['mvprint.sign.storekeeperOut', 'mvprint.sign.receivedBy'],
  transfer: ['mvprint.sign.sentBy', 'mvprint.sign.receivedBy'],
  other: ['mvprint.sign.preparedBy', 'mvprint.sign.checkedBy'],
};

export type MovementDocument = {
  number: string; date: string; kind: MovementKind; title: MessageKey; type: string;
  item: string; unit: string; from: string | null; to: string | null;
  quantity: string;
  /** For a count: how much the stock changed by (the quantity is what was counted). */
  change: string | null;
  unitCost: string;
  /** The value moved: signed only for adjustments and the like. */
  value: string; currency: string;
  journal: string | null; order: string | null; invoice: string | null;
  /** Who the goods went to, when there was no order. */
  customer: string | null;
  company: { name: string; details: string[] };
  recordedBy: string; recordedOn: string;
  signatures: [MessageKey, MessageKey];
};

const present = (value: string | null | undefined): value is string => !!value && value.trim() !== '';

export function movementDocument(movement: MovementDetail, company: PrintSeller, currency: string | null, locale: Locale = 'en'): MovementDocument {
  const T = (key: MessageKey, params?: Record<string, string>) => translate(locale, key, params);
  const named = (x: { name: string; nameAr: string | null }) => (locale === 'ar' && present(x.nameAr) ? x.nameAr : x.name).trim();
  const place = (w: MovementDetail['from']) => (w ? `${w.code} ${named(w)}`.trim() : null);
  const kind = movementKind(movement.type);
  const known = ([...MOVEMENT_TYPES, ...PRODUCTION_MOVEMENTS, ...OTHER_MOVEMENTS] as readonly string[]).includes(movement.type);
  return {
    number: movement.number, date: movement.date, kind, title: `mvprint.title.${kind}` as MessageKey,
    type: known ? T(`stk.mv.type.${movement.type}` as MessageKey) : movement.type,
    item: `${movement.item.code} ${named(movement.item)}`, unit: present(movement.item.uom) ? movement.item.uom.trim() : '',
    from: place(movement.from), to: place(movement.to),
    quantity: quantityText(movement.quantity),
    change: movement.type === 'COUNT' ? quantityText(movement.quantityChange) : null,
    // Goods in or out are valued as handed over; an adjustment keeps its sign (up or down).
    unitCost: formatAmount(movement.unitCost), value: formatAmount(kind === 'other' ? movement.valueChange : movement.valueChange?.replace(/^-/, '')), currency: (currency ?? '').trim(),
    journal: movement.journalNumber, order: movement.orderNumber, invoice: movement.invoiceNumber ?? null, customer: movement.customerName,
    company: {
      name: company.legalName || company.name,
      details: [present(company.taxId) ? T('print.taxId', { value: company.taxId }) : null,
        present(company.registrationNumber) ? T('print.registration', { value: company.registrationNumber }) : null].filter(present),
    },
    recordedBy: movement.createdByName ?? '', recordedOn: movement.createdAt.slice(0, 10),
    signatures: SIGNATURES[kind],
  };
}

export const movementPrintHref = (id: string) => `/inventory/movement?id=${encodeURIComponent(id)}`;
