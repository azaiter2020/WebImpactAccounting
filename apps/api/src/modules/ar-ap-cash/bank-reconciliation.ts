import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type { PoolClient } from 'pg';
import { z } from 'zod';
import { decimal, isZeroDecimal, rateDecimal } from '../../utils/decimal.js';
import { Money } from '@impact-erp/domain';
import { requireAnyPermission, requirePermission } from '../../middleware/auth.js';
import { requireEntityContext } from '../../middleware/tenant-context.js';
import { parseRequest, isoDate } from '../../utils/request-validation.js';
import { lockIdempotencyKey } from '../../services/idempotency.js';
import { refusal } from '../../utils/refusal.js';
import { Refusal, createPostedJournal, documentRate } from './document-posting.js';
import { CashRefused, LineBookedOut, LineMatchedOut, MatchedSuggestedOut, StatementLinesOut, StatementListOut, StatementOut, StatementSavedOut } from './cash-schemas.js';
import { BankBookingsOut } from './cash-schemas.js';
import { dropAttachments } from '../attachments/routes.js';
import { CASH_JOURNAL_KINDS, CASH_JOURNALS, type CashJournalKind } from './cash-journals.js';

/**
 * Bank statements, entered for one cash or bank account, and each statement
 * line matched to what it shows: a receipt, payment, transfer, salary payment
 * or another of the kinds bookMovements lists. What is left
 * unmatched on either side is what the bank and the books disagree on. A
 * match is the same account and the same amount, signed (money in positive);
 * the dates may differ, as the bank clears later than the books record.
 * Registered inside arApCashRoutes, so its authentication hook applies.
 */

const day = isoDate;
const StatementSchema = z.object({
  cashAccountId: z.string().uuid(),
  statementDate: day,
  openingBalance: decimal(),
  closingBalance: decimal(),
  reference: z.string().trim().max(255).optional(),
  lines: z.array(z.object({
    date: day,
    description: z.string().trim().max(1000).optional(),
    reference: z.string().trim().max(255).optional(),
    /** Money in positive, money out negative, as the bank shows it. */
    amount: decimal().refine((v) => !isZeroDecimal(v), 'A statement line moves some money'),
  })).min(1).max(1000),
  importFormat: z.enum(['MANUAL', 'CSV', 'MT940', 'CAMT053', 'OFX']).default('MANUAL'),
  idempotencyKey: z.string().min(1).max(255),
});
const MatchSchema = z.object({ kind: z.enum(['receipt', 'payment', 'transfer', 'bank', 'refund', 'bounce', 'void_in', 'claim_out', 'advance_out', 'advance_in', ...CASH_JOURNAL_KINDS]), id: z.string().uuid() });
/** Booking a statement line the books did not have: against which income or expense account, at what rate (foreign currency). */
const BookSchema = z.object({
  accountId: z.string().uuid(),
  description: z.string().trim().max(1000).optional(),
  exchangeRate: rateDecimal().optional(),
  exchangeRateId: z.string().uuid().optional(),
});
const EntityParams = z.object({ entityId: z.string().uuid() });
const StatementParams = z.object({ entityId: z.string().uuid(), statementId: z.string().uuid() });
const LineParams = z.object({ entityId: z.string().uuid(), lineId: z.string().uuid() });

const dayOf = (v: unknown) => (v instanceof Date ? v.toISOString().slice(0, 10) : String(v).slice(0, 10));
const amount = (v: unknown) => Money.toString(Money.round(String(v)));

type Db = { query: (text: string, params?: unknown[]) => Promise<{ rows: unknown[] }> };
type BookRow = { kind: BookMovement['kind']; id: string; number: string; date: unknown; signed: string; party: string; reference: string | null; line_id: string | null };
type BookMovement = {
  kind: 'receipt' | 'payment' | 'transfer_in' | 'transfer_out' | 'bank_in' | 'bank_out' | 'refund_in' | 'refund_out' | 'bounce' | 'void_in' | 'claim_out' | 'advance_out' | 'advance_in' | CashJournalKind; id: string; number: string; date: string;
  amount: string; partyName: string; reference: string | null; matchedLineId: string | null;
};

/**
 * The account's receipts, payments and transfers, signed (money in positive),
 * with the statement line that matched each (null while unmatched). Only the one with
 * this id, when given: the account's whole history is not read to match one line.
 */
