-- Migration: Booking bank charges and interest from a statement line
-- Version: 20261219140000
-- Created: 2026-12-19
--
-- A statement line the books did not have (bank charges, interest) could only
-- become a manual journal, tied to no cash account and so never matched. It is
-- now booked as a cash_transaction of type BANK_ENTRY: money into or out of the
-- account against an income or expense account, posted as one journal, and
-- matched to the line it came from.

ALTER TABLE cash_transaction
  ADD COLUMN direction VARCHAR(3),
  ADD COLUMN offset_account_id UUID REFERENCES account(id),
  DROP CONSTRAINT cash_transaction_type,
  ADD CONSTRAINT cash_transaction_type CHECK (transaction_type IN ('TRANSFER', 'BANK_ENTRY')),
  ADD CONSTRAINT cash_transaction_bank_entry CHECK (
    transaction_type <> 'BANK_ENTRY'
    OR (direction IN ('IN', 'OUT') AND offset_account_id IS NOT NULL AND counter_cash_account_id IS NULL
        AND currency IS NOT NULL AND exchange_rate IS NOT NULL)
  );

INSERT INTO permission (module, action, description) VALUES
  ('cash', 'entry.create', 'Book bank charges and interest from a bank statement')
ON CONFLICT (module, action) DO NOTHING;

INSERT INTO role_permission (role_id, permission_id, scope_type, scope_id, granted_by, granted_at)
SELECT r.id, p.id, 'GLOBAL', '00000000-0000-0000-0000-000000000000', r.id, NOW()
FROM role r JOIN permission p ON p.module = 'cash' AND p.action = 'entry.create'
WHERE r.is_system AND r.tenant_id IS NULL AND r.name IN ('cashier', 'chief_accountant', 'tenant_admin')
ON CONFLICT DO NOTHING;

-- DOWN migration
-- DOWN
DELETE FROM role_permission WHERE permission_id IN (SELECT id FROM permission WHERE module = 'cash' AND action = 'entry.create');
DELETE FROM permission WHERE module = 'cash' AND action = 'entry.create';
DELETE FROM cash_transaction WHERE transaction_type = 'BANK_ENTRY';
ALTER TABLE cash_transaction
  DROP CONSTRAINT cash_transaction_bank_entry,
  DROP CONSTRAINT cash_transaction_type,
  ADD CONSTRAINT cash_transaction_type CHECK (transaction_type IN ('TRANSFER')),
  DROP COLUMN offset_account_id,
  DROP COLUMN direction;
