-- UP
-- An open (draft) sales order may be emailed to the customer's address as an
-- order confirmation, in English or Arabic, through the email_message outbox
-- as kind 'customer_sales_order', under the person who sent it. The order
-- keeps the latest email, as a purchase order does (20261223130000).

ALTER TABLE sales_order
  ADD COLUMN email_message_id UUID REFERENCES email_message(id) ON DELETE SET NULL,
  ADD COLUMN emailed_to VARCHAR(254),
  ADD COLUMN emailed_at TIMESTAMPTZ,
  ADD COLUMN emailed_by UUID REFERENCES "user"(id),
  ADD COLUMN email_language CHAR(2) CONSTRAINT sales_order_email_language CHECK (email_language IN ('en', 'ar')),
  ADD CONSTRAINT sales_order_emailed CHECK ((emailed_at IS NULL) = (emailed_to IS NULL) AND (emailed_at IS NULL) = (emailed_by IS NULL));

-- DOWN
ALTER TABLE sales_order
  DROP CONSTRAINT IF EXISTS sales_order_emailed,
  DROP COLUMN IF EXISTS email_language,
  DROP COLUMN IF EXISTS emailed_by,
  DROP COLUMN IF EXISTS emailed_at,
  DROP COLUMN IF EXISTS emailed_to,
  DROP COLUMN IF EXISTS email_message_id;
