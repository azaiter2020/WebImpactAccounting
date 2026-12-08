-- Migration: Other comprehensive income classification
-- Version: 20261207210000
-- Created: 2026-12-07
--
-- Other comprehensive income (OCI) is booked straight to equity reserve
-- accounts: a revaluation surplus, a translation reserve, a hedging reserve.
-- Marking a reserve with its IAS 1.82A group makes the statements read its
-- movements as OCI instead of transactions with owners:
--   NOT_RECLASSIFIED     items that will not be reclassified to profit or loss
--                        (revaluation surplus, remeasurement of defined benefit
--                        plans, equity investments at FVOCI);
--   MAY_BE_RECLASSIFIED  items that may be (translation differences, cash flow
--                        hedges, debt investments at FVOCI).
-- Equity accounts only. A journal made only of equity lines (say, moving a
-- realised revaluation surplus to retained earnings) stays a transfer.

-- UP migration
ALTER TABLE account ADD COLUMN oci_classification VARCHAR(24);

ALTER TABLE account ADD CONSTRAINT account_oci_classification_valid CHECK (
  oci_classification IS NULL
  OR (account_type = 'EQUITY' AND oci_classification IN ('NOT_RECLASSIFIED', 'MAY_BE_RECLASSIFIED'))
);

-- DOWN migration
-- DOWN
ALTER TABLE account DROP COLUMN IF EXISTS oci_classification;
