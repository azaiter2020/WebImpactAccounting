-- Migration: Matching supplier invoices to goods receipts (GRNI)
-- Version: 20261214180000
-- Created: 2026-12-14
--
-- A goods receipt credits the company's goods received not invoiced (GRNI)
-- account with the value received. Its supplier invoice now clears it by
-- naming the receipt on a line: that line debits GRNI with exactly the value
-- the receipt credited, and the difference between the invoiced price and
-- the received value goes to the purchase price variance account.
--
-- * ap_invoice_line.goods_receipt_id: the receipt (a RECEIPT stock movement)
--   the line invoices, in full. A receipt is matched by one invoice line.
-- * inventory_accounts.price_variance_account_id: the purchase price
--   variance account (an expense account), needed to post a matched line
--   whose price differs from the value received.

-- UP migration
ALTER TABLE ap_invoice_line ADD COLUMN goods_receipt_id UUID REFERENCES inventory_movement(id);
CREATE UNIQUE INDEX ap_invoice_line_goods_receipt_once ON ap_invoice_line (goods_receipt_id) WHERE goods_receipt_id IS NOT NULL;

ALTER TABLE inventory_accounts ADD COLUMN price_variance_account_id UUID REFERENCES account(id);

-- DOWN migration
-- DOWN
ALTER TABLE inventory_accounts DROP COLUMN IF EXISTS price_variance_account_id;
DROP INDEX IF EXISTS ap_invoice_line_goods_receipt_once;
ALTER TABLE ap_invoice_line DROP COLUMN IF EXISTS goods_receipt_id;
