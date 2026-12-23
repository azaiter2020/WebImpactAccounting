-- UP
-- Receipts attached to employee expense claims: an expense claim can hold files like a journal or an
-- invoice, removable while the claim is a draft or sent back, kept once it is submitted.
ALTER TABLE attachment DROP CONSTRAINT attachment_owner_type_known;
ALTER TABLE attachment ADD CONSTRAINT attachment_owner_type_known
  CHECK (owner_type IN ('journal', 'ar_invoice', 'ap_invoice', 'ar_receipt', 'ap_payment', 'fixed_asset', 'expense_claim'));

-- DOWN
DELETE FROM attachment WHERE owner_type = 'expense_claim';
ALTER TABLE attachment DROP CONSTRAINT attachment_owner_type_known;
ALTER TABLE attachment ADD CONSTRAINT attachment_owner_type_known
  CHECK (owner_type IN ('journal', 'ar_invoice', 'ap_invoice', 'ar_receipt', 'ap_payment', 'fixed_asset'));
