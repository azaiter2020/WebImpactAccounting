-- UP
-- The same supplier bill entered twice: a supplier's own invoice number (supplier_reference) is used
-- once per supplier in a company, compared without case or surrounding spaces.
CREATE UNIQUE INDEX ap_invoice_supplier_reference_once ON ap_invoice (legal_entity_id, supplier_id, lower(btrim(supplier_reference)))
  WHERE supplier_reference IS NOT NULL AND btrim(supplier_reference) <> '';

-- DOWN
DROP INDEX IF EXISTS ap_invoice_supplier_reference_once;
