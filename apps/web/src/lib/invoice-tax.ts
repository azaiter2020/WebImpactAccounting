/**
 * The tax code of an invoice line. Choosing one works out the line's tax from its rate; the amount can
 * still be typed over (a supplier's document may round differently) and stays until the line's own
 * amount or its code changes. A line without a code keeps whatever tax is typed, as before.
 */
import { amountString, parseAmount } from './amounts';
import { invoiceTotals, type InvoiceForm, type InvoiceLineForm } from './ar-ap';
import type { TaxCode } from './tax-codes';

export type LineTaxCode = Pick<TaxCode, 'id' | 'code' | 'nameEn' | 'nameAr' | 'rate' | 'type' | 'effectiveFrom' | 'effectiveTo' | 'isActive'>;

/** The codes a line dated `date` may take, and the one it has. Withholding and income tax are not added to an invoice. */
export function lineTaxCodes<T extends LineTaxCode>(codes: T[], date: string, current: string | undefined): T[] {
  return codes.filter((c) => c.id === current
    || (c.isActive && (c.type === 'VAT' || c.type === 'CUSTOM') && c.effectiveFrom <= date && (!c.effectiveTo || c.effectiveTo >= date)));
}

const SCALE = 4;

/** The line's tax at a rate in percent, rounded half-up to the currency's decimals; '' for none, null when the line has no amount yet. */
export function taxAtRate(form: InvoiceForm, line: InvoiceLineForm, rate: number, decimals: number): string | null {
  const net = invoiceTotals({ ...form, lines: [{ ...line, taxAmount: '' }] }).lines[0]?.net;
  if (net === undefined || net < BigInt(0)) return null;
  // Percent with up to four decimals, on ten-thousandths: 100 x 10,000 makes it whole again.
  const unit = BigInt(10) ** BigInt(SCALE - Math.min(Math.max(decimals, 0), SCALE));
  const divisor = BigInt(1000000) * unit;
  const tax = ((net * BigInt(Math.round(rate * 10000)) + divisor / BigInt(2)) / divisor) * unit;
  return tax === BigInt(0) ? '' : amountString(tax);
}

/**
 * A sales order holds each line's tax but not its code. A line that has tax and no code takes the one
 * code in effect whose rate gives that tax, to within the currency's rounding, and keeps the amount.
 * When no code fits, or several do, it is left for the user to choose.
 */
export function withOrderTaxCodes(form: InvoiceForm, codes: LineTaxCode[], decimals: number): InvoiceForm {
  const offered = lineTaxCodes(codes, form.invoiceDate, undefined);
  // Half the smallest unit of the currency, and one ten-thousandth for a share of a line that was rounded.
  const within = (BigInt(10) ** BigInt(SCALE - Math.min(Math.max(decimals, 0), SCALE))) / BigInt(2) + BigInt(1);
  let changed = false;
  const lines = form.lines.map((line) => {
    const tax = parseAmount(line.taxAmount);
    if (line.taxCodeId || !tax) return line;
    const fitting = offered.filter((c) => {
      const due = parseAmount(taxAtRate(form, line, c.rate, SCALE) ?? '');
      return c.rate > 0 && due !== null && (due > tax ? due - tax : tax - due) <= within;
    });
    if (fitting.length !== 1) return line;
    changed = true;
    return { ...line, taxCodeId: fitting[0]!.id };
  });
  return changed ? { ...form, lines } : form;
}

/** `after` with the tax of each line whose code or amount changed since `before` worked out again. */
export function withLineTax(before: InvoiceForm, after: InvoiceForm, codes: LineTaxCode[], decimals: number): InvoiceForm {
  const newCurrency = before.currency !== after.currency;
  let changed = false;
  const net = (form: InvoiceForm, line: InvoiceLineForm) => invoiceTotals({ ...form, lines: [{ ...line, taxAmount: '' }] }).lines[0]?.net;
  const lines = after.lines.map((line, index) => {
    if (!newCurrency && before.lines.includes(line)) return line;
    const old = before.lines[index];
    const newCode = (old?.taxCodeId ?? '') !== (line.taxCodeId ?? '');
    if (!line.taxCodeId) {
      if (!newCode) return line;
      changed = true;
      return { ...line, taxAmount: '' };
    }
    const code = codes.find((c) => c.id === line.taxCodeId);
    if (!code || (!newCode && !newCurrency && old && net(before, old) === net(after, line))) return line;
    const tax = taxAtRate(after, line, code.rate, decimals);
    if (tax === null || tax === line.taxAmount) return line;
    changed = true;
    return { ...line, taxAmount: tax };
  });
  return changed ? { ...after, lines } : after;
}
