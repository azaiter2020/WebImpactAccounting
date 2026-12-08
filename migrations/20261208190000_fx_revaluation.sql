-- Migration: Period-end FX revaluation (unrealized gains and losses)
-- Version: 20261208190000
-- Created: 2026-12-08
--
-- The revaluation POLICY is not decided here. Rate selection for Lebanon is a
-- blocked professional decision (06_LEBANON_LOCALIZATION_REGISTER LEB-FX-*,
-- 04_PENDING_DECISIONS PD-005/PD-007), so the engine has no defaults: an entity
-- revalues only once its policy is recorded, with the reference of the sign-off
-- that approved it, and only the accounts the policy names.
--
-- fx_revaluation_policy: per legal entity, the rate type (and optionally the rate
-- source, official rates only) used at period end, the unrealized gain and loss
-- accounts, and the approval reference.
-- account.fx_revaluation: the (monetary) balance sheet accounts to revalue.
-- fx_revaluation_run / fx_revaluation_line: each run, per account and currency,
-- with the exchange rate row used (the source-rate reference). A run creates a
-- DRAFT journal (source FX_REVALUATION) that goes through approval and posting.

-- UP migration
ALTER TABLE account ADD COLUMN fx_revaluation BOOLEAN NOT NULL DEFAULT false;

CREATE TABLE fx_revaluation_policy (
  legal_entity_id UUID PRIMARY KEY REFERENCES legal_entity(id) ON DELETE CASCADE,
  tenant_id UUID NOT NULL REFERENCES tenant(id) ON DELETE CASCADE,
  rate_type VARCHAR(20) NOT NULL CHECK (rate_type IN ('SPOT', 'CLOSING', 'AVERAGE', 'AGREED', 'HISTORICAL')),
  rate_source VARCHAR(50),
  official_rates_only BOOLEAN NOT NULL DEFAULT false,
  unrealized_gain_account_id UUID NOT NULL REFERENCES account(id),
  unrealized_loss_account_id UUID NOT NULL REFERENCES account(id),
  approval_reference TEXT NOT NULL CHECK (length(trim(approval_reference)) > 0),
  updated_by UUID NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE fx_revaluation_run (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES tenant(id) ON DELETE CASCADE,
  legal_entity_id UUID NOT NULL REFERENCES legal_entity(id) ON DELETE CASCADE,
  period_id UUID NOT NULL REFERENCES period(id),
  revaluation_date DATE NOT NULL,
  journal_id UUID REFERENCES journal_header(id),
  -- The policy in force, copied: the run must stay explainable if the policy changes.
  rate_type VARCHAR(20) NOT NULL,
  rate_source VARCHAR(50),
  official_rates_only BOOLEAN NOT NULL,
  approval_reference TEXT NOT NULL,
  total_gain NUMERIC(19,4) NOT NULL DEFAULT 0,
  total_loss NUMERIC(19,4) NOT NULL DEFAULT 0,
  idempotency_key VARCHAR(255) NOT NULL,
  created_by UUID NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (legal_entity_id, idempotency_key)
);
CREATE INDEX idx_fx_revaluation_run_period ON fx_revaluation_run (legal_entity_id, period_id);

CREATE TABLE fx_revaluation_line (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  run_id UUID NOT NULL REFERENCES fx_revaluation_run(id) ON DELETE CASCADE,
  account_id UUID NOT NULL REFERENCES account(id),
  currency CHAR(3) NOT NULL REFERENCES currency(code),
  balance_txn NUMERIC(19,6) NOT NULL,
  carrying_func NUMERIC(19,4) NOT NULL,
  exchange_rate_id UUID NOT NULL REFERENCES exchange_rate(id),
  rate NUMERIC(19,8) NOT NULL,
  revalued_func NUMERIC(19,4) NOT NULL,
  difference NUMERIC(19,4) NOT NULL,
  UNIQUE (run_id, account_id, currency)
);

ALTER TABLE fx_revaluation_policy ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON fx_revaluation_policy
  USING (tenant_id = get_current_tenant_id()) WITH CHECK (tenant_id = get_current_tenant_id());
ALTER TABLE fx_revaluation_run ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON fx_revaluation_run
  USING (tenant_id = get_current_tenant_id()) WITH CHECK (tenant_id = get_current_tenant_id());
ALTER TABLE fx_revaluation_line ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON fx_revaluation_line
  USING (run_id IN (SELECT id FROM fx_revaluation_run WHERE tenant_id = get_current_tenant_id()))
  WITH CHECK (run_id IN (SELECT id FROM fx_revaluation_run WHERE tenant_id = get_current_tenant_id()));

GRANT SELECT, INSERT, UPDATE ON fx_revaluation_policy TO impact_erp_app;
GRANT SELECT, INSERT, UPDATE ON fx_revaluation_run TO impact_erp_app;
GRANT SELECT, INSERT ON fx_revaluation_line TO impact_erp_app;
SELECT enable_audit('public.fx_revaluation_policy'::regclass);
SELECT enable_audit('public.fx_revaluation_run'::regclass);
SELECT enable_audit('public.fx_revaluation_line'::regclass);

-- accounting.fx.policy: record the policy (finance director, tenant admin).
-- accounting.fx.revalue: run a revaluation, which only drafts a journal (also chief accountant).
INSERT INTO permission (module, action, description) VALUES
  ('accounting', 'fx.policy', 'Record an entity''s FX revaluation policy and the accounts it revalues'),
  ('accounting', 'fx.revalue', 'Run a period-end FX revaluation (drafts a journal for approval)')
ON CONFLICT (module, action) DO NOTHING;

INSERT INTO role_permission (role_id, permission_id, scope_type, scope_id, granted_by, granted_at)
SELECT r.id, p.id, 'GLOBAL', '00000000-0000-0000-0000-000000000000', r.id, NOW()
FROM role r JOIN permission p ON p.module = 'accounting'
  AND ((p.action = 'fx.policy' AND r.name IN ('finance_director', 'tenant_admin'))
    OR (p.action = 'fx.revalue' AND r.name IN ('finance_director', 'tenant_admin', 'chief_accountant')))
WHERE r.is_system AND r.tenant_id IS NULL
ON CONFLICT DO NOTHING;

-- DOWN migration
-- DOWN
DELETE FROM role_permission WHERE permission_id IN (SELECT id FROM permission WHERE module = 'accounting' AND action IN ('fx.policy', 'fx.revalue'));
DELETE FROM permission WHERE module = 'accounting' AND action IN ('fx.policy', 'fx.revalue');
DROP TABLE IF EXISTS fx_revaluation_line;
DROP TABLE IF EXISTS fx_revaluation_run;
DROP TABLE IF EXISTS fx_revaluation_policy;
ALTER TABLE account DROP COLUMN IF EXISTS fx_revaluation;
