-- Migration: Transfers between the company's own cash and bank accounts
-- Version: 20261219110000
-- Created: 2026-12-19
--
-- Moving money from one cash or bank account to another (cash banked, a bank
-- topping up petty cash) could only be a manual journal, tied to neither
-- account. A transfer is now a cash_transaction of type TRANSFER: it leaves
-- cash_account_id and arrives in counter_cash_account_id, both in the same
-- currency, at the rate stated for it, posted as one journal.

ALTER TABLE cash_transaction
  ADD COLUMN counter_cash_account_id UUID REFERENCES cash_account(id),
  ADD COLUMN currency CHAR(3) REFERENCES currency(code),
  ADD COLUMN exchange_rate NUMERIC(19,8) CHECK (exchange_rate > 0),
  ADD COLUMN exchange_rate_id UUID REFERENCES exchange_rate(id),
  ADD CONSTRAINT cash_transaction_type CHECK (transaction_type IN ('TRANSFER')),
  ADD CONSTRAINT cash_transaction_status CHECK (status IN ('POSTED')),
  ADD CONSTRAINT cash_transaction_transfer CHECK (
    transaction_type <> 'TRANSFER'
    OR (counter_cash_account_id IS NOT NULL AND counter_cash_account_id <> cash_account_id AND currency IS NOT NULL AND exchange_rate IS NOT NULL)
  );

CREATE INDEX idx_cash_transaction_counter_date ON cash_transaction (counter_cash_account_id, transaction_date);

INSERT INTO permission (module, action, description) VALUES
  ('cash', 'transfer.create', 'Move money between the company''s own cash and bank accounts')
ON CONFLICT (module, action) DO NOTHING;

INSERT INTO role_permission (role_id, permission_id, scope_type, scope_id, granted_by, granted_at)
SELECT r.id, p.id, 'GLOBAL', '00000000-0000-0000-0000-000000000000', r.id, NOW()
FROM role r JOIN permission p ON p.module = 'cash' AND p.action = 'transfer.create'
WHERE r.is_system AND r.tenant_id IS NULL AND r.name IN ('cashier', 'tenant_admin')
ON CONFLICT DO NOTHING;

-- DOWN migration
-- DOWN
DELETE FROM role_permission WHERE permission_id IN (SELECT id FROM permission WHERE module = 'cash' AND action = 'transfer.create');
DELETE FROM permission WHERE module = 'cash' AND action = 'transfer.create';
DROP INDEX IF EXISTS idx_cash_transaction_counter_date;
ALTER TABLE cash_transaction
  DROP CONSTRAINT cash_transaction_transfer,
  DROP CONSTRAINT cash_transaction_status,
  DROP CONSTRAINT cash_transaction_type,
  DROP COLUMN exchange_rate_id,
  DROP COLUMN exchange_rate,
  DROP COLUMN currency,
  DROP COLUMN counter_cash_account_id;
