-- UP
-- Each of these remembered only its last editor, so someone could change one, have a
-- colleague save it after them, and approve their own figures. They now remember everyone.
-- For drafts made before this, only the last editor is known: the first save after this
-- migration takes them over (see OLD below), and until then the last-editor rules still apply.
ALTER TABLE journal_header ADD COLUMN edited_by_all UUID[] NOT NULL DEFAULT '{}';
ALTER TABLE ar_invoice ADD COLUMN edited_by_all UUID[] NOT NULL DEFAULT '{}';
ALTER TABLE ap_invoice ADD COLUMN edited_by_all UUID[] NOT NULL DEFAULT '{}';
-- Credit notes are not edited today, but share the invoices' approval trigger, which reads the column.
ALTER TABLE ar_credit_note ADD COLUMN edited_by_all UUID[] NOT NULL DEFAULT '{}';
ALTER TABLE ap_credit_note ADD COLUMN edited_by_all UUID[] NOT NULL DEFAULT '{}';
ALTER TABLE budget ADD COLUMN edited_by_all UUID[] NOT NULL DEFAULT '{}',
  ADD CONSTRAINT budget_approver_not_editor CHECK (approved_by IS NULL OR approved_by <> ALL (edited_by_all));
ALTER TABLE amortization_schedule ADD COLUMN edited_by_all UUID[] NOT NULL DEFAULT '{}',
  ADD CONSTRAINT amortization_approver_not_editor CHECK (approved_by IS NULL OR approved_by <> ALL (edited_by_all));
ALTER TABLE expense_claim ADD COLUMN edited_by_all UUID[] NOT NULL DEFAULT '{}',
  ADD CONSTRAINT expense_claim_approver_not_editor CHECK (approved_by IS NULL OR approved_by <> ALL (edited_by_all));
ALTER TABLE employee_advance ADD COLUMN edited_by_all UUID[] NOT NULL DEFAULT '{}',
  ADD CONSTRAINT employee_advance_approver_not_editor CHECK (approved_by IS NULL OR approved_by <> ALL (edited_by_all));
ALTER TABLE employee_leave ADD COLUMN edited_by_all UUID[] NOT NULL DEFAULT '{}',
  ADD CONSTRAINT employee_leave_decider_not_editor CHECK (decided_by IS NULL OR decided_by <> ALL (edited_by_all));
ALTER TABLE project_time ADD COLUMN edited_by_all UUID[] NOT NULL DEFAULT '{}',
  ADD CONSTRAINT project_time_decider_not_editor CHECK (decided_by IS NULL OR decided_by <> ALL (edited_by_all));
ALTER TABLE ap_payment_run ADD COLUMN edited_by_all UUID[] NOT NULL DEFAULT '{}',
  ADD CONSTRAINT ap_payment_run_releaser_not_editor CHECK (released_by IS NULL OR released_by <> ALL (edited_by_all));
ALTER TABLE asset_verification ADD COLUMN edited_by_all UUID[] NOT NULL DEFAULT '{}',
  ADD CONSTRAINT asset_verification_completer_not_editor CHECK (completed_by IS NULL OR completed_by <> ALL (edited_by_all));
-- A payroll run did not record who changed its lines at all; the payroll routes fill this one in.
ALTER TABLE payroll_run ADD COLUMN edited_by_all UUID[] NOT NULL DEFAULT '{}',
  ADD CONSTRAINT payroll_run_approver_not_editor CHECK (approved_by IS NULL OR approved_by <> ALL (edited_by_all));

-- Keeps the editor before this save and the one saving, read from the column named by the trigger.
CREATE FUNCTION remember_editor() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  editor UUID;
BEGIN
  FOREACH editor IN ARRAY ARRAY[(to_jsonb(OLD) ->> TG_ARGV[0])::uuid, (to_jsonb(NEW) ->> TG_ARGV[0])::uuid] LOOP
    IF editor IS NOT NULL AND editor <> ALL (NEW.edited_by_all) THEN
      NEW.edited_by_all := array_append(NEW.edited_by_all, editor);
    END IF;
  END LOOP;
  RETURN NEW;
END $$;

CREATE TRIGGER remember_editor BEFORE UPDATE OF last_edited_by ON journal_header FOR EACH ROW EXECUTE FUNCTION remember_editor('last_edited_by');
CREATE TRIGGER remember_editor BEFORE UPDATE OF last_edited_by ON ar_invoice FOR EACH ROW EXECUTE FUNCTION remember_editor('last_edited_by');
CREATE TRIGGER remember_editor BEFORE UPDATE OF last_edited_by ON ap_invoice FOR EACH ROW EXECUTE FUNCTION remember_editor('last_edited_by');
CREATE TRIGGER remember_editor BEFORE UPDATE OF last_edited_by ON ar_credit_note FOR EACH ROW EXECUTE FUNCTION remember_editor('last_edited_by');
CREATE TRIGGER remember_editor BEFORE UPDATE OF last_edited_by ON ap_credit_note FOR EACH ROW EXECUTE FUNCTION remember_editor('last_edited_by');
CREATE TRIGGER remember_editor BEFORE UPDATE OF last_edited_by ON budget FOR EACH ROW EXECUTE FUNCTION remember_editor('last_edited_by');
CREATE TRIGGER remember_editor BEFORE UPDATE OF last_edited_by ON amortization_schedule FOR EACH ROW EXECUTE FUNCTION remember_editor('last_edited_by');
CREATE TRIGGER remember_editor BEFORE UPDATE OF last_edited_by ON expense_claim FOR EACH ROW EXECUTE FUNCTION remember_editor('last_edited_by');
CREATE TRIGGER remember_editor BEFORE UPDATE OF last_edited_by ON employee_advance FOR EACH ROW EXECUTE FUNCTION remember_editor('last_edited_by');
CREATE TRIGGER remember_editor BEFORE UPDATE OF last_edited_by ON employee_leave FOR EACH ROW EXECUTE FUNCTION remember_editor('last_edited_by');
CREATE TRIGGER remember_editor BEFORE UPDATE OF last_edited_by ON project_time FOR EACH ROW EXECUTE FUNCTION remember_editor('last_edited_by');
CREATE TRIGGER remember_editor BEFORE UPDATE OF updated_by ON ap_payment_run FOR EACH ROW EXECUTE FUNCTION remember_editor('updated_by');
CREATE TRIGGER remember_editor BEFORE UPDATE OF counted_by ON asset_verification FOR EACH ROW EXECUTE FUNCTION remember_editor('counted_by');

