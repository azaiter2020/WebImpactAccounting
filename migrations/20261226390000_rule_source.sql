-- Migration: Where a tax code's or pay item's values came from
-- Version: 20261226390000
-- Created: 2026-12-26
--
-- Tax codes and pay items loaded from a rule pack (the Lebanese one:
-- docs/lebanon/LEBANON_RULES_PUBLIC_SOURCES.md) carry their source and say
-- that no CPA has reviewed them, so screens can show it until someone does.
-- NULL: entered by the company, or reviewed and accepted by it.

-- UP migration
ALTER TABLE tax_code ADD COLUMN source VARCHAR(500);
ALTER TABLE payroll_element ADD COLUMN source VARCHAR(500);

-- DOWN migration
-- DOWN
ALTER TABLE payroll_element DROP COLUMN IF EXISTS source;
ALTER TABLE tax_code DROP COLUMN IF EXISTS source;
