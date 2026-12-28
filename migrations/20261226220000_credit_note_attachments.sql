-- UP
-- Files on customer and supplier credit notes (the customer's return letter, the supplier's
-- credit advice), removable while the credit note is a draft; deleting a draft removes them.
ALTER TABLE attachment DROP CONSTRAINT attachment_owner_type_known;
ALTER TABLE attachment ADD CONSTRAINT attachment_owner_type_known
  CHECK (owner_type IN ('journal', 'ar_invoice', 'ap_invoice', 'ar_receipt', 'ap_payment', 'fixed_asset', 'expense_claim',
                        'customer', 'supplier', 'sales_order', 'purchase_order', 'sales_quotation', 'purchase_requisition',
                        'ar_credit_note', 'ap_credit_note'));

-- DOWN
DELETE FROM attachment WHERE owner_type IN ('ar_credit_note', 'ap_credit_note');
ALTER TABLE attachment DROP CONSTRAINT attachment_owner_type_known;
ALTER TABLE attachment ADD CONSTRAINT attachment_owner_type_known
  CHECK (owner_type IN ('journal', 'ar_invoice', 'ap_invoice', 'ar_receipt', 'ap_payment', 'fixed_asset', 'expense_claim',
                        'customer', 'supplier', 'sales_order', 'purchase_order', 'sales_quotation', 'purchase_requisition'));
