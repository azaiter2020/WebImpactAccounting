-- Migration: Editing draft AR/AP invoices
-- Version: 20261208235000
-- Created: 2026-12-08
--
-- DRAFT invoices can be edited (PUT .../ar-invoices/:id, .../ap-invoices/:id)
-- and deleted. last_edited_by / last_edited_at record the latest edit, and the
-- segregation-of-duties trigger from migration 20261207130000 is extended so
-- the last editor can't approve (post) the invoice either: otherwise someone
-- could rewrite an invoice another user prepared and then post their own
-- figures. Journals have the same rule (migration 20261207160000).

-- UP migration
ALTER TABLE ar_invoice
  ADD COLUMN last_edited_by UUID,
  ADD COLUMN last_edited_at TIMESTAMPTZ;
ALTER TABLE ap_invoice
  ADD COLUMN last_edited_by UUID,
  ADD COLUMN last_edited_at TIMESTAMPTZ;

CREATE OR REPLACE FUNCTION prevent_invoice_self_approval() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  actor UUID := audit_setting_uuid('app.current_user_id');
BEGIN
  IF NEW.status = 'POSTED' AND OLD.status NOT IN ('POSTED', 'PAID') AND actor IS NOT NULL THEN
    IF actor = NEW.created_by THEN
      RAISE EXCEPTION 'Segregation of duties: an invoice cannot be approved by the user who created it'
        USING ERRCODE = 'SOD01';
    END IF;
    IF actor = NEW.last_edited_by THEN
      RAISE EXCEPTION 'Segregation of duties: an invoice cannot be approved by the user who last edited it'
        USING ERRCODE = 'SOD01';
    END IF;
  END IF;
  RETURN NEW;
END $$;

-- DOWN migration
-- DOWN
CREATE OR REPLACE FUNCTION prevent_invoice_self_approval() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  actor UUID := audit_setting_uuid('app.current_user_id');
BEGIN
  IF NEW.status = 'POSTED' AND OLD.status NOT IN ('POSTED', 'PAID')
     AND actor IS NOT NULL AND actor = NEW.created_by THEN
    RAISE EXCEPTION 'Segregation of duties: an invoice cannot be approved by the user who created it'
      USING ERRCODE = 'SOD01';
  END IF;
  RETURN NEW;
END $$;
ALTER TABLE ap_invoice
  DROP COLUMN IF EXISTS last_edited_at,
  DROP COLUMN IF EXISTS last_edited_by;
ALTER TABLE ar_invoice
  DROP COLUMN IF EXISTS last_edited_at,
  DROP COLUMN IF EXISTS last_edited_by;
