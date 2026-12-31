-- UP
-- Numbering series that restart: each year or month, from a first number of the company's choice. Every
-- kind of document and record is now numbered automatically unless the company switches it off.
--
-- document_series .start_number: the first number, also of each new period.
--   .reset_period: NEVER, YEARLY (the fiscal year) or MONTHLY.
--   .active: false once the company stopped the series (its numbers are then typed in).
--   .next_number stays the count of a series that never restarts. updated_by is empty on a series
--   nobody set: it is added with the usual values when it gives its first number.
-- document_series_period: the count of each year or month of a series that restarts, so that a
--   document dated in an earlier period continues that period's numbers.
--
-- Existing series keep numbering as they did.
ALTER TABLE document_series
  ADD COLUMN start_number BIGINT NOT NULL DEFAULT 1 CONSTRAINT document_series_start CHECK (start_number >= 1 AND start_number < 1000000000000),
  ADD COLUMN reset_period VARCHAR(10) NOT NULL DEFAULT 'NEVER' CONSTRAINT document_series_reset CHECK (reset_period IN ('NEVER', 'YEARLY', 'MONTHLY')),
  ADD COLUMN active BOOLEAN NOT NULL DEFAULT true,
  ALTER COLUMN updated_by DROP NOT NULL,
  -- Two documents of different periods never get the same number: the prefix shows the period.
  ADD CONSTRAINT document_series_shows_period CHECK (reset_period = 'NEVER'
    OR (prefix ~ '\{YY(YY)?\}' AND (reset_period = 'YEARLY' OR prefix LIKE '%{MM}%')));

CREATE TABLE document_series_period (
  tenant_id UUID NOT NULL REFERENCES tenant(id) ON DELETE CASCADE,
  legal_entity_id UUID NOT NULL REFERENCES legal_entity(id) ON DELETE CASCADE,
  document_type VARCHAR(30) NOT NULL,
  period VARCHAR(7) NOT NULL CONSTRAINT document_series_period_name CHECK (period ~ '^[0-9]{4}(-[0-9]{2})?$'),
  id UUID NOT NULL DEFAULT gen_random_uuid(),
  next_number BIGINT NOT NULL CONSTRAINT document_series_period_next CHECK (next_number >= 1 AND next_number < 1000000000000),
  PRIMARY KEY (id),
  CONSTRAINT document_series_period_one UNIQUE (legal_entity_id, document_type, period),
  FOREIGN KEY (legal_entity_id, document_type) REFERENCES document_series(legal_entity_id, document_type) ON DELETE CASCADE
);
ALTER TABLE document_series_period ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON document_series_period
  USING (tenant_id = get_current_tenant_id()) WITH CHECK (tenant_id = get_current_tenant_id());
CREATE POLICY entity_isolation ON document_series_period USING (legal_entity_id = get_current_entity_id());
SELECT enable_audit('public.document_series_period'::regclass);

ALTER TABLE document_series DROP CONSTRAINT document_series_type;
ALTER TABLE document_series ADD CONSTRAINT document_series_type
  CHECK (document_type IN ('AR_INVOICE', 'AR_CREDIT_NOTE', 'SALES_QUOTATION', 'SALES_ORDER', 'PURCHASE_ORDER', 'AR_RECEIPT', 'AP_PAYMENT', 'STOCK_MOVEMENT',
    'PURCHASE_REQUISITION', 'CASH_TRANSFER', 'EMPLOYEE_CASH', 'REFUND', 'PAYMENT_RUN', 'STOCK_COUNT', 'LANDED_COST', 'PRODUCTION_ORDER', 'PAYROLL_RUN', 'ASSET_COUNT',
    'EMPLOYEE', 'CUSTOMER', 'SUPPLIER', 'ITEM', 'FIXED_ASSET', 'PROJECT',
    'JOURNAL', 'AP_INVOICE', 'AP_CREDIT_NOTE', 'EXPENSE_CLAIM', 'EMPLOYEE_ADVANCE', 'RECURRING_JOURNAL', 'RECURRING_INVOICE', 'PREPAYMENT',
    'WAREHOUSE', 'ITEM_CATEGORY', 'PRICE_LIST', 'BOM', 'ASSET_CATEGORY', 'CASH_ACCOUNT'));
UPDATE permission SET description = 'Set how documents and records are numbered, and when their numbers restart'
 WHERE module = 'ar' AND action = 'series.manage';

-- The last journal number with a given prefix is read each time a journal is saved.
CREATE INDEX journal_header_number_prefix_idx ON journal_header (legal_entity_id, journal_number text_pattern_ops);

-- DOWN
DROP INDEX IF EXISTS journal_header_number_prefix_idx;
DROP TABLE IF EXISTS document_series_period;
-- What cannot be kept: series of the new kinds, series switched off or never set by anyone, and restarts.
DELETE FROM document_series WHERE NOT active OR updated_by IS NULL OR reset_period <> 'NEVER'
  OR document_type IN ('JOURNAL', 'AP_INVOICE', 'AP_CREDIT_NOTE', 'EXPENSE_CLAIM', 'EMPLOYEE_ADVANCE', 'RECURRING_JOURNAL', 'RECURRING_INVOICE', 'PREPAYMENT',
    'WAREHOUSE', 'ITEM_CATEGORY', 'PRICE_LIST', 'BOM', 'ASSET_CATEGORY', 'CASH_ACCOUNT');
ALTER TABLE document_series
  DROP CONSTRAINT document_series_shows_period, DROP COLUMN start_number, DROP COLUMN reset_period, DROP COLUMN active,
  ALTER COLUMN updated_by SET NOT NULL, DROP CONSTRAINT document_series_type;
ALTER TABLE document_series ADD CONSTRAINT document_series_type
  CHECK (document_type IN ('AR_INVOICE', 'AR_CREDIT_NOTE', 'SALES_QUOTATION', 'SALES_ORDER', 'PURCHASE_ORDER', 'AR_RECEIPT', 'AP_PAYMENT', 'STOCK_MOVEMENT',
    'PURCHASE_REQUISITION', 'CASH_TRANSFER', 'EMPLOYEE_CASH', 'REFUND', 'PAYMENT_RUN', 'STOCK_COUNT', 'LANDED_COST', 'PRODUCTION_ORDER', 'PAYROLL_RUN', 'ASSET_COUNT',
    'EMPLOYEE', 'CUSTOMER', 'SUPPLIER', 'ITEM', 'FIXED_ASSET', 'PROJECT'));
UPDATE permission SET description = 'Set how documents are numbered: invoices, credit notes, quotations, orders, requisitions, receipts, payments, payment runs, refunds, transfers, employee cash, stock movements and counts, landed costs, production orders, payroll runs, asset counts, employees, customers, suppliers, items, fixed assets, projects'
 WHERE module = 'ar' AND action = 'series.manage';
