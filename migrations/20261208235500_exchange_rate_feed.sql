-- Migration: Automatic exchange-rate feed (framework)
-- Version: 20261208235500
-- Created: 2026-12-08
--
-- A daily job asks the configured rate provider for the day's rates and loads
-- them as shared rates (exchange_rate.tenant_id NULL), each as SPOT and as
-- CLOSING, all or none, as a platform operator's load does. No provider is
-- configured yet: which source to use is still to be decided, and LBP is never
-- taken from a feed until the official/Sayrafa/market choice is made
-- (PD-005, PD-007, LEB-FX-001..004).
--
-- exchange_rate_feed_run records each attempt: platform data, written and read
-- on the owner connection only (the app role has no access).

-- UP migration
CREATE TABLE exchange_rate_feed_run (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  provider VARCHAR(50) NOT NULL,
  rate_date DATE NOT NULL,
  status VARCHAR(20) NOT NULL CHECK (status IN ('SUCCEEDED', 'FAILED')),
  rates_created INTEGER NOT NULL DEFAULT 0,
  rates_unchanged INTEGER NOT NULL DEFAULT 0,
  -- Currencies the provider gave that were left out (not in the catalogue, or LBP).
  skipped_currencies TEXT[] NOT NULL DEFAULT '{}',
  error TEXT,
  source_reference TEXT,
  -- NULL: the schedule; otherwise the platform operator who ran it.
  requested_by UUID,
  started_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  finished_at TIMESTAMPTZ
);
CREATE INDEX idx_exchange_rate_feed_run_started ON exchange_rate_feed_run (started_at DESC);

REVOKE ALL ON exchange_rate_feed_run FROM impact_erp_app;
SELECT enable_audit('public.exchange_rate_feed_run'::regclass);

-- DOWN migration
-- DOWN
DROP TABLE IF EXISTS exchange_rate_feed_run;
