-- UP
-- An invoice line that names a stock item can also name a warehouse. Posting a customer invoice then takes the goods out of
-- it, and posting a supplier invoice brings them into it (apps/api/src/modules/ar-ap-cash/invoice-stock.ts).
-- Empty, as on every line already stored: the invoice moves no stock.
ALTER TABLE ar_invoice_line ADD COLUMN warehouse_id UUID REFERENCES warehouse(id);
ALTER TABLE ap_invoice_line ADD COLUMN warehouse_id UUID REFERENCES warehouse(id);
CREATE INDEX idx_ar_invoice_line_warehouse ON ar_invoice_line (warehouse_id) WHERE warehouse_id IS NOT NULL;
CREATE INDEX idx_ap_invoice_line_warehouse ON ap_invoice_line (warehouse_id) WHERE warehouse_id IS NOT NULL;

-- DOWN
-- The stock movements made by posted invoices stay, as do their journals.
DROP INDEX IF EXISTS idx_ap_invoice_line_warehouse;
DROP INDEX IF EXISTS idx_ar_invoice_line_warehouse;
ALTER TABLE ap_invoice_line DROP COLUMN IF EXISTS warehouse_id;
ALTER TABLE ar_invoice_line DROP COLUMN IF EXISTS warehouse_id;
