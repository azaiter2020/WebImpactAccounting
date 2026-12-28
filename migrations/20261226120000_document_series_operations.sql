-- UP
-- Numbering series also for stock counts, landed costs, production orders and payroll runs. One saved without
-- a number takes the next free one; numbers already used are skipped.
ALTER TABLE document_series DROP CONSTRAINT document_series_type;
ALTER TABLE document_series ADD CONSTRAINT document_series_type
  CHECK (document_type IN ('AR_INVOICE', 'AR_CREDIT_NOTE', 'SALES_QUOTATION', 'SALES_ORDER', 'PURCHASE_ORDER', 'AR_RECEIPT', 'AP_PAYMENT', 'STOCK_MOVEMENT',
    'PURCHASE_REQUISITION', 'CASH_TRANSFER', 'EMPLOYEE_CASH', 'REFUND', 'PAYMENT_RUN', 'STOCK_COUNT', 'LANDED_COST', 'PRODUCTION_ORDER', 'PAYROLL_RUN'));
UPDATE permission SET description = 'Set how documents are numbered: invoices, credit notes, quotations, orders, requisitions, receipts, payments, payment runs, refunds, transfers, employee cash, stock movements and counts, landed costs, production orders, payroll runs'
 WHERE module = 'ar' AND action = 'series.manage';

-- DOWN
DELETE FROM document_series WHERE document_type IN ('STOCK_COUNT', 'LANDED_COST', 'PRODUCTION_ORDER', 'PAYROLL_RUN');
ALTER TABLE document_series DROP CONSTRAINT document_series_type;
ALTER TABLE document_series ADD CONSTRAINT document_series_type
  CHECK (document_type IN ('AR_INVOICE', 'AR_CREDIT_NOTE', 'SALES_QUOTATION', 'SALES_ORDER', 'PURCHASE_ORDER', 'AR_RECEIPT', 'AP_PAYMENT', 'STOCK_MOVEMENT',
    'PURCHASE_REQUISITION', 'CASH_TRANSFER', 'EMPLOYEE_CASH', 'REFUND', 'PAYMENT_RUN'));
UPDATE permission SET description = 'Set how documents (invoices, credit notes, quotations, orders, requisitions, receipts, payments, payment runs, refunds, transfers, employee cash, stock movements) are numbered'
 WHERE module = 'ar' AND action = 'series.manage';
