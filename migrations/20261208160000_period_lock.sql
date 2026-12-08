-- Migration: Locking periods
-- Version: 20261208160000
-- Created: 2026-12-08
--
-- POST /periods/:id/lock moves a CLOSED period to LOCKED (docs/phase-0/04 §7.1,
-- §7.4), with the new permission organization.period.lock. A locked period
-- leaves LOCKED only back to CLOSED, through a reopen request the CFO and the
-- external auditor approved (§7.3). This trigger holds both rules for any
-- writer, not only the API:
--
--   * only a CLOSED period becomes LOCKED, and it records who locked it and when;
--   * a LOCKED period changes only to CLOSED, and only while a pending reopen
--     request for it has every approval it requires (the reopen route applies
--     the request in the same transaction, before marking it approved);
--   * nothing else about a locked period changes (dates, number, name).

-- UP migration
CREATE FUNCTION check_period_lock() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.state = 'LOCKED' AND OLD.state <> 'LOCKED' THEN
    IF OLD.state <> 'CLOSED' THEN
      RAISE EXCEPTION 'Only a closed period can be locked; this one is %', OLD.state USING ERRCODE = 'check_violation';
    END IF;
    IF NEW.locked_at IS NULL OR NEW.locked_by IS NULL THEN
      RAISE EXCEPTION 'Locking a period records who locked it and when' USING ERRCODE = 'check_violation';
    END IF;
    RETURN NEW;
  END IF;

  IF OLD.state = 'LOCKED' THEN
    IF NEW.state = 'LOCKED' THEN
      IF (NEW.fiscal_calendar_id, NEW.period_number, NEW.name, NEW.start_date, NEW.end_date)
         IS DISTINCT FROM (OLD.fiscal_calendar_id, OLD.period_number, OLD.name, OLD.start_date, OLD.end_date) THEN
        RAISE EXCEPTION 'A locked period cannot be changed' USING ERRCODE = 'check_violation';
      END IF;
      RETURN NEW;
    END IF;
    IF NEW.state <> 'CLOSED' THEN
      RAISE EXCEPTION 'A locked period can only be unlocked to CLOSED' USING ERRCODE = 'check_violation';
    END IF;
    IF NOT EXISTS (
      SELECT 1 FROM period_reopen_request r
      WHERE r.period_id = OLD.id AND r.status = 'PENDING' AND r.from_state = 'LOCKED'
        AND (SELECT count(*) FROM period_reopen_approval a WHERE a.request_id = r.id) = cardinality(r.required_capacities)
    ) THEN
      RAISE EXCEPTION 'A locked period is unlocked only through an approved reopen request' USING ERRCODE = 'check_violation';
    END IF;
  END IF;
  RETURN NEW;
END $$;

CREATE TRIGGER check_period_lock BEFORE UPDATE ON period
  FOR EACH ROW EXECUTE FUNCTION check_period_lock();

INSERT INTO permission (module, action, description) VALUES
  ('organization', 'period.lock', 'Lock closed periods (year-end)')
ON CONFLICT (module, action) DO NOTHING;

INSERT INTO role_permission (role_id, permission_id, scope_type, scope_id, granted_by, granted_at)
SELECT r.id, p.id, 'GLOBAL', '00000000-0000-0000-0000-000000000000', r.id, NOW()
FROM role r JOIN permission p ON p.module = 'organization' AND p.action = 'period.lock'
WHERE r.name IN ('finance_director', 'tenant_admin') AND r.is_system AND r.tenant_id IS NULL
ON CONFLICT DO NOTHING;

-- DOWN migration
-- DOWN
DELETE FROM role_permission WHERE permission_id IN (SELECT id FROM permission WHERE module = 'organization' AND action = 'period.lock');
DELETE FROM permission WHERE module = 'organization' AND action = 'period.lock';
DROP TRIGGER IF EXISTS check_period_lock ON period;
DROP FUNCTION IF EXISTS check_period_lock();