CREATE OR REPLACE FUNCTION prevent_journal_self_approval() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.status = 'APPROVED' AND OLD.status IS DISTINCT FROM 'APPROVED' THEN
    IF NEW.approved_by IS NULL THEN
      RAISE EXCEPTION 'Segregation of duties: a journal approval must name the approver'
        USING ERRCODE = 'SOD01';
    END IF;
    IF NEW.approved_by = NEW.created_by OR NEW.approved_by = NEW.submitted_by THEN
      RAISE EXCEPTION 'Segregation of duties: a journal cannot be approved by the user who created or submitted it'
        USING ERRCODE = 'SOD01';
    END IF;
    IF NEW.approved_by = NEW.last_edited_by OR NEW.approved_by = ANY (NEW.edited_by_all) THEN
      RAISE EXCEPTION 'Segregation of duties: a journal cannot be approved by a user who edited it'
        USING ERRCODE = 'SOD01';
    END IF;
  END IF;
  RETURN NEW;
END $$;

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
    IF actor = NEW.last_edited_by OR actor = ANY (NEW.edited_by_all) THEN
      RAISE EXCEPTION 'Segregation of duties: an invoice cannot be approved by a user who edited it'
        USING ERRCODE = 'SOD01';
    END IF;
  END IF;
  RETURN NEW;
END $$;

-- DOWN
CREATE OR REPLACE FUNCTION prevent_journal_self_approval() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.status = 'APPROVED' AND OLD.status IS DISTINCT FROM 'APPROVED' THEN
    IF NEW.approved_by IS NULL THEN
      RAISE EXCEPTION 'Segregation of duties: a journal approval must name the approver'
        USING ERRCODE = 'SOD01';
    END IF;
    IF NEW.approved_by = NEW.created_by OR NEW.approved_by = NEW.submitted_by THEN
      RAISE EXCEPTION 'Segregation of duties: a journal cannot be approved by the user who created or submitted it'
        USING ERRCODE = 'SOD01';
    END IF;
    IF NEW.approved_by = NEW.last_edited_by THEN
      RAISE EXCEPTION 'Segregation of duties: a journal cannot be approved by the user who last edited it'
        USING ERRCODE = 'SOD01';
    END IF;
  END IF;
  RETURN NEW;
END $$;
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
DROP TRIGGER IF EXISTS remember_editor ON journal_header;
DROP TRIGGER IF EXISTS remember_editor ON ar_invoice;
DROP TRIGGER IF EXISTS remember_editor ON ap_invoice;
DROP TRIGGER IF EXISTS remember_editor ON ar_credit_note;
DROP TRIGGER IF EXISTS remember_editor ON ap_credit_note;
DROP TRIGGER IF EXISTS remember_editor ON budget;
DROP TRIGGER IF EXISTS remember_editor ON amortization_schedule;
DROP TRIGGER IF EXISTS remember_editor ON expense_claim;
DROP TRIGGER IF EXISTS remember_editor ON employee_advance;
DROP TRIGGER IF EXISTS remember_editor ON employee_leave;
DROP TRIGGER IF EXISTS remember_editor ON project_time;
DROP TRIGGER IF EXISTS remember_editor ON ap_payment_run;
DROP TRIGGER IF EXISTS remember_editor ON asset_verification;
DROP FUNCTION IF EXISTS remember_editor();
-- Dropping a column drops the check that reads it.
ALTER TABLE payroll_run DROP COLUMN IF EXISTS edited_by_all;
ALTER TABLE asset_verification DROP COLUMN IF EXISTS edited_by_all;
ALTER TABLE ap_payment_run DROP COLUMN IF EXISTS edited_by_all;
ALTER TABLE project_time DROP COLUMN IF EXISTS edited_by_all;
ALTER TABLE employee_leave DROP COLUMN IF EXISTS edited_by_all;
ALTER TABLE employee_advance DROP COLUMN IF EXISTS edited_by_all;
ALTER TABLE expense_claim DROP COLUMN IF EXISTS edited_by_all;
ALTER TABLE amortization_schedule DROP COLUMN IF EXISTS edited_by_all;
ALTER TABLE budget DROP COLUMN IF EXISTS edited_by_all;
ALTER TABLE ap_credit_note DROP COLUMN IF EXISTS edited_by_all;
ALTER TABLE ar_credit_note DROP COLUMN IF EXISTS edited_by_all;
ALTER TABLE ap_invoice DROP COLUMN IF EXISTS edited_by_all;
ALTER TABLE ar_invoice DROP COLUMN IF EXISTS edited_by_all;
ALTER TABLE journal_header DROP COLUMN IF EXISTS edited_by_all;
