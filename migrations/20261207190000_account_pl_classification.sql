-- Migration: Profit and loss classification (expenses by function)
-- Version: 20261207190000
-- Created: 2026-12-07
--
-- IAS 1 presents expenses by function: cost of sales, distribution costs,
-- administrative expenses, other expenses, finance costs and income tax;
-- income as revenue, other income or finance income. The P&L groups its lines
-- by this classification to show gross profit, operating profit and profit
-- before tax.
--
-- Revenue accounts take revenue values, expense accounts expense values;
-- balance sheet accounts none. NULL on a revenue account reads as revenue;
-- NULL on an expense account means "not classified yet" (operating, shown in
-- its own group).

-- UP migration
ALTER TABLE account ADD COLUMN pl_classification VARCHAR(24);

ALTER TABLE account ADD CONSTRAINT account_pl_classification_type CHECK (
  pl_classification IS NULL
  OR (account_type = 'REVENUE' AND pl_classification IN ('REVENUE', 'OTHER_INCOME', 'FINANCE_INCOME'))
  OR (account_type = 'EXPENSE' AND pl_classification IN
      ('COST_OF_SALES', 'DISTRIBUTION', 'ADMINISTRATIVE', 'OTHER_EXPENSES', 'FINANCE_COSTS', 'INCOME_TAX'))
);

-- DOWN migration
-- DOWN
ALTER TABLE account DROP COLUMN IF EXISTS pl_classification;
