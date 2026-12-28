import type { FastifyInstance } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { Money } from '@impact-erp/domain';
import { requirePermission } from '../../middleware/auth.js';
import { requireEntityContext } from '../../middleware/tenant-context.js';
import { RefusalSchema, refusal, refusalOf } from '../../utils/refusal.js';
import { DimensionFilterShape, dimensionConditions, dimensionFilter, dimensionFilterProblem } from './dimension-filter.js';
import { buildTrialBalance, type TrialBalanceRow } from './trial-balance.js';
import { resolveReportWindow } from './report-windows.js';
import { isoDate } from '../../utils/request-validation.js';

/**
 * The general ledger: every account's posted lines in the trial balance's
 * window, each account opening at its trial balance opening balance and
 * closing at its closing balance, with a running balance on every line.
 *
 * The same ledger as the trial balance (posted journals, which stay posted when
 * later reversed), the same window, the same dimension filter. Narrowed to a
 * range of account codes when asked. A ledger too long to send in one reply is
 * refused with its size, so the reader can ask for fewer accounts or a shorter
 * window rather than get a cut-off listing that looks complete.
 */
export const GENERAL_LEDGER_MAX_LINES = 20_000;

const dateSchema = isoDate;
const accountCode = z.string().trim().min(1).max(50);

const QuerySchema = z.object({
  ...DimensionFilterShape,
  periodId: z.string().uuid().optional(),
  accountingDate: dateSchema.optional(),
  currency: z.string().length(3).optional(),
  fromAccount: accountCode.optional(),
  toAccount: accountCode.optional(),
});

const DebitCreditSchema = z.object({ debit: z.string(), credit: z.string() });

const LineSchema = z.object({
  journalId: z.string().uuid(),
  journalNumber: z.string(),
  journalStatus: z.string(),
  source: z.string(),
  accountingDate: z.string(),
  journalDescription: z.string().nullable(),
  lineNumber: z.number(),
  description: z.string().nullable(),
  transactionCurrency: z.string(),
  debit: z.string(),
  credit: z.string(),
  /** The account's opening plus every line up to this one, as debit minus credit. */
  runningBalance: z.string(),
});

const GeneralLedgerSchema = z.object({
  reportDate: z.string(),
  fromDate: z.string(),
  toDate: z.string(),
  currency: z.string(),
  fromAccount: z.string().nullable(),
  toAccount: z.string().nullable(),
  accounts: z.array(z.object({
    accountId: z.string().uuid(),
    accountCode: z.string(),
    accountNameEn: z.string(),
    accountNameAr: z.string(),
    accountType: z.string(),
    opening: DebitCreditSchema,
    period: DebitCreditSchema,
    closing: DebitCreditSchema,
    lines: z.array(LineSchema),
  })),
  totals: z.object({ opening: DebitCreditSchema, period: DebitCreditSchema, closing: DebitCreditSchema }),
  lineCount: z.number(),
});

type LineRow = {
  account_id: string; journal_id: string; journal_number: string; status: string; source: string; accounting_date: string;
  journal_description: string | null; line_number: number; description: string | null; currency: string;
  debit: string; credit: string; running: string;
};

