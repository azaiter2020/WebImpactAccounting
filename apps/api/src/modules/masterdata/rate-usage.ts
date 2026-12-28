/**
 * Whether anything keeps an exchange rate as its record: an FX revaluation, or
 * an AR/AP document or cash transfer that names it as its rate (migration 20261208230000). Such a
 * rate is not deleted. $1 is the rate's id.
 */
export const RATE_USED_SQL = `SELECT 1 FROM fx_revaluation_line WHERE exchange_rate_id = $1
  UNION ALL SELECT 1 FROM ar_invoice WHERE exchange_rate_id = $1
  UNION ALL SELECT 1 FROM ap_invoice WHERE exchange_rate_id = $1
  UNION ALL SELECT 1 FROM ar_receipt WHERE exchange_rate_id = $1
  UNION ALL SELECT 1 FROM ap_payment WHERE exchange_rate_id = $1
  UNION ALL SELECT 1 FROM cash_transaction WHERE exchange_rate_id = $1
  LIMIT 1`;

export const RATE_USED_ERROR = 'An FX revaluation a cash transfer, or a customer or supplier document used this rate: it is kept as their record';
