-- Migration: Write the audit trail
-- Version: 20261207110100
-- Created: 2026-12-07
--
-- audit_event existed but nothing wrote to it. This migration makes the
-- database write it:
--
-- 1. Every insert/update/delete on a business table is recorded by an AFTER
--    ROW trigger, in the same transaction as the change, so a change can't be
--    committed without its audit row. The actor, request id, client IP and user
--    agent come from session settings the API sets per request
--    (app.current_user_id, app.correlation_id, app.client_ip, app.user_agent).
--    Values of secret columns are replaced by "[REDACTED]".
-- 2. Rows are hash-chained per tenant: row_hash = sha256(previous_hash + row).
--    A per-tenant advisory lock, held until commit, serializes appends, and
--    seq gives the chain order. verify_audit_chain(tenant) checks the chain.
-- 3. audit_event is append-only: UPDATE, DELETE and TRUNCATE are refused.
--    Retention purges must run as the owner with app.audit_purge = 'on'.
--    The app role keeps SELECT only.
--
-- Tables added by later migrations must call enable_audit('<table>').
-- The chain assumes READ COMMITTED (the default); see audit_event_chain().

-- UP migration

-- Chain order ---------------------------------------------------------------
CREATE SEQUENCE audit_event_seq;
ALTER TABLE audit_event ADD COLUMN seq BIGINT;
UPDATE audit_event SET seq = nextval('audit_event_seq');
ALTER TABLE audit_event ALTER COLUMN seq SET NOT NULL;
ALTER TABLE audit_event ADD CONSTRAINT audit_event_seq_key UNIQUE (seq);
CREATE INDEX idx_audit_tenant_seq ON audit_event (tenant_id, seq DESC);
ALTER TABLE audit_event ADD CONSTRAINT audit_event_actor_type_check CHECK (actor_type IN ('USER', 'SYSTEM'));
ALTER TABLE audit_event ADD CONSTRAINT audit_event_result_check CHECK (result IN ('SUCCESS', 'FAILURE', 'DENIED'));

