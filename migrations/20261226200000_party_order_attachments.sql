-- UP
-- Files on customers and suppliers (a contract, a registration certificate), removable at any
-- time, and on sales and purchase orders (the customer's order, the supplier's quotation),
-- removable while the order is a draft.
ALTER TABLE attachment DROP CONSTRAINT attachment_owner_type_known;
ALTER TABLE attachment ADD CONSTRAINT attachment_owner_type_known
  CHECK (owner_type IN ('journal', 'ar_invoice', 'ap_invoice', 'ar_receipt', 'ap_payment', 'fixed_asset', 'expense_claim',
                        'customer', 'supplier', 'sales_order', 'purchase_order'));

-- DOWN
DELETE FROM attachment WHERE owner_type IN ('customer', 'supplier', 'sales_order', 'purchase_order');
ALTER TABLE attachment DROP CONSTRAINT attachment_owner_type_known;
ALTER TABLE attachment ADD CONSTRAINT attachment_owner_type_known
  CHECK (owner_type IN ('journal', 'ar_invoice', 'ap_invoice', 'ar_receipt', 'ap_payment', 'fixed_asset', 'expense_claim'));
