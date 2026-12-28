import type { FastifyInstance } from 'fastify';
import { refusal, type Refusal } from '../../utils/refusal.js';
import { businessToday } from '../../utils/business-day.js';
// The dates a report covers, from its query options.

/**
 * The trial balance window. periodId: that period; with accountingDate too,
 * the period up to that date. accountingDate alone (or today): the period
 * containing it, up to that date. Opening balances are everything before it.
 */
export async function resolveReportWindow(
  fastify: FastifyInstance,
  entityId: string,
  periodId: string | undefined,
  accountingDate: string | undefined
): Promise<{ fromDate: string; toDate: string; yearStart: string } | Refusal> {
  const asOf = accountingDate ?? businessToday();
  const periodResult = periodId
    ? await fastify.pg.query(
      `SELECT p.start_date::text AS start_date, p.end_date::text AS end_date, fc.start_date::text AS year_start FROM period p
       JOIN fiscal_calendar fc ON fc.id = p.fiscal_calendar_id
       WHERE p.id = $1 AND fc.legal_entity_id = $2`,
      [periodId, entityId]
    )
    : await fastify.pg.query(
      `SELECT p.start_date::text AS start_date, p.end_date::text AS end_date, fc.start_date::text AS year_start FROM period p
       JOIN fiscal_calendar fc ON fc.id = p.fiscal_calendar_id
       WHERE fc.legal_entity_id = $1 AND $2::date BETWEEN p.start_date AND p.end_date
       ORDER BY p.start_date DESC LIMIT 1`,
      [entityId, asOf]
    );
  if (periodResult.rows.length === 0) {
    return periodId
      ? refusal('period_not_found', 'Period not found for this entity')
      : refusal('no_period_covers', `No fiscal period covers ${asOf}; pass a periodId or a date inside a fiscal period`, { day: asOf });
  }
  const { start_date: fromDate, end_date: periodEnd, year_start: yearStart } = periodResult.rows[0] as { start_date: string; end_date: string; year_start: string };
  if (periodId && accountingDate && (accountingDate < fromDate || accountingDate > periodEnd)) {
    return refusal('date_outside_period', `${accountingDate} is outside the period (${fromDate} to ${periodEnd})`,
      { day: accountingDate, from: fromDate, to: periodEnd });
  }
  return { fromDate, toDate: accountingDate ?? periodEnd, yearStart };
}

/**
 * The window of a flow statement (P&L, cash flow): a custom fromDate-toDate
 * range, or the trial balance's period options, from the fiscal year start
 * with yearToDate.
 */
export async function resolveStatementWindow(
  fastify: FastifyInstance,
  entityId: string,
  q: { periodId?: string | undefined; accountingDate?: string | undefined; yearToDate?: boolean | undefined; fromDate?: string | undefined; toDate?: string | undefined }
): Promise<{ fromDate: string; toDate: string } | Refusal> {
  if (q.fromDate || q.toDate) {
    if (!q.fromDate || !q.toDate) return refusal('window_both_dates', 'Pass both fromDate and toDate');
    if (q.periodId || q.accountingDate || q.yearToDate) {
      return refusal('window_dates_or_period', 'Pass either fromDate and toDate, or periodId, accountingDate and yearToDate');
    }
    if (q.fromDate > q.toDate) return refusal('window_from_after_to', 'fromDate is after toDate', { from: q.fromDate, to: q.toDate });
    return { fromDate: q.fromDate, toDate: q.toDate };
  }
  const window = await resolveReportWindow(fastify, entityId, q.periodId, q.accountingDate);
  if ('error' in window) return window;
  return { fromDate: q.yearToDate ? window.yearStart : window.fromDate, toDate: window.toDate };
}

/** The balance sheet date: the given date, else the end of the given period, else today. */
export async function resolveAsOf(
  fastify: FastifyInstance,
  entityId: string,
  periodId: string | undefined,
  accountingDate: string | undefined
): Promise<{ asOf: string } | Refusal> {
  if (accountingDate || !periodId) return { asOf: accountingDate ?? businessToday() };
  const period = await fastify.pg.query(
    `SELECT p.end_date::text AS end_date FROM period p
     JOIN fiscal_calendar fc ON fc.id = p.fiscal_calendar_id
     WHERE p.id = $1 AND fc.legal_entity_id = $2`,
    [periodId, entityId]
  );
  if (period.rows.length === 0) return refusal('period_not_found', 'Period not found for this entity');
  return { asOf: period.rows[0].end_date };
}
