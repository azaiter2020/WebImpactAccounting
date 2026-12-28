-- Migration: Reversing fixed asset impairments
-- Version: 20261222170000
-- Created: 2026-12-22
--
-- When an impaired asset's value comes back, the impairment may be reversed
-- (IAS 36.114-117): no more than the impairments still standing, and no higher
-- than the book value the asset would have had with no impairment. A reversal
-- is kept in asset_impairment with kind REVERSAL (amount positive, written
-- back); fixed_asset.accumulated_impairment goes down by it.

-- UP migration
-- UP

ALTER TABLE asset_impairment ADD COLUMN kind VARCHAR(20) NOT NULL DEFAULT 'IMPAIRMENT'
  CONSTRAINT asset_impairment_kind CHECK (kind IN ('IMPAIRMENT', 'REVERSAL'));
ALTER TABLE asset_impairment ADD CONSTRAINT asset_impairment_direction CHECK (
  (kind = 'IMPAIRMENT' AND book_value_after < book_value_before) OR (kind = 'REVERSAL' AND book_value_after > book_value_before)
);

-- DOWN migration
-- DOWN
DELETE FROM asset_impairment WHERE kind = 'REVERSAL';
ALTER TABLE asset_impairment DROP CONSTRAINT IF EXISTS asset_impairment_direction;
ALTER TABLE asset_impairment DROP COLUMN IF EXISTS kind;
