/**
 * The printable production order (work order): what to make, from which bill, where the materials come
 * from and where the finished goods go, and the materials to pick with what is still to issue, plus a
 * space for the storekeeper to write what was handed over. Once completed it shows what was produced.
 * No costs: it travels with the job on the floor. Worked out from the order and the company; the page
 * (app/manufacturing/order) only lays it out.
 */
import { translate, type Locale, type MessageKey } from './i18n';
import type { PrintSeller } from './invoice-print';
import { quantityText } from './inventory';
import { stillToIssue, type OrderDetail } from './manufacturing';

export type ProductionOrderDocument = {
  number: string; status: string; plannedDate: string; bom: string;
  makes: { quantity: string; item: string };
  materialsFrom: string; outputTo: string; notes: string | null; cancelReason: string | null;
  produced: { quantity: string; date: string } | null;
  company: { name: string; details: string[] };
  /** Materials can still be handed over: the "handed over" column is for writing in. */
  picking: boolean;
  lines: Array<{ number: number; code: string; name: string; unit: string; required: string; issued: string; toIssue: string }>;
  /** Who did each step, by name, and when (YYYY-MM-DD). */
  steps: Array<{ label: MessageKey; name: string; on: string }>;
  stamp: MessageKey | null;
};

const present = (value: string | null | undefined): value is string => !!value && value.trim() !== '';
const day = (value: string | null | undefined) => (value ? value.slice(0, 10) : '');
const qty = (value: string | null | undefined) => (present(value) ? quantityText(value) : '');

export function productionOrderDocument(order: OrderDetail, company: PrintSeller, locale: Locale = 'en'): ProductionOrderDocument {
  const T = (key: MessageKey, params?: Record<string, string>) => translate(locale, key, params);
  const name = (row: { item_name: string; item_name_ar?: string | null | undefined }) => (locale === 'ar' && present(row.item_name_ar) ? row.item_name_ar : row.item_name).trim();
  const steps: ProductionOrderDocument['steps'] = [];
  if (present(order.created_by_name)) steps.push({ label: 'poprint.plannedBy', name: order.created_by_name, on: day(order.created_at) });
  if (present(order.released_by_name)) steps.push({ label: 'poprint.releasedBy', name: order.released_by_name, on: day(order.released_at) });
  if (present(order.completed_by_name)) steps.push({ label: 'poprint.completedBy', name: order.completed_by_name, on: order.completed_date ?? '' });
  return {
    number: order.order_number, status: T(`mf.order.status.${order.status}`), plannedDate: order.planned_date, bom: order.bom_code,
    makes: { quantity: qty(order.planned_quantity), item: `${order.item_code} ${name(order)}` },
    materialsFrom: order.materials_warehouse_code, outputTo: order.output_warehouse_code,
    notes: present(order.notes) ? order.notes.trim() : null,
    cancelReason: order.status === 'CANCELLED' && present(order.cancelled_reason) ? order.cancelled_reason.trim() : null,
    produced: order.status === 'COMPLETED' ? { quantity: qty(order.produced_quantity), date: order.completed_date ?? '' } : null,
    company: {
      name: company.legalName || company.name,
      details: [present(company.taxId) ? T('print.taxId', { value: company.taxId }) : null,
        present(company.registrationNumber) ? T('print.registration', { value: company.registrationNumber }) : null].filter(present),
    },
    picking: order.status === 'DRAFT' || order.status === 'RELEASED',
    lines: order.lines.map((l) => ({
      number: l.line_number, code: l.item_code, name: name(l), unit: l.uom.trim(),
      required: qty(l.required_quantity), issued: qty(l.issued_quantity), toIssue: qty(stillToIssue(l)) || '0',
    })),
    steps,
    stamp: order.status === 'DRAFT' ? 'poprint.stamp.draft' : order.status === 'CANCELLED' ? 'poprint.stamp.cancelled' : null,
  };
}

export const productionOrderPrintHref = (id: string) => `/manufacturing/order?id=${encodeURIComponent(id)}`;
