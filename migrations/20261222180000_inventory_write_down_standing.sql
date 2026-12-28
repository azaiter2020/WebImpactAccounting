-- UP
-- Inventory write-downs that can be reversed (IAS 2.33-34).
--
-- Each warehouse's stock of an item keeps how much of its value was written
-- down to net realisable value and still stands (written_down). A write-down
-- adds to it; stock going out takes its share (all of it when the warehouse is
-- emptied; a transfer carries that share to the warehouse it goes to); a
-- reversal brings value back, never more than still stands.
--
-- Write-downs were added the same day (f916373); only test runs recorded any
-- before this, so every row starts at zero (nothing to reverse).
ALTER TABLE inventory_stock ADD COLUMN written_down NUMERIC(19,4) NOT NULL DEFAULT 0;
ALTER TABLE inventory_stock ADD CONSTRAINT inventory_stock_written_down_check CHECK (written_down >= 0);

-- DOWN
ALTER TABLE inventory_stock DROP CONSTRAINT IF EXISTS inventory_stock_written_down_check;
ALTER TABLE inventory_stock DROP COLUMN IF EXISTS written_down;
