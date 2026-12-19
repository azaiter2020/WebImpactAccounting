-- UP migration
-- Goods sent back to a supplier (inventory movement type SUPPLIER_RETURN, inventory-routes.ts),
-- against the goods receipt they came in on and at that receipt's cost (decided 2026-12-20).
-- receipt_value: what the return takes off the receipt, and so off GRNI; the stock may leave at
-- a different value (an emptied warehouse gives up all it holds), the difference going to price
-- variance. returned_after_invoice_id: the posted supplier invoice that had already matched the
-- receipt; such a return waits on GRNI for the supplier's credit note. A return before invoicing
-- has none: the invoice then matches only what was kept.
ALTER TABLE inventory_movement
  ADD COLUMN receipt_value NUMERIC(19,4),
  ADD COLUMN returned_after_invoice_id UUID REFERENCES ap_invoice(id),
  ADD CONSTRAINT inventory_movement_supplier_return CHECK (
    movement_type <> 'SUPPLIER_RETURN'
    OR (reference_type = 'goods_receipt' AND reference_id IS NOT NULL AND receipt_value IS NOT NULL)
  );
CREATE INDEX idx_inventory_movement_reference ON inventory_movement (reference_type, reference_id) WHERE reference_id IS NOT NULL;

-- DOWN migration
-- DOWN
DELETE FROM inventory_movement WHERE movement_type = 'SUPPLIER_RETURN';
DROP INDEX IF EXISTS idx_inventory_movement_reference;
ALTER TABLE inventory_movement
  DROP CONSTRAINT inventory_movement_supplier_return,
  DROP COLUMN returned_after_invoice_id,
  DROP COLUMN receipt_value;