async function bookMovements(db: Db, entityId: string, cashAccountId: string, through: string | null, onlyId: string | null = null): Promise<BookMovement[]> {
  const rows = (await db.query(
    `SELECT * FROM (
       SELECT 'receipt' AS kind, d.id, d.receipt_number AS number, d.receipt_date AS date, d.amount AS signed, p.name AS party,
              d.reference, (SELECT b.id FROM bank_statement_line b WHERE b.matched_receipt_id = d.id) AS line_id
       FROM ar_receipt d JOIN customer p ON p.id = d.customer_id
       WHERE d.cash_account_id = $1 AND d.legal_entity_id = $2 AND d.status = 'POSTED'
       UNION ALL
       SELECT 'payment', d.id, d.payment_number, d.payment_date, -d.amount, p.name, d.reference,
              (SELECT b.id FROM bank_statement_line b WHERE b.matched_payment_id = d.id)
       FROM ap_payment d JOIN supplier p ON p.id = d.supplier_id
       WHERE d.cash_account_id = $1 AND d.legal_entity_id = $2 AND d.status = 'POSTED'
       UNION ALL
       SELECT CASE WHEN t.cash_account_id = $1 THEN 'transfer_out' ELSE 'transfer_in' END, t.id, t.transaction_number, t.transaction_date,
              CASE WHEN t.cash_account_id = $1 THEN -t.amount ELSE t.amount END, c.code || ' ' || c.name, t.reference,
              (SELECT b.id FROM bank_statement_line b WHERE b.matched_cash_transaction_id = t.id AND b.cash_account_id = $1)
       FROM cash_transaction t
       JOIN cash_account c ON c.id = CASE WHEN t.cash_account_id = $1 THEN t.counter_cash_account_id ELSE t.cash_account_id END
       WHERE (t.cash_account_id = $1 OR t.counter_cash_account_id = $1) AND t.legal_entity_id = $2 AND t.transaction_type = 'TRANSFER'
       UNION ALL
       SELECT CASE WHEN t.direction = 'IN' THEN 'bank_in' ELSE 'bank_out' END, t.id, t.transaction_number, t.transaction_date,
              CASE WHEN t.direction = 'IN' THEN t.amount ELSE -t.amount END, a.code || ' ' || a.name_en, t.reference,
              (SELECT b.id FROM bank_statement_line b WHERE b.matched_cash_transaction_id = t.id AND b.cash_account_id = $1)
       FROM cash_transaction t JOIN account a ON a.id = t.offset_account_id
       WHERE t.cash_account_id = $1 AND t.legal_entity_id = $2 AND t.transaction_type = 'BANK_ENTRY'
       UNION ALL
       SELECT CASE WHEN t.direction = 'IN' THEN 'refund_in' ELSE 'refund_out' END, t.id, t.transaction_number, t.transaction_date,
              CASE WHEN t.direction = 'IN' THEN t.amount ELSE -t.amount END,
              COALESCE((SELECT c.name FROM party_refund r JOIN customer c ON c.id = r.customer_id WHERE r.cash_transaction_id = t.id),
                       (SELECT s.name FROM party_refund r JOIN supplier s ON s.id = r.supplier_id WHERE r.cash_transaction_id = t.id)), t.reference,
              (SELECT b.id FROM bank_statement_line b WHERE b.matched_cash_transaction_id = t.id AND b.cash_account_id = $1)
       FROM cash_transaction t
       WHERE t.cash_account_id = $1 AND t.legal_entity_id = $2 AND t.transaction_type = 'REFUND'
       UNION ALL
       -- A customer's cheque that came back unpaid: money out on the day it bounced.
       SELECT 'bounce', t.id, t.transaction_number, t.transaction_date, -t.amount, p.name, t.reference,
              (SELECT b.id FROM bank_statement_line b WHERE b.matched_cash_transaction_id = t.id AND b.cash_account_id = $1)
       FROM cash_transaction t JOIN ar_receipt d ON d.bounce_transaction_id = t.id JOIN customer p ON p.id = d.customer_id
       WHERE t.cash_account_id = $1 AND t.legal_entity_id = $2 AND t.transaction_type = 'BOUNCE'
       UNION ALL
       -- A cheque the company issued and cancelled: the money back in on the day.
       SELECT 'void_in', t.id, t.transaction_number, t.transaction_date, t.amount, p.name, t.reference,
              (SELECT b.id FROM bank_statement_line b WHERE b.matched_cash_transaction_id = t.id AND b.cash_account_id = $1)
       FROM cash_transaction t JOIN ap_payment d ON d.bounce_transaction_id = t.id JOIN supplier p ON p.id = d.supplier_id
       WHERE t.cash_account_id = $1 AND t.legal_entity_id = $2 AND t.transaction_type = 'BOUNCE'
       UNION ALL
       -- An employee's expense claim paid back to them.
       SELECT 'claim_out', t.id, t.transaction_number, t.transaction_date, -t.amount, e.first_name || ' ' || e.last_name, t.reference,
              (SELECT b.id FROM bank_statement_line b WHERE b.matched_cash_transaction_id = t.id AND b.cash_account_id = $1)
       FROM cash_transaction t JOIN expense_claim c ON c.payment_transaction_id = t.id JOIN payroll_employee e ON e.id = c.employee_id
       WHERE t.cash_account_id = $1 AND t.legal_entity_id = $2 AND t.transaction_type = 'CLAIM_PAYMENT'
       UNION ALL
       -- An advance paid to an employee.
       SELECT 'advance_out', t.id, t.transaction_number, t.transaction_date, -t.amount, e.first_name || ' ' || e.last_name, t.reference,
              (SELECT b.id FROM bank_statement_line b WHERE b.matched_cash_transaction_id = t.id AND b.cash_account_id = $1)
       FROM cash_transaction t JOIN employee_advance d ON d.payment_transaction_id = t.id JOIN payroll_employee e ON e.id = d.employee_id
       WHERE t.cash_account_id = $1 AND t.legal_entity_id = $2 AND t.transaction_type = 'ADVANCE'
       UNION ALL
       -- Cash an employee handed back from an advance.
       SELECT 'advance_in', t.id, t.transaction_number, t.transaction_date, t.amount, e.first_name || ' ' || e.last_name, t.reference,
              (SELECT b.id FROM bank_statement_line b WHERE b.matched_cash_transaction_id = t.id AND b.cash_account_id = $1)
       FROM cash_transaction t JOIN employee_advance_return x ON x.cash_transaction_id = t.id
       JOIN employee_advance d ON d.id = x.advance_id JOIN payroll_employee e ON e.id = d.employee_id
       WHERE t.cash_account_id = $1 AND t.legal_entity_id = $2 AND t.transaction_type = 'ADVANCE_RETURN'
       UNION ALL
       -- Salaries, payroll deductions and contributions, assets bought or sold.
       SELECT kind, id, number, date, signed, party, reference, line_id FROM (${CASH_JOURNALS}) journals
     ) m
     WHERE ($3::date IS NULL OR date <= $3::date) AND ($4::uuid IS NULL OR id = $4::uuid)
     ORDER BY date, number`,
    [cashAccountId, entityId, through, onlyId]
  )).rows as BookRow[];
  return rows.map((r) => ({
    kind: r.kind, id: r.id, number: r.number, date: dayOf(r.date), amount: amount(r.signed), partyName: r.party,
    reference: r.reference ?? null, matchedLineId: r.line_id ?? null,
  }));
}

