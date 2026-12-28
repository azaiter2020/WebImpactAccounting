-- UP
-- Numbering series also for fixed asset numbers and project codes. One added without a number takes the next free one.
ALTER TABLE document_series DROP CONSTRAINT document_series_type;
ALTER TABLE document_series ADD CONSTRAINT document_series_type
  CHECK (document_type IN ('AR_INVOICE', 'AR_CREDIT_NOTE', 'SALES_QUOTATION', 'SALES_ORDER', 'PURCHASE_ORDER', 'AR_RECEIPT', 'AP_PAYMENT', 'STOCK_MOVEMENT',
    'PURCHASE_REQUISITION', 'CASH_TRANSFER', 'EMPLOYEE_CASH', 'REFUND', 'PAYMENT_RUN', 'STOCK_COUNT', 'LANDED_COST', 'PRODUCTION_ORDER', 'PAYROLL_RUN', 'ASSET_COUNT',
    'EMPLOYEE', 'CUSTOMER', 'SUPPLIER', 'ITEM', 'FIXED_ASSET', 'PROJECT'));
UPDATE permission SET description = 'Set how documents are numbered: invoices, credit notes, quotations, orders, requisitions, receipts, payments, payment runs, refunds, transfers, employee cash, stock movements and counts, landed costs, production orders, payroll runs, asset counts, employees, customers, suppliers, items, fixed assets, projects'
 WHERE module = 'ar' AND action = 'series.manage';

-- DOWN
DELETE FROM document_series WHERE document_type IN ('FIXED_ASSET', 'PROJECT');
ALTER TABLE document_series DROP CONSTRAINT document_series_type;
ALTER TABLE document_series ADD CONSTRAINT document_series_type
  CHECK (document_type IN ('AR_INVOICE', 'AR_CREDIT_NOTE', 'SALES_QUOTATION', 'SALES_ORDER', 'PURCHASE_ORDER', 'AR_RECEIPT', 'AP_PAYMENT', 'STOCK_MOVEMENT',
    'PURCHASE_REQUISITION', 'CASH_TRANSFER', 'EMPLOYEE_CASH', 'REFUND', 'PAYMENT_RUN', 'STOCK_COUNT', 'LANDED_COST', 'PRODUCTION_ORDER', 'PAYROLL_RUN', 'ASSET_COUNT',
    'EMPLOYEE', 'CUSTOMER', 'SUPPLIER', 'ITEM'));
UPDATE permission SET description = 'Set how documents are numbered: invoices, credit notes, quotations, orders, requisitions, receipts, payments, payment runs, refunds, transfers, employee cash, stock movements and counts, landed costs, production orders, payroll runs, asset counts, employees, customers, suppliers, items'
 WHERE module = 'ar' AND action = 'series.manage';
