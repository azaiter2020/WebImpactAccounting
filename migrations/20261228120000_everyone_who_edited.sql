-- UP
-- Everyone who entered counts on a stock count, or changed a requisition, not only the last one: none of
-- them may post or approve it. Before this, having someone else save last got round the rule. For drafts
-- made earlier only the last counter is known.
ALTER TABLE stock_count ADD COLUMN counted_by_all UUID[] NOT NULL DEFAULT '{}';
ALTER TABLE purchase_requisition ADD COLUMN edited_by UUID[] NOT NULL DEFAULT '{}';
UPDATE stock_count SET counted_by_all = ARRAY[counted_by] WHERE counted_by IS NOT NULL AND status = 'DRAFT';

-- DOWN
ALTER TABLE purchase_requisition DROP COLUMN IF EXISTS edited_by;
ALTER TABLE stock_count DROP COLUMN IF EXISTS counted_by_all;