/** Where a statement line keeps what it is matched to. */
const matchColumn = (kind: BookMovement['kind']) => (kind === 'receipt' ? 'matched_receipt_id' : kind === 'payment' ? 'matched_payment_id'
  : (CASH_JOURNAL_KINDS as readonly string[]).includes(kind) ? 'matched_journal_id' : 'matched_cash_transaction_id');

/**
 * The balance of the cash account's ledger account at the end of a day, in the
 * account's currency: posted journal lines in that currency (debits positive).
 * Lines in another currency (revaluation in the base currency) do not move
 * what the bank holds and are left out. sharedWith counts the other cash
 * accounts on the same ledger account, whose movements are in this balance too.
 */
export async function ledgerBalance(db: Db, entityId: string, cashAccountId: string, through: string) {
  const row = (await db.query(
    `SELECT a.code, a.name_en,
            (SELECT COUNT(*) FROM cash_account o WHERE o.gl_account_id = c.gl_account_id AND o.id <> c.id AND o.legal_entity_id = c.legal_entity_id)::int AS shared,
            COALESCE((SELECT SUM(COALESCE(l.debit_txn, l.debit_func) - COALESCE(l.credit_txn, l.credit_func))
                      FROM journal_line l JOIN journal_header h ON h.id = l.journal_id
                      WHERE l.account_id = c.gl_account_id AND l.currency = c.currency AND h.legal_entity_id = c.legal_entity_id
                        AND h.posted_at IS NOT NULL AND h.accounting_date <= $3::date), 0) AS balance
     FROM cash_account c JOIN account a ON a.id = c.gl_account_id
     WHERE c.id = $1 AND c.legal_entity_id = $2`,
    [cashAccountId, entityId, through]
  )).rows[0] as { code: string; name_en: string; shared: number; balance: string } | undefined;
  if (!row) return null;
  return { accountCode: row.code, accountName: row.name_en, balance: amount(row.balance), sharedWith: row.shared };
}

/**
 * The reconciliation: the bank's closing balance, less what the bank shows and
 * the books do not, plus what the books hold and the bank does not yet, gives
 * the balance the books should show. Any difference from the ledger is not
 * explained by the matching: a wrong opening balance, a posting to the ledger
 * account outside receipts, payments and transfers, or a mistake.
 */
export function reconcile(closing: string, unmatchedLines: string, unmatchedBook: string, ledger: string) {
  const adjustedBank = Money.toString(Money.add(Money.sub(Money.round(closing), Money.round(unmatchedLines)), Money.round(unmatchedBook)));
  const difference = Money.toString(Money.sub(Money.round(ledger), Money.round(adjustedBank)));
  return { adjustedBank, difference, reconciled: Money.eq(difference, '0') };
}

export type BankAccountReconciliation = {
  /** The cash account, so a client can open its statements. */
  accountId: string;
  code: string; name: string; statementId: string | null; statementDate: string | null;
  unmatchedLines: number; difference: string | null; reconciled: boolean;
  /** Files attached to that statement (the bank's own copy, usually); 0 when there is no statement. */
  files: number;
};

/**
 * For the period close: each active bank account of the entity, with the latest
 * statement dated inside the period and whether that statement reconciles to
 * the ledger (no difference left). An account with no statement in the period
 * is not reconciled. Lines still unmatched are counted, not held against it:
 * the difference already says whether they are explained.
 */
export async function bankAccountsReconciled(db: Db, entityId: string, start: string, end: string): Promise<BankAccountReconciliation[]> {
  const accounts = (await db.query(
    `SELECT c.id, c.code, c.name, s.id AS statement_id, s.statement_date, s.closing_balance,
            (SELECT COUNT(*) FROM bank_statement_line l WHERE l.statement_id = s.id AND l.status <> 'MATCHED')::int AS open_lines,
            (SELECT COALESCE(SUM(l.amount), 0) FROM bank_statement_line l WHERE l.statement_id = s.id AND l.status <> 'MATCHED') AS open_sum,
            (SELECT COUNT(*) FROM attachment x WHERE x.owner_type = 'bank_statement' AND x.owner_id = s.id)::int AS files
     FROM cash_account c
     LEFT JOIN LATERAL (
       SELECT id, statement_date, closing_balance FROM bank_statement
       WHERE cash_account_id = c.id AND statement_date BETWEEN $2::date AND $3::date
       ORDER BY statement_date DESC, created_at DESC LIMIT 1
     ) s ON true
     WHERE c.legal_entity_id = $1 AND c.account_type = 'BANK' AND c.is_active
     ORDER BY c.code`,
    [entityId, start, end]
  )).rows as Array<{ id: string; code: string; name: string; statement_id: string | null; statement_date: unknown; closing_balance: string | null; open_lines: number; open_sum: string; files: number }>;
  const result: BankAccountReconciliation[] = [];
  for (const a of accounts) {
    if (!a.statement_id) {
      result.push({ accountId: a.id, code: a.code, name: a.name, statementId: null, statementDate: null, unmatchedLines: 0, difference: null, reconciled: false, files: 0 });
      continue;
    }
    const statementDate = dayOf(a.statement_date);
    const open = (await bookMovements(db, entityId, a.id, statementDate)).filter((m) => !m.matchedLineId);
    const ledger = await ledgerBalance(db, entityId, a.id, statementDate);
    const outcome = ledger
      ? reconcile(amount(a.closing_balance), amount(a.open_sum), Money.toString(Money.sum(open.map((m) => m.amount))), ledger.balance)
      : null;
    result.push({
      accountId: a.id, code: a.code, name: a.name, statementId: a.statement_id, statementDate, unmatchedLines: a.open_lines,
      difference: outcome?.difference ?? null, reconciled: outcome?.reconciled ?? false, files: a.files,
    });
  }
  return result;
}