-- Hash of one event, including the previous event's hash. Every field is
-- rendered independently of session settings (timestamp in UTC).
CREATE FUNCTION audit_event_hash(e audit_event) RETURNS BYTEA
LANGUAGE sql STABLE AS $$
  SELECT sha256(convert_to(concat_ws(E'\x1f',
    coalesce(encode(e.previous_hash, 'hex'), ''),
    e.seq::text,
    e.id::text,
    to_char(e.timestamp AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"'),
    coalesce(e.correlation_id::text, ''),
    e.actor_type,
    coalesce(e.actor_id::text, ''),
    coalesce(host(e.actor_ip), ''),
    coalesce(e.actor_user_agent, ''),
    e.action,
    e.subject_type,
    coalesce(e.subject_id::text, ''),
    e.tenant_id::text,
    coalesce(e.legal_entity_id::text, ''),
    coalesce(e.before_state::text, ''),
    coalesce(e.after_state::text, ''),
    e.result,
    coalesce(e.error_code, ''),
    coalesce(e.metadata::text, '')
  ), 'UTF8'))
$$;

-- Links each new event to the tenant's previous one. Whatever the caller
-- passes for seq, previous_hash or row_hash is overwritten. The lock is held
-- until commit, so the next writer for the tenant sees this row (READ
-- COMMITTED takes a new snapshot per statement).
CREATE FUNCTION audit_event_chain() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  PERFORM pg_advisory_xact_lock(hashtextextended('audit_event:' || NEW.tenant_id::text, 0));
  NEW.seq := nextval('audit_event_seq');
  NEW.metadata := coalesce(NEW.metadata, '{}'::jsonb);
  NEW.previous_hash := (
    SELECT row_hash FROM audit_event WHERE tenant_id = NEW.tenant_id ORDER BY seq DESC LIMIT 1
  );
  NEW.row_hash := audit_event_hash(NEW);
  RETURN NEW;
END $$;

CREATE TRIGGER audit_event_chain BEFORE INSERT ON audit_event
  FOR EACH ROW EXECUTE FUNCTION audit_event_chain();

-- Append-only ---------------------------------------------------------------
CREATE FUNCTION audit_event_immutable() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' AND current_setting('app.audit_purge', true) = 'on' THEN
    RETURN OLD;
  END IF;
  RAISE EXCEPTION 'audit_event is append-only: % is not allowed', TG_OP
    USING ERRCODE = 'insufficient_privilege';
END $$;

CREATE TRIGGER audit_event_immutable BEFORE UPDATE OR DELETE ON audit_event
  FOR EACH ROW EXECUTE FUNCTION audit_event_immutable();
CREATE TRIGGER audit_event_no_truncate BEFORE TRUNCATE ON audit_event
  FOR EACH STATEMENT EXECUTE FUNCTION audit_event_immutable();

REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON audit_event FROM impact_erp_app;
REVOKE UPDATE, TRUNCATE ON audit_event FROM impact_erp_maintenance;

-- Returns how many of the tenant's events were checked and the first one whose
-- hash or link doesn't match (NULL when the chain is intact). The first
-- remaining event's previous_hash is taken as given, so purging the oldest
-- events doesn't invalidate the chain.
CREATE FUNCTION verify_audit_chain(p_tenant UUID)
RETURNS TABLE (checked BIGINT, first_invalid_id UUID)
LANGUAGE plpgsql STABLE AS $$
DECLARE
  e audit_event;
  prev BYTEA;
  is_first BOOLEAN := true;
  n BIGINT := 0;
BEGIN
  FOR e IN SELECT * FROM audit_event WHERE tenant_id = p_tenant ORDER BY seq LOOP
    n := n + 1;
    IF (NOT is_first AND e.previous_hash IS DISTINCT FROM prev)
       OR e.row_hash IS DISTINCT FROM audit_event_hash(e) THEN
      checked := n;
      first_invalid_id := e.id;
      RETURN NEXT;
      RETURN;
    END IF;
    prev := e.row_hash;
    is_first := false;
  END LOOP;
  checked := n;
  first_invalid_id := NULL;
  RETURN NEXT;
END $$;

-- Row-change capture --------------------------------------------------------
CREATE FUNCTION audit_redact(state JSONB) RETURNS JSONB
LANGUAGE sql IMMUTABLE AS $$
  SELECT jsonb_object_agg(
    key,
    CASE WHEN key ~* '(password|secret|token|recovery|mfa_methods|credential|private_key|auth_reference)'
      THEN to_jsonb('[REDACTED]'::text) ELSE value END)
  FROM jsonb_each(state)
$$;

CREATE FUNCTION audit_setting_uuid(name TEXT) RETURNS UUID
LANGUAGE sql STABLE AS $$
  SELECT CASE WHEN s ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN s::uuid END
  FROM (SELECT current_setting(name, true) AS s) x
$$;

CREATE FUNCTION audit_row_change() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  old_row JSONB := CASE WHEN TG_OP IN ('UPDATE', 'DELETE') THEN to_jsonb(OLD) END;
  new_row JSONB := CASE WHEN TG_OP IN ('INSERT', 'UPDATE') THEN to_jsonb(NEW) END;
  rec JSONB := coalesce(new_row, old_row);
  changed TEXT[];
  v_tenant UUID;
  v_entity UUID;
  v_actor UUID := audit_setting_uuid('app.current_user_id');
  v_ip TEXT := nullif(current_setting('app.client_ip', true), '');
BEGIN
  IF TG_OP = 'UPDATE' THEN
    SELECT array_agg(n.key ORDER BY n.key) INTO changed
    FROM jsonb_each(new_row) n
    WHERE n.value IS DISTINCT FROM old_row -> n.key;
    IF changed IS NULL THEN
      RETURN NULL; -- no-op update
    END IF;
  END IF;

  v_entity := CASE WHEN TG_TABLE_NAME = 'legal_entity' THEN (rec ->> 'id')::uuid
                   ELSE (rec ->> 'legal_entity_id')::uuid END;
  v_tenant := CASE WHEN TG_TABLE_NAME = 'tenant' THEN (rec ->> 'id')::uuid
                   ELSE (rec ->> 'tenant_id')::uuid END;
  IF v_tenant IS NULL AND v_entity IS NOT NULL THEN
    SELECT tenant_id INTO v_tenant FROM legal_entity WHERE id = v_entity;
  END IF;
  v_tenant := coalesce(v_tenant, audit_setting_uuid('app.current_tenant_id'));
  IF v_tenant IS NULL THEN
    RETURN NULL; -- global data changed outside any tenant (e.g. login bookkeeping)
  END IF;
  v_entity := coalesce(v_entity, audit_setting_uuid('app.current_entity_id'));

  INSERT INTO audit_event (
    correlation_id, actor_type, actor_id, actor_ip, actor_user_agent,
    action, subject_type, subject_id, tenant_id, legal_entity_id,
    before_state, after_state, result, metadata)
  VALUES (
    audit_setting_uuid('app.correlation_id'),
    CASE WHEN v_actor IS NULL THEN 'SYSTEM' ELSE 'USER' END,
    v_actor,
    CASE WHEN v_ip ~ '^[0-9a-fA-F:.]+$' THEN v_ip::inet END,
    nullif(current_setting('app.user_agent', true), ''),
    TG_TABLE_NAME || '.' || lower(TG_OP),
    TG_TABLE_NAME,
    CASE WHEN rec ->> 'id' ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
         THEN (rec ->> 'id')::uuid END,
    v_tenant,
    v_entity,
    audit_redact(old_row),
    audit_redact(new_row),
    'SUCCESS',
    CASE WHEN changed IS NULL THEN '{}'::jsonb ELSE jsonb_build_object('changed', to_jsonb(changed)) END);
  RETURN NULL;
END $$;

CREATE FUNCTION enable_audit(target REGCLASS) RETURNS VOID
LANGUAGE plpgsql AS $$
BEGIN
  EXECUTE format('DROP TRIGGER IF EXISTS audit_row_change ON %s', target);
  EXECUTE format('CREATE TRIGGER audit_row_change AFTER INSERT OR UPDATE OR DELETE ON %s
                  FOR EACH ROW EXECUTE FUNCTION audit_row_change()', target);
END $$;

-- Every business table. Excluded: the audit table itself, the outbox and
-- webhook delivery log (transport, not business data) and migration bookkeeping.
DO $$
DECLARE t TEXT;
BEGIN
  FOR t IN
    SELECT tablename FROM pg_tables
    WHERE schemaname = 'public'
      AND tablename NOT IN ('audit_event', 'outbox_event', 'webhook_delivery', 'schema_migrations')
  LOOP
    PERFORM enable_audit(format('public.%I', t)::regclass);
  END LOOP;
END $$;

-- DOWN migration
-- DOWN
DO $$
DECLARE t REGCLASS;
BEGIN
  FOR t IN SELECT tgrelid::regclass FROM pg_trigger WHERE tgname = 'audit_row_change' LOOP
    EXECUTE format('DROP TRIGGER audit_row_change ON %s', t);
  END LOOP;
END $$;
DROP FUNCTION IF EXISTS enable_audit(REGCLASS);
DROP FUNCTION IF EXISTS audit_row_change();
DROP FUNCTION IF EXISTS audit_setting_uuid(TEXT);
DROP FUNCTION IF EXISTS audit_redact(JSONB);
DROP FUNCTION IF EXISTS verify_audit_chain(UUID);
GRANT INSERT, UPDATE, DELETE ON audit_event TO impact_erp_app;
GRANT UPDATE, TRUNCATE ON audit_event TO impact_erp_maintenance;
DROP TRIGGER IF EXISTS audit_event_no_truncate ON audit_event;
DROP TRIGGER IF EXISTS audit_event_immutable ON audit_event;
DROP FUNCTION IF EXISTS audit_event_immutable();
DROP TRIGGER IF EXISTS audit_event_chain ON audit_event;
DROP FUNCTION IF EXISTS audit_event_chain();
DROP FUNCTION IF EXISTS audit_event_hash(audit_event);
ALTER TABLE audit_event DROP CONSTRAINT IF EXISTS audit_event_result_check;
ALTER TABLE audit_event DROP CONSTRAINT IF EXISTS audit_event_actor_type_check;
DROP INDEX IF EXISTS idx_audit_tenant_seq;
ALTER TABLE audit_event DROP CONSTRAINT IF EXISTS audit_event_seq_key;
ALTER TABLE audit_event DROP COLUMN IF EXISTS seq;
DROP SEQUENCE IF EXISTS audit_event_seq;
