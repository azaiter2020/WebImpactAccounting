-- UP
-- The item an invoice or credit note line is for, when it is for one: what sales and purchases by
-- item add up. Optional (a line may be a service or a charge with no item). A customer invoice line
-- billing a sales order line, or a supplier invoice line for a goods receipt, is for that line's item.
ALTER TABLE ar_invoice_line ADD COLUMN item_id UUID REFERENCES item(id);
ALTER TABLE ap_invoice_line ADD COLUMN item_id UUID REFERENCES item(id);
ALTER TABLE ar_credit_note_line ADD COLUMN item_id UUID REFERENCES item(id);
ALTER TABLE ap_credit_note_line ADD COLUMN item_id UUID REFERENCES item(id);
CREATE INDEX idx_ar_invoice_line_item ON ar_invoice_line (item_id) WHERE item_id IS NOT NULL;
CREATE INDEX idx_ap_invoice_line_item ON ap_invoice_line (item_id) WHERE item_id IS NOT NULL;
CREATE INDEX idx_ar_credit_note_line_item ON ar_credit_note_line (item_id) WHERE item_id IS NOT NULL;
CREATE INDEX idx_ap_credit_note_line_item ON ap_credit_note_line (item_id) WHERE item_id IS NOT NULL;

UPDATE ar_invoice_line l SET item_id = s.item_id FROM sales_order_line s WHERE s.id = l.sales_order_line_id AND l.item_id IS NULL;
UPDATE ap_invoice_line l SET item_id = m.item_id FROM inventory_movement m WHERE m.id = l.goods_receipt_id AND l.item_id IS NULL;

-- DOWN
DROP INDEX IF EXISTS idx_ap_credit_note_line_item;
DROP INDEX IF EXISTS idx_ar_credit_note_line_item;
DROP INDEX IF EXISTS idx_ap_invoice_line_item;
DROP INDEX IF EXISTS idx_ar_invoice_line_item;
ALTER TABLE ap_credit_note_line DROP COLUMN IF EXISTS item_id;
ALTER TABLE ar_credit_note_line DROP COLUMN IF EXISTS item_id;
ALTER TABLE ap_invoice_line DROP COLUMN IF EXISTS item_id;
ALTER TABLE ar_invoice_line DROP COLUMN IF EXISTS item_id;
