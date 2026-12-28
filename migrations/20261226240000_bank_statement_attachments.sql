-- UP
-- Files on imported bank statements (the bank's own statement), removable while none of its
-- lines is matched; deleting the statement removes them.
ALTER TABLE attachment DROP CONSTRAINT attachment_owner_type_known;
ALTER TABLE attachment ADD CONSTRAINT attachment_owner_type_known
  CHECK (owner_type IN ('journal', 'ar_invoice', 'ap_invoice', 'ar_receipt', 'ap_payment', 'fixed_asset', 'expense_claim',
                        'customer', 'supplier', 'sales_order', 'purchase_order', 'sales_quotation', 'purchase_requisition',
                        'ar_credit_note', 'ap_credit_note', 'project', 'bank_statement'));

-- DOWN
DELETE FROM attachment WHERE owner_type = 'bank_statement';
ALTER TABLE attachment DROP CONSTRAINT attachment_owner_type_known;
ALTER TABLE attachment ADD CONSTRAINT attachment_owner_type_known
  CHECK (owner_type IN ('journal', 'ar_invoice', 'ap_invoice', 'ar_receipt', 'ap_payment', 'fixed_asset', 'expense_claim',
                        'customer', 'supplier', 'sales_order', 'purchase_order', 'sales_quotation', 'purchase_requisition',
                        'ar_credit_note', 'ap_credit_note', 'project'));