export async function generalLedgerRoutes(app: FastifyInstance) {
  const fastify = app.withTypeProvider<ZodTypeProvider>();

  fastify.get('/entities/:entityId/reports/general-ledger', {
    schema: {
      params: z.object({ entityId: z.string().uuid() }),
      querystring: QuerySchema,
      response: { 200: GeneralLedgerSchema, 400: RefusalSchema, 422: RefusalSchema },
      tags: ['Reporting'],
      security: [{ bearerAuth: [] }],
    },
    preHandler: [requireEntityContext, requirePermission('accounting.report.view')],
  }, async (request, reply) => {
    const { entityId } = request.params;
    const { periodId, accountingDate, currency, fromAccount, toAccount } = request.query;

    const entity = await fastify.pg.query('SELECT base_currency FROM legal_entity WHERE id = $1', [entityId]);
    const baseCurrency = entity.rows[0].base_currency as string;
    if (currency && currency !== baseCurrency) {
      return reply.code(400).send(refusal('trial_balance_functional_currency',
        `The general ledger is only available in the entity's functional currency (${baseCurrency})`, { currency: baseCurrency }));
    }
    if (fromAccount && toAccount && fromAccount > toAccount) {
      return reply.code(400).send(refusal('account_range_reversed',
        `The account range starts after it ends (${fromAccount} to ${toAccount})`, { from: fromAccount, to: toAccount }));
    }

    const window = await resolveReportWindow(fastify, entityId, periodId, accountingDate);
    if ('error' in window) return reply.code(400).send(refusalOf(window));
    const { fromDate, toDate } = window;

    const filter = dimensionFilter(request.query);
    const filterProblem = await dimensionFilterProblem(fastify.pg, entityId, filter);
    if (filterProblem) return reply.code(400).send(filterProblem);

    // $1 entity, $2 from, $3 to, $4/$5 account range (null = open), then the dimensions.
    const params: unknown[] = [entityId, fromDate, toDate, fromAccount ?? null, toAccount ?? null];
    const tagged = dimensionConditions(filter, params);
    const inRange = `($4::text IS NULL OR a.code >= $4) AND ($5::text IS NULL OR a.code <= $5)`;
    // Every journal that reached the ledger, as the trial balance counts it.
    const ledger = `FROM journal_line jl
       JOIN journal_header jh ON jh.id = jl.journal_id
       JOIN account a ON a.id = jl.account_id
       WHERE jh.legal_entity_id = $1 AND jh.posted_at IS NOT NULL AND ${inRange}${tagged}`;

    const count = (await fastify.pg.query(
      `SELECT COUNT(*)::int AS n ${ledger} AND jh.accounting_date BETWEEN $2::date AND $3::date`, params
    )).rows[0].n as number;
    if (count > GENERAL_LEDGER_MAX_LINES) {
      return reply.code(422).send(refusal('general_ledger_too_large',
        `The general ledger has ${count} lines, more than ${GENERAL_LEDGER_MAX_LINES} in one report; choose a range of accounts or an earlier date`,
        { count, max: GENERAL_LEDGER_MAX_LINES }));
    }

    const summary = await fastify.pg.query(
      `SELECT a.id AS account_id, a.code AS account_code, a.name_en AS account_name_en,
              a.name_ar AS account_name_ar, a.account_type,
              COALESCE(SUM(l.debit_func) FILTER (WHERE l.accounting_date < $2::date), 0)::text AS before_debit,
              COALESCE(SUM(l.credit_func) FILTER (WHERE l.accounting_date < $2::date), 0)::text AS before_credit,
              COALESCE(SUM(l.debit_func) FILTER (WHERE l.accounting_date >= $2::date), 0)::text AS period_debit,
              COALESCE(SUM(l.credit_func) FILTER (WHERE l.accounting_date >= $2::date), 0)::text AS period_credit
       FROM account a
       JOIN chart_of_accounts coa ON coa.id = a.chart_of_accounts_id
       LEFT JOIN (
         SELECT jl.account_id, jl.debit_func, jl.credit_func, jh.accounting_date
         FROM journal_line jl
         JOIN journal_header jh ON jh.id = jl.journal_id
         WHERE jh.legal_entity_id = $1 AND jh.posted_at IS NOT NULL AND jh.accounting_date <= $3::date${tagged}
       ) l ON l.account_id = a.id
       WHERE coa.legal_entity_id = $1 AND ${inRange}
       GROUP BY a.id, a.code, a.name_en, a.name_ar, a.account_type
       ORDER BY a.code`,
      params
    );
    const tb = buildTrialBalance(summary.rows as TrialBalanceRow[]);

    // The running sum restarts with each account; its opening is added below.
    const lines = (await fastify.pg.query(
      `SELECT jl.account_id, jh.id AS journal_id, jh.journal_number, jh.status, jh.source, jh.accounting_date::text AS accounting_date,
              jh.description AS journal_description, jl.line_number, jl.description, jl.currency,
              jl.debit_func::text AS debit, jl.credit_func::text AS credit,
              SUM(jl.debit_func - jl.credit_func) OVER (
                PARTITION BY jl.account_id
                ORDER BY jh.accounting_date, jh.posted_at, jh.journal_number, jl.line_number, jl.id
                ROWS UNBOUNDED PRECEDING
              )::text AS running
       ${ledger} AND jh.accounting_date BETWEEN $2::date AND $3::date
       ORDER BY a.code, jh.accounting_date, jh.posted_at, jh.journal_number, jl.line_number, jl.id`,
      params
    )).rows as LineRow[];
    const byAccount = new Map<string, LineRow[]>();
    for (const l of lines) {
      const list = byAccount.get(l.account_id);
      if (list) list.push(l);
      else byAccount.set(l.account_id, [l]);
    }

    const n = (m: Parameters<typeof Money.toString>[0]) => Money.toString(m);
    const pair = (debit: Money, credit: Money) => ({ debit: n(debit), credit: n(credit) });
    return reply.send({
      reportDate: toDate,
      fromDate,
      toDate,
      currency: baseCurrency,
      fromAccount: fromAccount ?? null,
      toAccount: toAccount ?? null,
      accounts: tb.accounts.map((a) => {
        const openingNet = Money.sub(a.openingDebit, a.openingCredit);
        return {
          accountId: a.accountId,
          accountCode: a.accountCode,
          accountNameEn: a.accountNameEn,
          accountNameAr: a.accountNameAr,
          accountType: a.accountType,
          opening: pair(a.openingDebit, a.openingCredit),
          period: pair(a.periodDebit, a.periodCredit),
          closing: pair(a.closingDebit, a.closingCredit),
          lines: (byAccount.get(a.accountId) ?? []).map((l) => ({
            journalId: l.journal_id,
            journalNumber: l.journal_number,
            journalStatus: l.status,
            source: l.source,
            accountingDate: l.accounting_date,
            journalDescription: l.journal_description,
            lineNumber: l.line_number,
            description: l.description,
            transactionCurrency: l.currency,
            debit: n(Money.of(l.debit)),
            credit: n(Money.of(l.credit)),
            runningBalance: n(Money.add(openingNet, l.running)),
          })),
        };
      }),
      totals: {
        opening: pair(tb.totals.totalOpeningDebit, tb.totals.totalOpeningCredit),
        period: pair(tb.totals.totalPeriodDebit, tb.totals.totalPeriodCredit),
        closing: pair(tb.totals.totalClosingDebit, tb.totals.totalClosingCredit),
      },
      lineCount: count,
    });
  });
}
