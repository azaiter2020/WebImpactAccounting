-- Migration: Customer invoice lines that bill a sales order line
-- Version: 20261218110000
-- Created: 2026-12-18
--
-- A customer invoice line may name the sales order line it bills. How much of
-- an order line is invoiced is the sum of the invoice lines naming it (drafts
-- included, so two drafts cannot bill the same goods twice); it is never
-- stored apart, so it cannot drift. An order line that is billed cannot be
-- deleted (an order with invoiced lines is not changed or cancelled).

ALTER TABLE ar_invoice_line ADD COLUMN sales_order_line_id UUID REFERENCES sales_order_line(id);
CREATE INDEX idx_ar_invoice_line_sales_order_line ON ar_invoice_line (sales_order_line_id) WHERE sales_order_line_id IS NOT NULL;

-- A sales order partly or wholly invoiced that expects nothing more is CLOSED, as a purchase order is.
ALTER TABLE sales_order DROP CONSTRAINT sales_order_status_known;
ALTER TABLE sales_order ADD CONSTRAINT sales_order_status_known CHECK (status IN ('DRAFT', 'CANCELLED', 'CLOSED'));

-- DOWN migration
-- DOWN
UPDATE sales_order SET status = 'CANCELLED' WHERE status = 'CLOSED';
ALTER TABLE sales_order DROP CONSTRAINT IF EXISTS sales_order_status_known;
ALTER TABLE sales_order ADD CONSTRAINT sales_order_status_known CHECK (status IN ('DRAFT', 'CANCELLED'));
DROP INDEX IF EXISTS idx_ar_invoice_line_sales_order_line;
ALTER TABLE ar_invoice_line DROP COLUMN IF EXISTS sales_order_line_id;
