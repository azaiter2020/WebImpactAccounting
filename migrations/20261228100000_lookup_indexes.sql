-- UP
-- Two lookups that read a whole table: the movements of one item (its history, the latest one before a
-- new movement is recorded, once per line when a stock count is posted), and the journal lines tagged
-- with an employee (their balance and statement). Few journal lines name an employee.
-- Some older development databases already have the second one.
CREATE INDEX IF NOT EXISTS idx_inventory_movement_item ON inventory_movement (item_id, movement_date);
CREATE INDEX IF NOT EXISTS idx_journal_line_employee ON journal_line (employee_id) WHERE employee_id IS NOT NULL;

-- DOWN
DROP INDEX IF EXISTS idx_journal_line_employee;
DROP INDEX IF EXISTS idx_inventory_movement_item;
