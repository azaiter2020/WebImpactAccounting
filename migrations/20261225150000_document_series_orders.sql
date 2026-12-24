-- UP
-- Numbering series also for sales quotations, sales orders and purchase orders: one saved (or made from a
-- quotation or a requisition) without a number takes the next free one of its series. Typed numbers still work.
ALTER TABLE document_series DROP CONSTRAINT document_series_type;
ALTER TABLE document_series ADD CONSTRAINT document_series_type
  CHECK (document_type IN ('AR_INVOICE', 'AR_CREDIT_NOTE', 'SALES_QUOTATION', 'SALES_ORDER', 'PURCHASE_ORDER'));
UPDATE permission SET description = 'Set how customer invoices, credit notes, quotations and orders are numbered'
 WHERE module = 'ar' AND action = 'series.manage';

-- DOWN
DELETE FROM document_series WHERE document_type IN ('SALES_QUOTATION', 'SALES_ORDER', 'PURCHASE_ORDER');
ALTER TABLE document_series DROP CONSTRAINT document_series_type;
ALTER TABLE document_series ADD CONSTRAINT document_series_type CHECK (document_type IN ('AR_INVOICE', 'AR_CREDIT_NOTE'));
UPDATE permission SET description = 'Set how customer invoices and credit notes are numbered'
 WHERE module = 'ar' AND action = 'series.manage';
