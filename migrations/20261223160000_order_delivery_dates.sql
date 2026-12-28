-- UP
-- The day the goods are expected: promised to the customer on a sales order, expected from the
-- supplier on a purchase order. Optional; the order book counts an open line late after it.
ALTER TABLE sales_order ADD COLUMN delivery_date DATE,
  ADD CONSTRAINT sales_order_delivery_after_order CHECK (delivery_date IS NULL OR delivery_date >= order_date);
ALTER TABLE purchase_order ADD COLUMN delivery_date DATE,
  ADD CONSTRAINT purchase_order_delivery_after_order CHECK (delivery_date IS NULL OR delivery_date >= order_date);

-- DOWN
ALTER TABLE purchase_order DROP CONSTRAINT IF EXISTS purchase_order_delivery_after_order, DROP COLUMN IF EXISTS delivery_date;
ALTER TABLE sales_order DROP CONSTRAINT IF EXISTS sales_order_delivery_after_order, DROP COLUMN IF EXISTS delivery_date;
