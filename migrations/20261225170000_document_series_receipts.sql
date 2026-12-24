-- UP
-- Numbering series also for customer receipts and supplier payments: one recorded without a number takes
-- the next free one of its series. Typed numbers (and those payment runs give) still work.
ALTER TABLE document_series DROP CONSTRAINT document_series_type;
ALTER TABLE document_series ADD CONSTRAINT document_series_type
  CHECK (document_type IN ('AR_INVOICE', 'AR_CREDIT_NOTE', 'SALES_QUOTATION', 'SALES_ORDER', 'PURCHASE_ORDER', 'AR_RECEIPT', 'AP_PAYMENT'));
UPDATE permission SET description = 'Set how customer invoices, credit notes, quotations, orders, receipts and payments are numbered'
 WHERE module = 'ar' AND action = 'series.manage';

-- DOWN
DELETE FROM document_series WHERE document_type IN ('AR_RECEIPT', 'AP_PAYMENT');
ALTER TABLE document_series DROP CONSTRAINT document_series_type;
ALTER TABLE document_series ADD CONSTRAINT document_series_type
  CHECK (document_type IN ('AR_INVOICE', 'AR_CREDIT_NOTE', 'SALES_QUOTATION', 'SALES_ORDER', 'PURCHASE_ORDER'));
UPDATE permission SET description = 'Set how customer invoices, credit notes, quotations and orders are numbered'
 WHERE module = 'ar' AND action = 'series.manage';
