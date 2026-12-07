DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'impact_test') THEN
    CREATE ROLE impact_test LOGIN PASSWORD 'impact_test' NOBYPASSRLS;
  END IF;
END $$;

GRANT impact_erp_app TO impact_test;
