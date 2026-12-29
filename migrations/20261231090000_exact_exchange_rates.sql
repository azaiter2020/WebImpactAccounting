-- UP
-- An exchange rate kept to 8 decimals loses too much when it is small: 1 / 89,500 became 0.00001117, so
-- 49,672,500 LBP came to 554.84 USD instead of 555.00. The columns now keep every decimal they are given
-- (the API gives 8 to 16). Rates already stored do not change. The largest rate stays what NUMERIC(19,8) held.
DO $$
DECLARE c RECORD;
BEGIN
  FOR c IN SELECT * FROM (VALUES
    ('exchange_rate', 'rate'), ('fx_revaluation_line', 'rate'), ('journal_header', 'exchange_rate'), ('journal_line', 'exchange_rate'),
    ('ar_invoice', 'exchange_rate'), ('ap_invoice', 'exchange_rate'), ('ar_receipt', 'exchange_rate'), ('ap_payment', 'exchange_rate'),
    ('ar_credit_note', 'exchange_rate'), ('ap_credit_note', 'exchange_rate'), ('ap_payment_run', 'exchange_rate'), ('cash_transaction', 'exchange_rate')
  ) AS t(tbl, col) LOOP
    EXECUTE format('ALTER TABLE %I ALTER COLUMN %I TYPE NUMERIC, ADD CONSTRAINT %I CHECK (%I < 100000000000)', c.tbl, c.col, c.tbl || '_rate_size', c.col);
  END LOOP;
END $$;

-- DOWN
-- Rates with more than 8 decimals are rounded.
DO $$
DECLARE c RECORD;
BEGIN
  FOR c IN SELECT * FROM (VALUES
    ('exchange_rate', 'rate'), ('fx_revaluation_line', 'rate'), ('journal_header', 'exchange_rate'), ('journal_line', 'exchange_rate'),
    ('ar_invoice', 'exchange_rate'), ('ap_invoice', 'exchange_rate'), ('ar_receipt', 'exchange_rate'), ('ap_payment', 'exchange_rate'),
    ('ar_credit_note', 'exchange_rate'), ('ap_credit_note', 'exchange_rate'), ('ap_payment_run', 'exchange_rate'), ('cash_transaction', 'exchange_rate')
  ) AS t(tbl, col) LOOP
    EXECUTE format('ALTER TABLE %I DROP CONSTRAINT %I, ALTER COLUMN %I TYPE NUMERIC(19,8)', c.tbl, c.tbl || '_rate_size', c.col);
  END LOOP;
END $$;
