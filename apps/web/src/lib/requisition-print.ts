/**
 * The printable purchase requisition: the request as it goes round for signature, worked out from the
 * requisition and the company. The page (app/ap/requisitions/print) only lays it out; the browser prints
 * it or saves it as a PDF. It names who asked and who decided, and leaves lines to sign.
 */
import { amountString, formatAmount } from './amounts';
import { translate, type Locale, type MessageKey } from './i18n';
import type { PrintSeller } from './invoice-print';
import { requisitionEditForm, requisitionEstimate, type RequisitionDetail } from './requisitions';

export type RequisitionPrintLine = { number: number; item: string; warehouse: string; quantity: string; price: string; total: string };

export type RequisitionDocument = {
  number: string; date: string; neededBy: string | null; currency: string; status: string;
  company: { name: string; details: string[] };
  purpose: string | null; supplier: string | null;
  requestedBy: string; submittedOn: string | null;
  /** Who approved or rejected it, when, and why (null while undecided). */
  decision: { label: string; name: string; on: string; note: string | null } | null;
  purchaseOrder: string | null;
  lines: RequisitionPrintLine[];
  /** The estimate over the lines that have a price; whether some line has none. */
  total: string; unpriced: boolean;
  /** Across the page when the requisition is not (or no longer) a request standing: draft, rejected, cancelled. */
  stamp: MessageKey | null;
};

const nonEmpty = (value: string | null | undefined): value is string => !!value && value.trim() !== '';
const day = (value: string | null) => (value ? value.slice(0, 10) : null);

export function requisitionDocument(r: RequisitionDetail, company: PrintSeller, locale: Locale = 'en'): RequisitionDocument {
  const T = (key: MessageKey, params?: Record<string, string>) => translate(locale, key, params);
  const form = requisitionEditForm(r);
  const decided = (r.status === 'APPROVED' || r.status === 'ORDERED' || r.status === 'REJECTED') && r.decided_by && r.decided_at;
  return {
    number: r.requisition_number, date: r.request_date, neededBy: r.needed_by, currency: r.currency.trim(),
    status: T(`preq.status.${r.status}` as MessageKey),
    company: {
      name: company.legalName || company.name,
      details: [nonEmpty(company.taxId) ? T('print.taxId', { value: company.taxId }) : null,
        nonEmpty(company.registrationNumber) ? T('print.registration', { value: company.registrationNumber }) : null].filter(nonEmpty),
    },
    purpose: nonEmpty(r.purpose) ? r.purpose.trim() : null,
    supplier: r.suggested_supplier_name,
    requestedBy: r.requested_by, submittedOn: day(r.submitted_at),
    decision: decided ? {
      label: T(r.status === 'REJECTED' ? 'preq.rejectedBy' : 'preq.approvedBy'), name: r.decided_by!, on: day(r.decided_at)!,
      note: nonEmpty(r.decision_note) ? r.decision_note.trim() : null,
    } : null,
    purchaseOrder: r.purchase_order_number,
    lines: r.lines.map((l, i) => {
      const f = form.lines[i]!;
      return {
        number: l.line_number, item: `${l.item_code} ${l.item_name}`, warehouse: l.warehouse_code ?? '',
        quantity: formatAmount(f.quantity, 4).replace(/\.?0+$/, ''),
        price: f.estimatedPrice ? formatAmount(f.estimatedPrice) : '',
        total: f.estimatedPrice ? formatAmount(amountString(requisitionEstimate([f]))) : '',
      };
    }),
    total: formatAmount(amountString(requisitionEstimate(form.lines))),
    unpriced: form.lines.some((l) => !l.estimatedPrice),
    stamp: r.status === 'DRAFT' ? 'rqprint.stamp.draft' : r.status === 'REJECTED' ? 'rqprint.stamp.rejected' : r.status === 'CANCELLED' ? 'rqprint.stamp.cancelled' : null,
  };
}

export const requisitionPrintHref = (id: string) => `/ap/requisitions/print?id=${encodeURIComponent(id)}`;
