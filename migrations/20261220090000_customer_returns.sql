-- UP migration
-- Goods a customer sends back (inventory movement type RETURN, inventory-routes.ts): recorded
-- against the sales order line they were delivered on, back into stock at what they cost
-- when they went out. The line keeps what was delivered and, beside it, what came back.
ALTER TABLE sales_order_line
  ADD COLUMN returned_quantity NUMERIC(19,6) NOT NULL DEFAULT 0,
  ADD CONSTRAINT sales_order_line_returned_check CHECK (returned_quantity >= 0 AND returned_quantity <= delivered_quantity);

-- DOWN migration
-- DOWN
DELETE FROM inventory_movement WHERE movement_type = 'RETURN';
ALTER TABLE sales_order_line
  DROP CONSTRAINT sales_order_line_returned_check,
  DROP COLUMN returned_quantity;
