-- UP
-- Files on sales quotations (the customer's request), removable while the quotation is a draft,
-- and on purchase requisitions (a supplier's quote, a specification), removable while the
-- requisition is a draft or sent back.
ALTER TABLE attachment DROP CONSTRAINT attachment_owner_type_known;
ALTER TABLE attachment ADD CONSTRAINT attachment_owner_type_known
  CHECK (owner_type IN ('journal', 'ar_invoice', 'ap_invoice', 'ar_receipt', 'ap_payment', 'fixed_asset', 'expense_claim',
                        'customer', 'supplier', 'sales_order', 'purchase_order', 'sales_quotation', 'purchase_requisition'));

-- DOWN
DELETE FROM attachment WHERE owner_type IN ('sales_quotation', 'purchase_requisition');
ALTER TABLE attachment DROP CONSTRAINT attachment_owner_type_known;
ALTER TABLE attachment ADD CONSTRAINT attachment_owner_type_known
  CHECK (owner_type IN ('journal', 'ar_invoice', 'ap_invoice', 'ar_receipt', 'ap_payment', 'fixed_asset', 'expense_claim',
                        'customer', 'supplier', 'sales_order', 'purchase_order'));
