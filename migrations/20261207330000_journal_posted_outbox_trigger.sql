-- Migration: Record journal_posted in the outbox for every journal that posts
-- Version: 20261207330000
-- Created: 2026-12-07
--
-- Only the journal post route and year-end close wrote the outbox event; the
-- subledgers (AR, AP, inventory, assets, depreciation, payroll) post journals
-- directly and wrote none. A trigger now writes it whenever a journal becomes
-- POSTED, by any path, in the same transaction.

-- UP migration
CREATE FUNCTION journal_posted_outbox() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  INSERT INTO outbox_event (tenant_id, aggregate_type, aggregate_id, event_type, payload, metadata)
  VALUES (
    NEW.tenant_id, 'journal_entry', NEW.id, 'journal_posted',
    jsonb_build_object(
      'journalId', NEW.id, 'journalNumber', NEW.journal_number, 'legalEntityId', NEW.legal_entity_id,
      'accountingDate', NEW.accounting_date, 'postedBy', NEW.posted_by, 'source', NEW.source
    ),
    jsonb_build_object('postedAt', COALESCE(NEW.posted_at, now()))
  );
  RETURN NULL;
END $$;

CREATE TRIGGER journal_posted_outbox_insert
  AFTER INSERT ON journal_header
  FOR EACH ROW WHEN (NEW.status = 'POSTED')
  EXECUTE FUNCTION journal_posted_outbox();

CREATE TRIGGER journal_posted_outbox_update
  AFTER UPDATE OF status ON journal_header
  FOR EACH ROW WHEN (NEW.status = 'POSTED' AND OLD.status IS DISTINCT FROM 'POSTED')
  EXECUTE FUNCTION journal_posted_outbox();

-- DOWN migration
-- DOWN
DROP TRIGGER IF EXISTS journal_posted_outbox_update ON journal_header;
DROP TRIGGER IF EXISTS journal_posted_outbox_insert ON journal_header;
DROP FUNCTION IF EXISTS journal_posted_outbox();
