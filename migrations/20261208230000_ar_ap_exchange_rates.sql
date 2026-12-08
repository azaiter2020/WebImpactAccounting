-- Migration: Exchange rates on AR/AP documents; realized FX gains and losses
-- Version: 20261208230000
-- Created: 2026-12-08
--
-- AR/AP invoices, receipts and payments were posted at exchange rate 1 whatever
-- their currency: a EUR 1,000 invoice booked 1,000 in the entity's currency.
--
-- Each document in a foreign currency now carries its rate. The rate is stated
-- on the document, not picked by the system: which rate applies to a transaction
-- (official, Sayrafa, market...) is a blocked professional decision
-- (06_LEBANON_LOCALIZATION_REGISTER LEB-FX-001/004, 04_PENDING_DECISIONS
-- PD-005/PD-007). exchange_rate_id optionally names the recorded rate it came from.
--
-- Settling an invoice relieves the receivable/payable at the invoice's rate; the
-- difference from the receipt's/payment's rate is a realized FX gain or loss,
-- posted to the accounts in fx_realized_accounts and recorded per allocation.
--
-- Documents already posted were posted at rate 1: they are marked so (that is
-- what their journals hold), not restated.

-- UP migration
ALTER TABLE ar_invoice
  ADD COLUMN exchange_rate NUMERIC(19,8) CHECK (exchange_rate > 0),
  ADD COLUMN exchange_rate_id UUID REFERENCES exchange_rate(id),
  ADD COLUMN total_func NUMERIC(19,4);
ALTER TABLE ap_invoice
  ADD COLUMN exchange_rate NUMERIC(19,8) CHECK (exchange_rate > 0),
  ADD COLUMN exchange_rate_id UUID REFERENCES exchange_rate(id),
  ADD COLUMN total_func NUMERIC(19,4);
ALTER TABLE ar_receipt
  ADD COLUMN exchange_rate NUMERIC(19,8) CHECK (exchange_rate > 0),
  ADD COLUMN exchange_rate_id UUID REFERENCES exchange_rate(id);
ALTER TABLE ap_payment
  ADD COLUMN exchange_rate NUMERIC(19,8) CHECK (exchange_rate > 0),
  ADD COLUMN exchange_rate_id UUID REFERENCES exchange_rate(id);
-- settled_func: the invoice's functional amount this allocation relieved (at the invoice's rate).
-- realized_fx: the company's realized gain (positive) or loss (negative) on it.
ALTER TABLE ar_receipt_allocation
  ADD COLUMN settled_func NUMERIC(19,4),
  ADD COLUMN realized_fx NUMERIC(19,4) NOT NULL DEFAULT 0;
ALTER TABLE ap_payment_allocation
  ADD COLUMN settled_func NUMERIC(19,4),
  ADD COLUMN realized_fx NUMERIC(19,4) NOT NULL DEFAULT 0;

UPDATE ar_invoice SET exchange_rate = 1, total_func = total_amount WHERE journal_id IS NOT NULL;
UPDATE ap_invoice SET exchange_rate = 1, total_func = total_amount WHERE journal_id IS NOT NULL;
UPDATE ar_receipt SET exchange_rate = 1 WHERE journal_id IS NOT NULL;
UPDATE ap_payment SET exchange_rate = 1 WHERE journal_id IS NOT NULL;
UPDATE ar_receipt_allocation SET settled_func = amount;
UPDATE ap_payment_allocation SET settled_func = amount;

-- Where each entity's realized FX gains and losses go (may be one account).
CREATE TABLE fx_realized_accounts (
  legal_entity_id UUID PRIMARY KEY REFERENCES legal_entity(id) ON DELETE CASCADE,
  tenant_id UUID NOT NULL REFERENCES tenant(id) ON DELETE CASCADE,
  gain_account_id UUID NOT NULL REFERENCES account(id),
  loss_account_id UUID NOT NULL REFERENCES account(id),
  updated_by UUID NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
ALTER TABLE fx_realized_accounts ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON fx_realized_accounts
  USING (tenant_id = get_current_tenant_id()) WITH CHECK (tenant_id = get_current_tenant_id());
GRANT SELECT, INSERT, UPDATE ON fx_realized_accounts TO impact_erp_app;
SELECT enable_audit('public.fx_realized_accounts'::regclass);

-- DOWN migration
-- DOWN
DROP TABLE IF EXISTS fx_realized_accounts;
ALTER TABLE ap_payment_allocation DROP COLUMN IF EXISTS realized_fx, DROP COLUMN IF EXISTS settled_func;
ALTER TABLE ar_receipt_allocation DROP COLUMN IF EXISTS realized_fx, DROP COLUMN IF EXISTS settled_func;
ALTER TABLE ap_payment DROP COLUMN IF EXISTS exchange_rate_id, DROP COLUMN IF EXISTS exchange_rate;
ALTER TABLE ar_receipt DROP COLUMN IF EXISTS exchange_rate_id, DROP COLUMN IF EXISTS exchange_rate;
ALTER TABLE ap_invoice DROP COLUMN IF EXISTS total_func, DROP COLUMN IF EXISTS exchange_rate_id, DROP COLUMN IF EXISTS exchange_rate;
ALTER TABLE ar_invoice DROP COLUMN IF EXISTS total_func, DROP COLUMN IF EXISTS exchange_rate_id, DROP COLUMN IF EXISTS exchange_rate;
