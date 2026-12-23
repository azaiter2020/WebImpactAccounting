-- UP
-- An open (draft) purchase order may be emailed to the supplier's address, in
-- English or Arabic, through the email_message outbox as kind
-- 'supplier_purchase_order', under the person who sent it. The order keeps the
-- latest email: to whom, when, by whom and in which language; it may be
-- emailed again once that one has gone (after a change, say).

ALTER TABLE purchase_order
  ADD COLUMN email_message_id UUID REFERENCES email_message(id) ON DELETE SET NULL,
  ADD COLUMN emailed_to VARCHAR(254),
  ADD COLUMN emailed_at TIMESTAMPTZ,
  ADD COLUMN emailed_by UUID REFERENCES "user"(id),
  ADD COLUMN email_language CHAR(2) CONSTRAINT purchase_order_email_language CHECK (email_language IN ('en', 'ar')),
  ADD CONSTRAINT purchase_order_emailed CHECK ((emailed_at IS NULL) = (emailed_to IS NULL) AND (emailed_at IS NULL) = (emailed_by IS NULL));

-- DOWN
ALTER TABLE purchase_order
  DROP CONSTRAINT IF EXISTS purchase_order_emailed,
  DROP COLUMN IF EXISTS email_language,
  DROP COLUMN IF EXISTS emailed_by,
  DROP COLUMN IF EXISTS emailed_at,
  DROP COLUMN IF EXISTS emailed_to,
  DROP COLUMN IF EXISTS email_message_id;
