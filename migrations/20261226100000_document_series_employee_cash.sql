-- UP
-- A numbering series for the cash paid to and taken back from employees: advances paid, advances handed back
-- and expense claims paid. One saved without a number takes the next free one; numbers already used by any
-- cash movement are skipped.
ALTER TABLE document_series DROP CONSTRAINT document_series_type;
ALTER TABLE document_series ADD CONSTRAINT document_series_type
  CHECK (document_type IN ('AR_INVOICE', 'AR_CREDIT_NOTE', 'SALES_QUOTATION', 'SALES_ORDER', 'PURCHASE_ORDER', 'AR_RECEIPT', 'AP_PAYMENT', 'STOCK_MOVEMENT',
    'PURCHASE_REQUISITION', 'CASH_TRANSFER', 'EMPLOYEE_CASH'));
UPDATE permission SET description = 'Set how documents (invoices, credit notes, quotations, orders, requisitions, receipts, payments, transfers, employee cash, stock movements) are numbered'
 WHERE module = 'ar' AND action = 'series.manage';

-- DOWN
DELETE FROM document_series WHERE document_type = 'EMPLOYEE_CASH';
ALTER TABLE document_series DROP CONSTRAINT document_series_type;
ALTER TABLE document_series ADD CONSTRAINT document_series_type
  CHECK (document_type IN ('AR_INVOICE', 'AR_CREDIT_NOTE', 'SALES_QUOTATION', 'SALES_ORDER', 'PURCHASE_ORDER', 'AR_RECEIPT', 'AP_PAYMENT', 'STOCK_MOVEMENT',
    'PURCHASE_REQUISITION', 'CASH_TRANSFER'));
UPDATE permission SET description = 'Set how documents (invoices, credit notes, quotations, orders, requisitions, receipts, payments, transfers, stock movements) are numbered'
 WHERE module = 'ar' AND action = 'series.manage';
