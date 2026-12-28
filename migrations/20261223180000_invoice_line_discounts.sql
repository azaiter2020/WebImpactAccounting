-- UP
-- A discount on a customer invoice line: an amount off quantity x unit price, before tax. The
-- line's total stays net of it (quantity x price - discount + tax), so postings, sales by customer
-- or item and margins, which read line_total - tax_amount, need no change. Supplier invoice lines
-- take net prices (goods receipt matching compares their unit price with the receipt's cost).
ALTER TABLE ar_invoice_line ADD COLUMN discount_amount NUMERIC(19,4) NOT NULL DEFAULT 0
  CONSTRAINT ar_invoice_line_discount_nonnegative CHECK (discount_amount >= 0);

-- DOWN
ALTER TABLE ar_invoice_line DROP COLUMN IF EXISTS discount_amount;
