-- UP
-- Numbering series also for purchase requisitions and cash transfers: one saved without a number takes the
-- next free one of its series. Typed numbers (and cash transaction numbers given elsewhere) are skipped over.
ALTER TABLE document_series DROP CONSTRAINT document_series_type;
ALTER TABLE document_series ADD CONSTRAINT document_series_type
  CHECK (document_type IN ('AR_INVOICE', 'AR_CREDIT_NOTE', 'SALES_QUOTATION', 'SALES_ORDER', 'PURCHASE_ORDER', 'AR_RECEIPT', 'AP_PAYMENT', 'STOCK_MOVEMENT',
    'PURCHASE_REQUISITION', 'CASH_TRANSFER'));
UPDATE permission SET description = 'Set how documents (invoices, credit notes, quotations, orders, requisitions, receipts, payments, transfers, stock movements) are numbered'
 WHERE module = 'ar' AND action = 'series.manage';

-- DOWN
DELETE FROM document_series WHERE document_type IN ('PURCHASE_REQUISITION', 'CASH_TRANSFER');
ALTER TABLE document_series DROP CONSTRAINT document_series_type;
ALTER TABLE document_series ADD CONSTRAINT document_series_type
  CHECK (document_type IN ('AR_INVOICE', 'AR_CREDIT_NOTE', 'SALES_QUOTATION', 'SALES_ORDER', 'PURCHASE_ORDER', 'AR_RECEIPT', 'AP_PAYMENT', 'STOCK_MOVEMENT'));
UPDATE permission SET description = 'Set how customer invoices, credit notes, quotations, orders, receipts, payments and stock movements are numbered'
 WHERE module = 'ar' AND action = 'series.manage';
