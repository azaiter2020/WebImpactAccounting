/**
 * Journal reversals written to the ledger: the reversal journal itself (by hand through the reverse
 * route, as a DRAFT that is approved and posted like any other), marking the original REVERSED once
 * posted reversals cover it, and accruals that undo themselves (migration 20261224090000).
 *
 * A manual journal may name `reverse_on`, the day its full reversal is posted. Once the journal is
 * posted and that day has come, the system posts the reversal on it: the original was approved by
 * someone other than its preparer, and the reversal only undoes it, line for line. It waits while
 * that day's period is missing or not open, keeping why in `auto_reversal_problem` and telling the
 * preparer; it is tried again each night (and when the original is posted).
 */
import { randomUUID } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import type { QueryResult } from 'pg';
import { buildReversalLines, isFullyReversed, type ReversalLine } from './reversal.js';
import { notify, withdraw } from '../notifications/notify.js';
import { refusal, type Refusal } from '../../utils/refusal.js';
import { SYSTEM_ACTOR_ID } from '../assets-tax-payroll-projects/depreciation.js';

type Client = { query: (sql: string, params?: unknown[]) => Promise<QueryResult> };

/**
 * After reversal `reversalId` of journal `originalId` posts: if posted
 * reversals now cover every line of the original in full, mark the original
 * REVERSED, naming this reversal and its reason. Otherwise the original stays
 * POSTED, partly reversed.
 */
export async function completeReversal(client: Client, originalId: string, reversalId: string, userId: string): Promise<void> {
  await client.query('SELECT id FROM journal_header WHERE id = $1 FOR UPDATE', [originalId]);
  const lines = await client.query('SELECT id, debit_func, credit_func FROM journal_line WHERE journal_id = $1', [originalId]);
  const posted = await client.query(
    `SELECT l.source_line_reference AS line_id, SUM(l.debit_func + l.credit_func)::text AS amount
     FROM journal_line l
     JOIN journal_header r ON r.id = l.journal_id
     WHERE r.reverses_journal_id = $1 AND r.status = 'POSTED'
     GROUP BY l.source_line_reference`,
    [originalId]
  );
  const postedReversed = new Map<string, string>(posted.rows.map((r) => [r.line_id, r.amount]));
  if (!isFullyReversed(lines.rows, postedReversed)) return;

  await client.query(
    `UPDATE journal_header o
     SET status = 'REVERSED', reversed_by = $1, reversed_at = NOW(), reversal_journal_id = $2,
         reversal_reason = (SELECT reversal_reason FROM journal_header WHERE id = $2)
     WHERE o.id = $3 AND o.status = 'POSTED'`,
    [userId, reversalId, originalId]
  );
}

/** What other reversals of `originalId` already take, per original line (rejected and cancelled ones release theirs). */
export async function alreadyReversed(client: Client, originalId: string): Promise<Map<string, string>> {
  const taken = await client.query(
    `SELECT l.source_line_reference AS line_id, SUM(l.debit_func + l.credit_func)::text AS amount
     FROM journal_line l
     JOIN journal_header r ON r.id = l.journal_id
     WHERE r.reverses_journal_id = $1 AND r.status NOT IN ('REJECTED', 'CANCELLED')
     GROUP BY l.source_line_reference`,
    [originalId]
  );
  return new Map(taken.rows.map((r: { line_id: string; amount: string }) => [r.line_id, r.amount]));
}

/** The original journal's header columns a reversal copies. */
export type ReversedHeader = {
  id: string; tenant_id: string; legal_entity_id: string; journal_number: string; transaction_currency: string;
  exchange_rate: string; functional_currency: string; posting_rule_version: string | null;
};

/**
 * Inserts reversal journal REV-<number> (-2, -3… for later ones) of `original` on `date`: a DRAFT
 * prepared by `userId`, or POSTED by the system for an automatic one. The caller holds the lock on
 * the original and has built the lines.
 */
