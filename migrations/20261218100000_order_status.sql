-- Migration: Order status
-- Version: 20261218100000
-- Created: 2026-12-18
--
-- An order is DRAFT while it stands. One no longer wanted is CANCELLED (a
-- purchase order only while nothing has been received against it); a purchase
-- order partly received and expecting nothing more is CLOSED. Receipts are
-- recorded only against a DRAFT order's lines. Who changed it and when are in
-- the audit trail.

ALTER TABLE sales_order ADD CONSTRAINT sales_order_status_known CHECK (status IN ('DRAFT', 'CANCELLED'));
ALTER TABLE purchase_order ADD CONSTRAINT purchase_order_status_known CHECK (status IN ('DRAFT', 'CANCELLED', 'CLOSED'));

-- DOWN migration
-- DOWN
ALTER TABLE purchase_order DROP CONSTRAINT IF EXISTS purchase_order_status_known;
ALTER TABLE sales_order DROP CONSTRAINT IF EXISTS sales_order_status_known;
