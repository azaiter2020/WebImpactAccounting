-- UP
-- Numbering series also for stock movements recorded on the inventory screen (receipts, issues, transfers,
-- adjustments...): one recorded without a number takes the next free one. Typed numbers, and those stock
-- counts, production and landed costs give, still work and are skipped over.
ALTER TABLE document_series DROP CONSTRAINT document_series_type;
ALTER TABLE document_series ADD CONSTRAINT document_series_type
  CHECK (document_type IN ('AR_INVOICE', 'AR_CREDIT_NOTE', 'SALES_QUOTATION', 'SALES_ORDER', 'PURCHASE_ORDER', 'AR_RECEIPT', 'AP_PAYMENT', 'STOCK_MOVEMENT'));
UPDATE permission SET description = 'Set how customer invoices, credit notes, quotations, orders, receipts, payments and stock movements are numbered'
 WHERE module = 'ar' AND action = 'series.manage';

-- DOWN
DELETE FROM document_series WHERE document_type = 'STOCK_MOVEMENT';
ALTER TABLE document_series DROP CONSTRAINT document_series_type;
ALTER TABLE document_series ADD CONSTRAINT document_series_type
  CHECK (document_type IN ('AR_INVOICE', 'AR_CREDIT_NOTE', 'SALES_QUOTATION', 'SALES_ORDER', 'PURCHASE_ORDER', 'AR_RECEIPT', 'AP_PAYMENT'));
UPDATE permission SET description = 'Set how customer invoices, credit notes, quotations, orders, receipts and payments are numbered'
 WHERE module = 'ar' AND action = 'series.manage';
