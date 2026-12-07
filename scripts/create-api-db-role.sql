-- Creates (or updates) the login role the API uses for tenant requests.
-- It inherits impact_erp_app's grants and is subject to RLS (NOBYPASSRLS).
-- Run after migrations, as the database owner:
--
--   psql -U impact -d impact_erp -v api_password='...' -f scripts/create-api-db-role.sql
--
-- Then point DATABASE_APP_URL at it, e.g.
--   DATABASE_APP_URL=postgresql://impact_api:<password>@localhost:5433/impact_erp

\if :{?api_password}
\else
  \echo 'Set the password with -v api_password=...'
  \quit
\endif

SELECT format('CREATE ROLE impact_api LOGIN NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE PASSWORD %L', :'api_password')
WHERE NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'impact_api')
\gexec

SELECT format('ALTER ROLE impact_api LOGIN NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE PASSWORD %L', :'api_password')
\gexec

GRANT impact_erp_app TO impact_api;
