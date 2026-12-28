-- Migration: Delivering sales orders from stock
-- Version: 20261219120000
-- Created: 2026-12-19
--
-- A purchase order line counts what is received against it; a sales order line
-- counted nothing delivered. An issue of stock may now name the sales order
-- line it delivers, and the line keeps the quantity delivered so far.

ALTER TABLE sales_order_line
  ADD COLUMN delivered_quantity NUMERIC(19,6) NOT NULL DEFAULT 0,
  ADD CONSTRAINT sales_order_line_delivered CHECK (delivered_quantity >= 0 AND delivered_quantity <= quantity);

-- DOWN migration
-- DOWN
ALTER TABLE sales_order_line DROP CONSTRAINT sales_order_line_delivered, DROP COLUMN delivered_quantity;