/**
 * For each unmatched line, an unmatched book movement of the same signed
 * amount, the one closest in date, each offered to one line only. Only an
 * offer: the user matches.
 */
export function suggestMatches(
  lines: Array<{ id: string; date: string; amount: string; matched: boolean }>,
  book: Array<{ kind: string; id: string; date: string; amount: string; matchedLineId: string | null }>,
): Map<string, { kind: string; id: string }> {
  const offered = new Map<string, { kind: string; id: string }>();
  const taken = new Set<string>();
  const distance = (a: string, b: string) => Math.abs(Date.parse(a) - Date.parse(b));
  for (const line of lines) {
    if (line.matched) continue;
    const candidates = book
      .filter((m) => !m.matchedLineId && !taken.has(`${m.kind}:${m.id}`) && Money.eq(m.amount, line.amount))
      .sort((a, b) => distance(a.date, line.date) - distance(b.date, line.date) || a.date.localeCompare(b.date));
    const best = candidates[0];
    if (best) {
      taken.add(`${best.kind}:${best.id}`);
      offered.set(line.id, { kind: best.kind, id: best.id });
    }
  }
  return offered;
}

export async function bankReconciliationRoutes(fastify: FastifyInstance) {
  const guard = { preHandler: [requireEntityContext, requirePermission('accounting.reconcile')] };
  // Opening a statement: also those who may only look at it (auditors).
  const readGuard = { preHandler: [requireEntityContext, requireAnyPermission('accounting.reconcile', 'cash.statement.read')] };

  // Enter a statement: its lines must take the opening balance to the closing one.
  fastify.post('/entities/:entityId/bank-statements', { ...guard, schema: { body: StatementSchema, response: { 200: StatementSavedOut, 201: StatementSavedOut, ...CashRefused } } }, async (request: FastifyRequest, reply: FastifyReply) => {
    const { entityId } = parseRequest(EntityParams, request.params, 'params');
    const body = (request.body as z.output<typeof StatementSchema>);
    const movement = Money.sum(body.lines.map((l) => Money.round(l.amount)));
    const expected = Money.add(Money.round(body.openingBalance), movement);
    if (!Money.eq(expected, Money.round(body.closingBalance))) {
      return reply.code(400).send(refusal('statement_not_balanced',
        `The lines take the opening balance to ${Money.toString(expected)}, not to the closing balance ${Money.toString(Money.round(body.closingBalance))}`,
        { expected: Money.toString(expected), closing: Money.toString(Money.round(body.closingBalance)) }));
    }
    const late = body.lines.find((l) => l.date > body.statementDate);
    if (late) {
      return reply.code(400).send(refusal('statement_line_after_date', `A line is dated ${late.date}, after the statement date ${body.statementDate}`,
        { day: late.date, statementDate: body.statementDate }));
    }
    try {
      const result = await fastify.pg.transaction(async (client: PoolClient) => {
        await lockIdempotencyKey(client, 'bank_statement', entityId, body.idempotencyKey);
        const existing = (await client.query('SELECT id FROM bank_statement WHERE legal_entity_id = $1 AND idempotency_key = $2', [entityId, body.idempotencyKey])).rows[0];
        if (existing) return { status: 200, body: { id: existing.id } };
        const account = (await client.query('SELECT id, code FROM cash_account WHERE id = $1 AND legal_entity_id = $2', [body.cashAccountId, entityId])).rows[0];
        if (!account) throw new Refusal(404, refusal('cash_account_not_found', 'Cash account not found'));
        const statement = (await client.query(
          `INSERT INTO bank_statement (tenant_id, legal_entity_id, cash_account_id, statement_date, opening_balance, closing_balance,
             import_format, source_reference, created_by, idempotency_key)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) RETURNING id`,
          [request.tenantContext!.tenantId, entityId, account.id, body.statementDate, Money.toString(Money.round(body.openingBalance)),
            Money.toString(Money.round(body.closingBalance)), body.importFormat, body.reference || null, request.tenantContext!.userId, body.idempotencyKey]
        )).rows[0];
        for (const [index, line] of body.lines.entries()) {
          await client.query(
            `INSERT INTO bank_statement_line (statement_id, cash_account_id, line_number, transaction_date, description, reference, amount)
             VALUES ($1,$2,$3,$4,$5,$6,$7)`,
            [statement.id, account.id, index + 1, line.date, line.description || null, line.reference || null, Money.toString(Money.round(line.amount))]
          );
        }
        return { status: 201, body: { id: statement.id } };
      });
      return reply.code(result.status).send(result.body);
    } catch (error) {
      if (error instanceof Refusal) return reply.code(error.status).send(error.body);
      if ((error as { code?: string }).code === '23505') {
        return reply.code(409).send(refusal('statement_already_entered', `A statement of this account dated ${body.statementDate} with that reference is already entered`,
          { statementDate: body.statementDate }));
      }
      throw error;
    }
  });

  // The lines already entered on an account's statements between two days, so a
  // new statement can say which of its lines an earlier one already holds (bank
  // exports often overlap). Capped: it is a check, not a report.
  const statementLinesQuery = z.object({ cashAccountId: z.string().uuid(), from: day, to: day });
  fastify.get('/entities/:entityId/bank-statement-lines', { ...readGuard, schema: { querystring: statementLinesQuery, response: { 200: StatementLinesOut } } }, async (request: FastifyRequest) => {
    const { entityId } = parseRequest(EntityParams, request.params, 'params');
    const query = parseRequest(statementLinesQuery, request.query ?? {}, 'query');
    const rows = (await fastify.pg.query(
      `SELECT l.transaction_date, l.description, l.reference, l.amount, s.id AS statement_id, s.statement_date, s.source_reference
       FROM bank_statement_line l JOIN bank_statement s ON s.id = l.statement_id
       WHERE s.legal_entity_id = $1 AND l.cash_account_id = $2 AND l.transaction_date BETWEEN $3::date AND $4::date
       ORDER BY l.transaction_date, s.statement_date, l.line_number LIMIT 2000`,
      [entityId, query.cashAccountId, query.from, query.to]
    )).rows;
    return {
      lines: rows.map((r) => ({
        date: dayOf(r.transaction_date), description: r.description ?? null, reference: r.reference ?? null, amount: amount(r.amount),
        statement: { id: r.statement_id, statementDate: dayOf(r.statement_date), reference: r.source_reference ?? null },
      })),
    };
  });

  // How statement lines were booked before, newest first: the line's own words and
  // the income or expense account it went to, so a like line can be offered the same.
  fastify.get('/entities/:entityId/bank-bookings', { ...guard, schema: { response: { 200: BankBookingsOut } } }, async (request: FastifyRequest) => {
    const { entityId } = parseRequest(EntityParams, request.params, 'params');
    const rows = (await fastify.pg.query(
      `SELECT l.description, t.direction, t.offset_account_id, t.transaction_date
       FROM bank_statement_line l JOIN cash_transaction t ON t.id = l.matched_cash_transaction_id AND t.transaction_type = 'BANK_ENTRY'
       WHERE t.legal_entity_id = $1 AND l.description IS NOT NULL
       ORDER BY t.transaction_date DESC, t.created_at DESC LIMIT 500`,
      [entityId]
    )).rows;
    return {
      bookings: rows.map((r) => ({ description: r.description as string, direction: r.direction as 'IN' | 'OUT', accountId: r.offset_account_id as string, date: dayOf(r.transaction_date) })),
    };
  });

  // Statements, newest first, with how many of their lines are matched.
  const statementsQuery = z.object({ cashAccountId: z.string().uuid().optional() });
  fastify.get('/entities/:entityId/bank-statements', { ...readGuard, schema: { querystring: statementsQuery, response: { 200: StatementListOut } } }, async (request: FastifyRequest) => {
    const { entityId } = parseRequest(EntityParams, request.params, 'params');
    const { cashAccountId } = parseRequest(statementsQuery, request.query ?? {}, 'query');
    const rows = (await fastify.pg.query(
      `SELECT s.id, s.statement_date, s.opening_balance, s.closing_balance, s.source_reference, s.created_at,
              c.id AS account_id, c.code, c.name, c.currency,
              (SELECT COUNT(*) FROM bank_statement_line l WHERE l.statement_id = s.id)::int AS line_count,
              (SELECT COUNT(*) FROM bank_statement_line l WHERE l.statement_id = s.id AND l.status = 'MATCHED')::int AS matched_count
       FROM bank_statement s JOIN cash_account c ON c.id = s.cash_account_id
       WHERE s.legal_entity_id = $1 AND ($2::uuid IS NULL OR s.cash_account_id = $2)
       ORDER BY s.statement_date DESC, s.created_at DESC LIMIT 100`,
      [entityId, cashAccountId ?? null]
    )).rows;
    return {
      statements: rows.map((r) => ({
        id: r.id, statementDate: dayOf(r.statement_date), openingBalance: amount(r.opening_balance), closingBalance: amount(r.closing_balance),
        reference: r.source_reference ?? null, lineCount: r.line_count, matchedCount: r.matched_count,
        cashAccount: { id: r.account_id, code: r.code, name: r.name, currency: String(r.currency).trim() },
        createdAt: new Date(r.created_at).toISOString(),
      })),
    };
  });

  // One statement: its lines with their matches, what the books hold that no line
  // matches (up to the statement date), and a suggested match for each open line.
  fastify.get('/entities/:entityId/bank-statements/:statementId', { ...readGuard, schema: { response: { 200: StatementOut, ...CashRefused } } }, async (request: FastifyRequest, reply: FastifyReply) => {
    const { entityId, statementId } = parseRequest(StatementParams, request.params, 'params');
    const statement = (await fastify.pg.query(
      `SELECT s.*, c.code, c.name, c.currency FROM bank_statement s JOIN cash_account c ON c.id = s.cash_account_id
       WHERE s.id = $1 AND s.legal_entity_id = $2`,
      [statementId, entityId]
    )).rows[0];
    if (!statement) return reply.code(404).send(refusal('statement_not_found', 'Bank statement not found'));
    const book = await bookMovements(fastify.pg, entityId, statement.cash_account_id, null);
    const byLine = new Map(book.filter((m) => m.matchedLineId).map((m) => [m.matchedLineId!, m]));
    const lines = (await fastify.pg.query(
      `SELECT id, line_number, transaction_date, description, reference, amount, status FROM bank_statement_line
       WHERE statement_id = $1 ORDER BY line_number`,
      [statementId]
    )).rows.map((l) => ({
      id: l.id as string, lineNumber: l.line_number as number, date: dayOf(l.transaction_date), description: l.description ?? null,
      reference: l.reference ?? null, amount: amount(l.amount), status: l.status as string,
    }));
    const statementDate = dayOf(statement.statement_date);
    const open = book.filter((m) => !m.matchedLineId && m.date <= statementDate);
    const suggestions = suggestMatches(lines.map((l) => ({ ...l, matched: l.status === 'MATCHED' })), open);
    const describe = (m: BookMovement) => ({ kind: m.kind, id: m.id, number: m.number, date: m.date, amount: m.amount, partyName: m.partyName, reference: m.reference });
    const unmatchedLines = lines.filter((l) => l.status !== 'MATCHED');
    const totals = {
      unmatchedLines: Money.toString(Money.sum(unmatchedLines.map((l) => l.amount))),
      unmatchedBook: Money.toString(Money.sum(open.map((m) => m.amount))),
    };
    const ledger = await ledgerBalance(fastify.pg, entityId, statement.cash_account_id, statementDate);
    const closingBalance = amount(statement.closing_balance);
    // The statement before this one on the account: this one should open where it closed.
    const before = (await fastify.pg.query(
      `SELECT id, statement_date, source_reference, closing_balance FROM bank_statement
       WHERE cash_account_id = $1 AND legal_entity_id = $2 AND id <> $3
         AND (statement_date < $4::date OR (statement_date = $4::date AND created_at < $5))
       ORDER BY statement_date DESC, created_at DESC LIMIT 1`,
      [statement.cash_account_id, entityId, statement.id, statementDate, statement.created_at]
    )).rows[0];
    const previous = before
      ? { id: before.id as string, statementDate: dayOf(before.statement_date), reference: (before.source_reference ?? null) as string | null, closingBalance: amount(before.closing_balance) }
      : null;
    return {
      id: statement.id,
      cashAccount: { id: statement.cash_account_id, code: statement.code, name: statement.name, currency: String(statement.currency).trim() },
      statementDate,
      openingBalance: amount(statement.opening_balance),
      closingBalance,
      reference: statement.source_reference ?? null,
      previous,
      openingDiffers: previous !== null && !Money.eq(previous.closingBalance, amount(statement.opening_balance)),
      lines: lines.map((l) => {
        const matched = byLine.get(l.id);
        const offer = suggestions.get(l.id);
        const offered = offer ? open.find((m) => m.kind === offer.kind && m.id === offer.id) : undefined;
        return { ...l, match: matched ? describe(matched) : null, suggestion: offered ? describe(offered) : null };
      }),
      unmatchedBook: open.map(describe),
      totals,
      ledger,
      reconciliation: ledger ? reconcile(closingBalance, totals.unmatchedLines, totals.unmatchedBook, ledger.balance) : null,
    };
  });

  // Match one statement line to the receipt, payment or transfer it shows.
  fastify.post('/entities/:entityId/bank-statement-lines/:lineId/match', { ...guard, schema: { body: MatchSchema, response: { 200: LineMatchedOut, ...CashRefused } } }, async (request: FastifyRequest, reply: FastifyReply) => {
    const { entityId, lineId } = parseRequest(LineParams, request.params, 'params');
    const body = (request.body as z.output<typeof MatchSchema>);
    try {
      const outcome = await fastify.pg.transaction(async (client: PoolClient) => {
        const line = (await client.query(
          `SELECT l.id, l.line_number, l.amount, l.status, l.cash_account_id FROM bank_statement_line l JOIN bank_statement s ON s.id = l.statement_id
           WHERE l.id = $1 AND s.legal_entity_id = $2 FOR UPDATE OF l`,
          [lineId, entityId]
        )).rows[0];
        if (!line) throw new Refusal(404, refusal('statement_line_not_found', 'Statement line not found'));
        if (line.status === 'MATCHED') throw new Refusal(409, refusal('statement_line_matched', `Line ${line.line_number} is already matched`, { line: line.line_number }));
        const book = await bookMovements(client, entityId, line.cash_account_id, null, body.id);
        const movement = book.find((m) => m.id === body.id
          && (body.kind === 'transfer' || body.kind === 'bank' || body.kind === 'refund' ? m.kind.startsWith(body.kind) : m.kind === body.kind));
        if (!movement) throw new Refusal(404, refusal('book_entry_not_found', 'No such entry on this account'));
        if (movement.matchedLineId) throw new Refusal(409, refusal('book_entry_matched', `${movement.number} is already matched to a statement line`, { number: movement.number }));
        if (!Money.eq(movement.amount, line.amount)) {
          throw new Refusal(400, refusal('match_amount_differs', `Line ${line.line_number} is ${amount(line.amount)} and ${movement.number} is ${movement.amount}`,
            { line: line.line_number, lineAmount: amount(line.amount), number: movement.number, amount: movement.amount }));
        }
        await client.query(
          `UPDATE bank_statement_line SET ${matchColumn(movement.kind)} = $2, status = 'MATCHED', matched_by = $3, matched_at = now() WHERE id = $1`,
          [lineId, body.id, request.tenantContext!.userId]
        );
        return { id: lineId, status: 'MATCHED', match: { kind: movement.kind, id: movement.id, number: movement.number } };
      });
      return reply.send(outcome);
    } catch (error) {
      if (error instanceof Refusal) return reply.code(error.status).send(error.body);
      if ((error as { code?: string }).code === '23505') {
        return reply.code(409).send(refusal('book_entry_matched', 'That entry was just matched to another statement line', { number: '' }));
      }
      throw error;
    }
  });

  // Take every suggestion on a statement at once: the same offers the statement shows
  // (equal signed amount, closest date, each entry once), worked out again under lock.
  fastify.post('/entities/:entityId/bank-statements/:statementId/match-suggested', { ...guard, schema: { response: { 200: MatchedSuggestedOut, ...CashRefused } } }, async (request: FastifyRequest, reply: FastifyReply) => {
    const { entityId, statementId } = parseRequest(StatementParams, request.params, 'params');
    try {
      const outcome = await fastify.pg.transaction(async (client: PoolClient) => {
        const statement = (await client.query(
          'SELECT id, cash_account_id, statement_date FROM bank_statement WHERE id = $1 AND legal_entity_id = $2 FOR UPDATE',
          [statementId, entityId]
        )).rows[0];
        if (!statement) throw new Refusal(404, refusal('statement_not_found', 'Bank statement not found'));
        const lines = (await client.query(
          `SELECT id, line_number, transaction_date, amount, status FROM bank_statement_line WHERE statement_id = $1 ORDER BY line_number FOR UPDATE`,
          [statementId]
        )).rows.map((l) => ({ id: l.id as string, lineNumber: l.line_number as number, date: dayOf(l.transaction_date), amount: amount(l.amount), matched: l.status === 'MATCHED' }));
        const statementDate = dayOf(statement.statement_date);
        const open = (await bookMovements(client, entityId, statement.cash_account_id, statementDate)).filter((m) => !m.matchedLineId);
        const offers = suggestMatches(lines, open);
        const matched: Array<{ line: number; number: string }> = [];
        for (const line of lines) {
          const offer = offers.get(line.id);
          const movement = offer ? open.find((m) => m.kind === offer.kind && m.id === offer.id) : undefined;
          if (!movement) continue;
          await client.query(
            `UPDATE bank_statement_line SET ${matchColumn(movement.kind)} = $2, status = 'MATCHED', matched_by = $3, matched_at = now() WHERE id = $1`,
            [line.id, movement.id, request.tenantContext!.userId]
          );
          matched.push({ line: line.lineNumber, number: movement.number });
        }
        return { matched: matched.length, lines: matched };
      });
      return reply.send(outcome);
    } catch (error) {
      if (error instanceof Refusal) return reply.code(error.status).send(error.body);
      if ((error as { code?: string }).code === '23505') {
        return reply.code(409).send(refusal('book_entry_matched', 'An entry was just matched to another statement line; try again', { number: '' }));
      }
      throw error;
    }
  });

  // Book a line the books did not have (bank charges, interest): money in or out of the
  // account against an income or expense account, posted at once and matched to the line.
  fastify.post('/entities/:entityId/bank-statement-lines/:lineId/book', {
    schema: { body: BookSchema, response: { 201: LineBookedOut, ...CashRefused } },
    preHandler: [requireEntityContext, requirePermission('accounting.reconcile'), requirePermission('cash.entry.create')],
  }, async (request: FastifyRequest, reply: FastifyReply) => {
    const { entityId, lineId } = parseRequest(LineParams, request.params, 'params');
    const body = (request.body as z.output<typeof BookSchema>);
    try {
      const outcome = await fastify.pg.transaction(async (client: PoolClient) => {
        const line = (await client.query(
          `SELECT l.id, l.line_number, l.transaction_date, l.description, l.reference, l.amount, l.status, l.cash_account_id,
                  c.code AS cash_code, c.currency, c.gl_account_id, c.is_active
           FROM bank_statement_line l JOIN bank_statement s ON s.id = l.statement_id JOIN cash_account c ON c.id = l.cash_account_id
           WHERE l.id = $1 AND s.legal_entity_id = $2 FOR UPDATE OF l`,
          [lineId, entityId]
        )).rows[0];
        if (!line) throw new Refusal(404, refusal('statement_line_not_found', 'Statement line not found'));
        if (line.status === 'MATCHED') throw new Refusal(409, refusal('statement_line_matched', `Line ${line.line_number} is already matched`, { line: line.line_number }));
        if (!line.is_active) throw new Refusal(400, refusal('cash_account_inactive', `Cash account ${line.cash_code} is retired`, { account: line.cash_code }));
        const offset = (await client.query(
          `SELECT a.id, a.code, a.account_type, a.is_active, a.blocked_for_posting FROM account a
           JOIN chart_of_accounts c ON c.id = a.chart_of_accounts_id WHERE a.id = $1 AND c.legal_entity_id = $2`,
          [body.accountId, entityId]
        )).rows[0];
        if (!offset) throw new Refusal(404, refusal('bank_entry_account_not_found', 'No such account in this company'));
        if (!['EXPENSE', 'REVENUE'].includes(offset.account_type)) {
          throw new Refusal(400, refusal('bank_entry_account_type', `Account ${offset.code} is not an income or expense account: bank charges and interest go to one`,
            { account: offset.code }));
        }
        if (!offset.is_active || offset.blocked_for_posting) {
          throw new Refusal(400, refusal('bank_entry_account_closed', `Account ${offset.code} takes no postings`, { account: offset.code }));
        }
        const date = dayOf(line.transaction_date);
        const currency = String(line.currency).trim();
        const rate = await documentRate(fastify, entityId, currency, date, body, true);
        const signedAmount = Money.round(String(line.amount));
        const incoming = Money.isPositive(signedAmount);
        const value = Money.toString(Money.abs(signedAmount));
        const func = Money.toString(Money.round(Money.mul(value, rate.rate!)));
        const number = `BNK-${String(lineId).slice(0, 8).toUpperCase()}`;
        const description = body.description || line.description || null;
        const entry = (await client.query(
          `INSERT INTO cash_transaction (
             tenant_id, legal_entity_id, cash_account_id, transaction_number, transaction_date, transaction_type, direction, offset_account_id,
             amount, currency, exchange_rate, exchange_rate_id, description, reference, status, idempotency_key, created_by
           ) VALUES ($1,$2,$3,$4,$5,'BANK_ENTRY',$6,$7,$8,$9,$10,$11,$12,$13,'POSTED',$14,$15) RETURNING id`,
          [request.tenantContext!.tenantId, entityId, line.cash_account_id, number, date, incoming ? 'IN' : 'OUT', offset.id,
            value, currency, rate.rate, rate.rateId, description, line.reference ?? null, `bank-line:${lineId}`, request.tenantContext!.userId]
        )).rows[0];
        const journal = await createPostedJournal(fastify, request, {
          entityId,
          accountingDate: date,
          transactionCurrency: currency,
          exchangeRate: rate.rate!,
          description: `Bank ${incoming ? 'receipt' : 'charge'} ${number}${description ? `: ${description}` : ''}`,
          idempotencyKey: `bank-entry-post:${entry.id}`,
          source: 'BANK_ENTRY',
          documentReference: { bankEntryId: entry.id, transactionNumber: number, statementLineId: lineId },
          lines: [
            { accountId: incoming ? line.gl_account_id : offset.id, side: 'debit', txn: value, func },
            { accountId: incoming ? offset.id : line.gl_account_id, side: 'credit', txn: value, func },
          ],
        });
        await client.query('UPDATE cash_transaction SET journal_id = $1 WHERE id = $2', [journal.id, entry.id]);
        await client.query(
          `UPDATE bank_statement_line SET matched_cash_transaction_id = $2, status = 'MATCHED', matched_by = $3, matched_at = now() WHERE id = $1`,
          [lineId, entry.id, request.tenantContext!.userId]
        );
        return { id: entry.id, number, journalId: journal.id, exchangeRate: rate.rate };
      });
      return reply.code(201).send(outcome);
    } catch (error) {
      if (error instanceof Refusal) return reply.code(error.status).send(error.body);
      throw error;
    }
  });

  // Undo a match.
  fastify.delete('/entities/:entityId/bank-statement-lines/:lineId/match', { ...guard, schema: { response: { 200: LineMatchedOut, ...CashRefused } } }, async (request: FastifyRequest, reply: FastifyReply) => {
    const { entityId, lineId } = parseRequest(LineParams, request.params, 'params');
    const booked = (await fastify.pg.query(
      `SELECT t.transaction_number FROM bank_statement_line l JOIN cash_transaction t ON t.id = l.matched_cash_transaction_id
       JOIN bank_statement s ON s.id = l.statement_id
       WHERE l.id = $1 AND s.legal_entity_id = $2 AND t.transaction_type = 'BANK_ENTRY' AND t.idempotency_key = 'bank-line:' || l.id::text`,
      [lineId, entityId]
    )).rows[0];
    if (booked) {
      return reply.code(409).send(refusal('bank_entry_from_line', `${booked.transaction_number} was booked from this line: it stays matched to it`,
        { number: booked.transaction_number }));
    }
    const updated = (await fastify.pg.query(
      `UPDATE bank_statement_line l SET matched_receipt_id = NULL, matched_payment_id = NULL, matched_cash_transaction_id = NULL, matched_journal_id = NULL,
              status = 'UNMATCHED', matched_by = NULL, matched_at = NULL
       FROM bank_statement s WHERE s.id = l.statement_id AND l.id = $1 AND s.legal_entity_id = $2 RETURNING l.id`,
      [lineId, entityId]
    )).rows[0];
    if (!updated) return reply.code(404).send(refusal('statement_line_not_found', 'Statement line not found'));
    return { id: lineId, status: 'UNMATCHED' };
  });

  // Remove a statement entered by mistake, while none of its lines is matched; its attached files go with it.
  fastify.delete('/entities/:entityId/bank-statements/:statementId', guard, async (request: FastifyRequest, reply: FastifyReply) => {
    const { entityId, statementId } = parseRequest(StatementParams, request.params, 'params');
    const outcome = await fastify.pg.transaction(async (client: PoolClient) => {
      const found = (await client.query('SELECT id FROM bank_statement WHERE id = $1 AND legal_entity_id = $2 FOR UPDATE', [statementId, entityId])).rows[0];
      if (!found) return { status: 404, body: refusal('statement_not_found', 'Bank statement not found') };
      const matched = (await client.query(`SELECT COUNT(*)::int AS n FROM bank_statement_line WHERE statement_id = $1 AND status = 'MATCHED'`, [statementId])).rows[0].n;
      if (matched > 0) {
        return { status: 409, body: refusal('statement_has_matches', `${matched} of its lines are matched: undo those matches first`, { matched }) };
      }
      await client.query('DELETE FROM bank_statement WHERE id = $1', [statementId]);
      return { status: 204, body: null, removeFiles: await dropAttachments(client, 'bank_statement', statementId) };
    });
    if ('removeFiles' in outcome) await outcome.removeFiles();
    return outcome.status === 204 ? reply.code(204).send() : reply.code(outcome.status).send(outcome.body);
  });
}
