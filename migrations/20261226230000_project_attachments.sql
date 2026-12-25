-- UP
-- Files on projects (the client's contract, the scope, change orders), removable while the
-- project is active and kept once it is closed.
ALTER TABLE attachment DROP CONSTRAINT attachment_owner_type_known;
ALTER TABLE attachment ADD CONSTRAINT attachment_owner_type_known
  CHECK (owner_type IN ('journal', 'ar_invoice', 'ap_invoice', 'ar_receipt', 'ap_payment', 'fixed_asset', 'expense_claim',
                        'customer', 'supplier', 'sales_order', 'purchase_order', 'sales_quotation', 'purchase_requisition',
                        'ar_credit_note', 'ap_credit_note', 'project'));

-- DOWN
DELETE FROM attachment WHERE owner_type = 'project';
ALTER TABLE attachment DROP CONSTRAINT attachment_owner_type_known;
ALTER TABLE attachment ADD CONSTRAINT attachment_owner_type_known
  CHECK (owner_type IN ('journal', 'ar_invoice', 'ap_invoice', 'ar_receipt', 'ap_payment', 'fixed_asset', 'expense_claim',
                        'customer', 'supplier', 'sales_order', 'purchase_order', 'sales_quotation', 'purchase_requisition',
                        'ar_credit_note', 'ap_credit_note'));