export async function insertReversal(client: Client, original: ReversedHeader, input: {
  date: string; periodId: string; reason: string; description: string; userId: string; lines: ReversalLine[];
  posted?: boolean; idempotencyKey?: string;
}): Promise<{ id: string; journal_number: string; status: string; accounting_date: string }> {
  const previous = await client.query('SELECT count(*)::int AS n FROM journal_header WHERE reverses_journal_id = $1', [original.id]);
  const n = previous.rows[0].n as number;
  const number = `REV-${original.journal_number}${n === 0 ? '' : `-${n + 1}`}`;
  const header = await client.query(
    `INSERT INTO journal_header (tenant_id, legal_entity_id, journal_number, source, document_reference, accounting_date, document_date, period_id,
       transaction_currency, exchange_rate, functional_currency, description, description_ar, attachment_ids, status, posting_rule_version,
       idempotency_key, created_by, created_at, reverses_journal_id, reversal_reason, posted_by, posted_at)
     VALUES ($1, $2, $3, 'REVERSAL', $4, $5, $5, $6, $7, $8, $9, $10, NULL, '{}', $11::text, $12, $13, $14, NOW(), $15, $16,
       CASE WHEN $11::text = 'POSTED' THEN $14::uuid END, CASE WHEN $11::text = 'POSTED' THEN NOW() END)
     RETURNING id, journal_number, status, accounting_date`,
    [
      original.tenant_id, original.legal_entity_id, number,
      JSON.stringify({ type: 'journal_entry', id: original.id, number: original.journal_number }),
      input.date, input.periodId, original.transaction_currency, original.exchange_rate, original.functional_currency,
      input.description, input.posted ? 'POSTED' : 'DRAFT', original.posting_rule_version,
      input.idempotencyKey ?? `reversal_${original.id}_${randomUUID()}`, input.userId, original.id, input.reason,
    ]
  );
  for (const [index, line] of input.lines.entries()) {
    await client.query(
      `INSERT INTO journal_line (journal_id, line_number, account_id, debit_txn, credit_txn, debit_func, credit_func, currency, exchange_rate, customer_id, supplier_id, employee_id, asset_id, project_id, cost_center_id, department_id, profit_center_id, branch_id, tax_code_id, tax_amount_func, tax_classification, description, description_ar, source_line_reference)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, $19, $20, $21, $22, $23, $24)`,
      [
        header.rows[0].id, index + 1, line.account_id, line.debit_txn, line.credit_txn, line.debit_func, line.credit_func,
        line.currency, line.exchange_rate, line.customer_id, line.supplier_id, line.employee_id, line.asset_id, line.project_id,
        line.cost_center_id, line.department_id, line.profit_center_id, line.branch_id, line.tax_code_id, line.tax_amount_func,
        line.tax_classification, line.description, line.description_ar, line.source_line_reference,
      ]
    );
  }
  return header.rows[0];
}

/** The key of a journal's automatic reversal: one per journal, ever. */
export const autoReversalKey = (journalId: string) => `auto-reversal:${journalId}`;

export type AutoReversalOutcome =
  | { outcome: 'posted'; journalId: string; reversalId: string; reversalNumber: string }
  | { outcome: 'waiting'; journalId: string; problem: Refusal }
  | { outcome: 'skipped'; journalId: string };

type Pg = Client & { transaction: <T>(work: (client: Client) => Promise<T>) => Promise<T> };

/**
 * Posts journal `journalId`'s automatic reversal if it is due by `today` and its day's period takes
 * postings; otherwise keeps why on the journal and tells its preparer. In the journal's tenant scope.
 */
