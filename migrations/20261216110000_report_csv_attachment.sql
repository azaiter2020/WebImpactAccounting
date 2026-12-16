-- UP migration
-- A scheduled report can email its figures as a CSV file (report-schedules.ts), when
-- whoever sets the schedule up asks for it: off by default, since an email leaves the
-- app's access control. delivery_format (from the first reporting migration) stays
-- unused: no PDF or XLSX is made.
ALTER TABLE report_schedule ADD COLUMN attach_csv BOOLEAN NOT NULL DEFAULT false;

-- Files sent with an email: [{ "filename", "contentType", "contentBase64" }]. Kept only
-- until the email is sent or given up on (services/email.ts), and never in the audit trail.
ALTER TABLE email_message ADD COLUMN attachments JSONB
  CHECK (attachments IS NULL OR jsonb_typeof(attachments) = 'array');

CREATE OR REPLACE FUNCTION audit_redact(state JSONB) RETURNS JSONB
LANGUAGE sql IMMUTABLE AS $$
  SELECT jsonb_object_agg(
    key,
    CASE WHEN key ~* '(password|secret|token|recovery|mfa_methods|credential|private_key|auth_reference)'
           OR (key = 'body_text' AND state ->> 'kind' IN ('password_reset', 'user_invitation'))
           OR (key = 'attachments' AND state ? 'to_address' AND value <> 'null'::jsonb)
      THEN to_jsonb('[REDACTED]'::text) ELSE value END)
  FROM jsonb_each(state)
$$;

-- DOWN migration
-- DOWN
CREATE OR REPLACE FUNCTION audit_redact(state JSONB) RETURNS JSONB
LANGUAGE sql IMMUTABLE AS $$
  SELECT jsonb_object_agg(
    key,
    CASE WHEN key ~* '(password|secret|token|recovery|mfa_methods|credential|private_key|auth_reference)'
           OR (key = 'body_text' AND state ->> 'kind' IN ('password_reset', 'user_invitation'))
      THEN to_jsonb('[REDACTED]'::text) ELSE value END)
  FROM jsonb_each(state)
$$;
ALTER TABLE email_message DROP COLUMN IF EXISTS attachments;
ALTER TABLE report_schedule DROP COLUMN IF EXISTS attach_csv;
