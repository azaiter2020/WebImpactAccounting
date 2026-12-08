INSERT INTO tenant (id, name, status, plan)
VALUES ('11111111-1111-4111-a111-111111111111', 'Smoke Tenant', 'ACTIVE', 'ENTERPRISE')
ON CONFLICT (id) DO UPDATE SET name = EXCLUDED.name, status = 'ACTIVE';

INSERT INTO legal_entity (id, tenant_id, name, legal_name, base_currency, status)
VALUES (
  '22222222-2222-4222-a222-222222222222',
  '11111111-1111-4111-a111-111111111111',
  'Smoke Entity',
  'Smoke Entity SARL',
  'LBP',
  'ACTIVE'
)
ON CONFLICT (id) DO UPDATE
SET tenant_id = EXCLUDED.tenant_id, status = 'ACTIVE';

INSERT INTO "user" (id, email, email_verified, status, profile)
VALUES (
  '33333333-3333-4333-a333-333333333333',
  'smoke@impact.local',
  true,
  'ACTIVE',
  '{"firstName":"Smoke","lastName":"Admin"}'
)
ON CONFLICT (email) DO UPDATE SET status = 'ACTIVE';

INSERT INTO membership (user_id, tenant_id, status, accepted_at)
SELECT id, '11111111-1111-4111-a111-111111111111', 'ACTIVE', NOW()
FROM "user" WHERE email = 'smoke@impact.local'
ON CONFLICT (user_id, tenant_id) DO UPDATE SET status = 'ACTIVE';

INSERT INTO fiscal_calendar (id, legal_entity_id, name, year, start_date, end_date, is_active)
VALUES (
  '44444444-4444-4444-a444-444444444444',
  '22222222-2222-4222-a222-222222222222',
  '2026 Calendar',
  2026,
  '2026-01-01',
  '2026-12-31',
  true
)
ON CONFLICT (id) DO UPDATE SET is_active = true;

INSERT INTO period (id, fiscal_calendar_id, period_number, name, start_date, end_date, state)
VALUES (
  '55555555-5555-4555-a555-555555555555',
  '44444444-4444-4444-a444-444444444444',
  12,
  'December 2026',
  '2026-12-01',
  '2026-12-31',
  'OPEN'
)
ON CONFLICT (id) DO UPDATE SET state = 'OPEN';