export async function autoReverse(pg: Pg, journalId: string, today: string): Promise<AutoReversalOutcome> {
  const result = await pg.transaction(async (client): Promise<AutoReversalOutcome & { original?: { tenant_id: string; legal_entity_id: string; journal_number: string; created_by: string; reverse_on: string } }> => {
    const found = await client.query(
      `SELECT jh.*, jh.reverse_on::text AS reverse_day FROM journal_header jh WHERE jh.id = $1 FOR UPDATE`, [journalId]
    );
    const original = found.rows[0];
    if (!original || original.status !== 'POSTED' || original.source !== 'MANUAL' || !original.reverse_day || original.reverse_day > today) {
      return { outcome: 'skipped', journalId };
    }
    const done = await client.query('SELECT id FROM journal_header WHERE legal_entity_id = $1 AND idempotency_key = $2',
      [original.legal_entity_id, autoReversalKey(journalId)]);
    if (done.rows.length > 0) return { outcome: 'skipped', journalId };

    const day: string = original.reverse_day;
    const facts = { ...original, reverse_on: day };
    const period = await client.query(
      `SELECT p.id, p.state FROM period p JOIN fiscal_calendar fc ON fc.id = p.fiscal_calendar_id
       WHERE fc.legal_entity_id = $1 AND $2::date BETWEEN p.start_date AND p.end_date`,
      [original.legal_entity_id, day]
    );
    let problem: Refusal | null = null;
    if (period.rows.length === 0) {
      problem = refusal('auto_reversal_period_missing', `No fiscal period covers ${day}, the day the journal is to be reversed`, { date: day });
    } else if (!['OPEN', 'SOFT_CLOSE'].includes(period.rows[0].state)) {
      problem = refusal('auto_reversal_period_not_open', `The period of ${day}, the day the journal is to be reversed, is ${period.rows[0].state}`,
        { date: day, state: period.rows[0].state });
    }
    let built: { lines: ReversalLine[] } | Refusal | null = null;
    if (!problem) {
      const lines = await client.query('SELECT * FROM journal_line WHERE journal_id = $1 ORDER BY line_number', [journalId]);
      built = buildReversalLines(lines.rows, 'FULL', undefined, await alreadyReversed(client, journalId));
      if ('error' in built) problem = built;
    }
    if (problem || !built || 'error' in built) {
      const kept = problem ?? refusal('reversal_nothing_left', 'Nothing left to reverse');
      await client.query('UPDATE journal_header SET auto_reversal_problem = $2 WHERE id = $1', [journalId, JSON.stringify(kept)]);
      return { outcome: 'waiting', journalId, problem: kept, original: facts };
    }

    const reason = `Automatic reversal on ${day}`;
    const reversal = await insertReversal(client, original, {
      date: day, periodId: period.rows[0].id, reason, description: `Reversal of ${original.journal_number}: ${reason}`,
      userId: SYSTEM_ACTOR_ID, lines: built.lines, posted: true, idempotencyKey: autoReversalKey(journalId),
    });
    await completeReversal(client, journalId, reversal.id, SYSTEM_ACTOR_ID);
    await client.query('UPDATE journal_header SET auto_reversal_problem = NULL WHERE id = $1', [journalId]);
    return { outcome: 'posted', journalId, reversalId: reversal.id, reversalNumber: reversal.journal_number, original: facts };
  });

  const { original, ...outcome } = result;
  if (original && outcome.outcome === 'waiting') {
    await notify(pg, {
      tenantId: original.tenant_id, entityId: original.legal_entity_id, userIds: [original.created_by], kind: 'journal_auto_reversal_waiting',
      title: `Journal ${original.journal_number} is not reversed yet`,
      body: `Its reversal on ${original.reverse_on} could not be posted: ${outcome.problem.error}`,
      data: {
        journalId, number: original.journal_number, date: original.reverse_on, error: outcome.problem.error,
        ...(outcome.problem.code ? { errorCode: outcome.problem.code } : {}), ...(outcome.problem.details ? { errorDetails: outcome.problem.details } : {}),
      },
      dedupeKey: `journal-auto-reversal:${journalId}`,
    });
  } else if (outcome.outcome === 'posted') {
    await withdraw(pg, `journal-auto-reversal:${journalId}`);
  }
  return outcome;
}

export type DueAutoReversal = AutoReversalOutcome | { outcome: 'failed'; journalId: string; error: string };

/** Each night: every posted journal whose reversal day has come, in each active tenant and company. */
export async function runDueAutoReversals(fastify: FastifyInstance, options: { today: string; tenantId?: string }): Promise<DueAutoReversal[]> {
  const due = (await fastify.pg.system.query(
    `SELECT j.id, j.tenant_id, j.legal_entity_id
     FROM journal_header j
     JOIN tenant t ON t.id = j.tenant_id AND t.status = 'ACTIVE'
     JOIN legal_entity e ON e.id = j.legal_entity_id AND e.status = 'ACTIVE'
     WHERE j.status = 'POSTED' AND j.reverse_on IS NOT NULL AND j.reverse_on <= $1::date AND ($2::uuid IS NULL OR j.tenant_id = $2::uuid)
       AND NOT EXISTS (SELECT 1 FROM journal_header r WHERE r.legal_entity_id = j.legal_entity_id AND r.idempotency_key = 'auto-reversal:' || j.id::text)
     ORDER BY j.reverse_on, j.id
     LIMIT 1000`,
    [options.today, options.tenantId ?? null]
  )).rows as Array<{ id: string; tenant_id: string; legal_entity_id: string }>;

  const results: DueAutoReversal[] = [];
  for (const d of due) {
    try {
      results.push(await fastify.pg.asTenant(
        { tenantId: d.tenant_id, entityId: d.legal_entity_id, userId: SYSTEM_ACTOR_ID, correlationId: `auto-reversal:${d.id}:${options.today}` },
        () => autoReverse(fastify.pg as unknown as Pg, d.id, options.today)
      ));
    } catch (err) {
      fastify.log.error({ err, journalId: d.id }, 'Automatic journal reversal failed');
      results.push({ outcome: 'failed', journalId: d.id, error: err instanceof Error ? err.message : String(err) });
    }
  }
  return results;
}
