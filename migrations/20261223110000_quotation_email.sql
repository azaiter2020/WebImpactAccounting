-- UP
-- An open sales quotation may be emailed to the customer's address, in
-- English or Arabic, through the email_message outbox as kind
-- 'customer_quotation', under the person who sent it. Emailing a draft marks
-- it sent. The quotation keeps the latest email: to whom, when, by whom and
-- in which language; it may be emailed again once that one has gone.

ALTER TABLE sales_quotation
  ADD COLUMN email_message_id UUID REFERENCES email_message(id) ON DELETE SET NULL,
  ADD COLUMN emailed_to VARCHAR(254),
  ADD COLUMN emailed_at TIMESTAMPTZ,
  ADD COLUMN emailed_by UUID REFERENCES "user"(id),
  ADD COLUMN email_language CHAR(2) CONSTRAINT sales_quotation_email_language CHECK (email_language IN ('en', 'ar')),
  ADD CONSTRAINT sales_quotation_emailed CHECK ((emailed_at IS NULL) = (emailed_to IS NULL) AND (emailed_at IS NULL) = (emailed_by IS NULL));

-- DOWN
ALTER TABLE sales_quotation
  DROP CONSTRAINT IF EXISTS sales_quotation_emailed,
  DROP COLUMN IF EXISTS email_language,
  DROP COLUMN IF EXISTS emailed_by,
  DROP COLUMN IF EXISTS emailed_at,
  DROP COLUMN IF EXISTS emailed_to,
  DROP COLUMN IF EXISTS email_message_id;
