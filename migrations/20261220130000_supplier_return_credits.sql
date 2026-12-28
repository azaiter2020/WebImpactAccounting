-- UP migration
-- A supplier credit note line can name the goods sent back after the invoice (a SUPPLIER_RETURN):
-- posting credits GRNI at the return's receipt value. Each return is credited once.
ALTER TABLE ap_credit_note_line ADD COLUMN goods_return_id UUID REFERENCES inventory_movement(id);
CREATE UNIQUE INDEX ap_credit_note_line_goods_return_key ON ap_credit_note_line (goods_return_id) WHERE goods_return_id IS NOT NULL;

-- DOWN migration
-- DOWN
DROP INDEX IF EXISTS ap_credit_note_line_goods_return_key;
ALTER TABLE ap_credit_note_line DROP COLUMN IF EXISTS goods_return_id;
