import { Decimal } from 'decimal.js';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { Money, type MoneyInput } from '@impact-erp/domain';
import { inverseRateText, rateText } from '../../utils/decimal.js';
import { storedRate } from './document-fx.js';
import { lockIdempotencyKey } from '../../services/idempotency.js';
import { refusal } from '../../utils/refusal.js';

/**
 * Posting AR/AP documents (migration 20261208230000): the document's exchange
 * rate, the realized FX accounts, and the journal itself.
 */

/** A refusal raised inside a transaction: rolls it back, then becomes the reply. */
export class Refusal extends Error {
  constructor(readonly status: number, readonly body: Record<string, unknown>) {
    super(String(body['error']));
  }
}

export type GivenRate = { exchangeRate?: number | string | null | undefined; exchangeRateId?: string | null | undefined };
export type DocumentRate = { rate: string | null; rateId: string | null; baseCurrency: string };

/**
 * The exchange rate of a document in `currency` dated `date`, as stated on it:
 * a rate (exchangeRate), a recorded rate (exchangeRateId: same pair, either
 * way round, in effect by the date), or both if they agree. The system does not pick a rate: which
 * rate applies is the company's decision (LEB-FX-001/004, PD-005/PD-007).
 * In the entity's own currency the rate is 1. Throws Refusal.
 */
export async function documentRate(
  fastify: FastifyInstance, entityId: string, currency: string, date: unknown, given: GivenRate, required: boolean
): Promise<DocumentRate> {
  const entity = await fastify.pg.query('SELECT base_currency FROM legal_entity WHERE id = $1', [entityId]);
  if (entity.rows.length === 0) throw new Refusal(404, refusal('entity_not_found', 'Legal entity not found'));
  const baseCurrency = String(entity.rows[0].base_currency).trim();

  if (currency === baseCurrency) {
    if (given.exchangeRateId) throw new Refusal(400, refusal('base_rate_reference', `A ${baseCurrency} document has no exchange rate to reference`, { currency: baseCurrency }));
    const typed = given.exchangeRate == null ? null : storedRate(given.exchangeRate);
    if (typed && (!('rate' in typed) || typed.rate !== '1.00000000')) {
      throw new Refusal(400, refusal('base_rate_one', `A ${baseCurrency} document has exchange rate 1`, { currency: baseCurrency }));
    }
    return { rate: '1.00000000', rateId: null, baseCurrency };
  }

  let rate: string | null = null;
  let rateId: string | null = null;
  if (given.exchangeRateId) {
    const found = await fastify.pg.query(
      `SELECT id, from_currency, to_currency, rate::text AS rate, to_char(effective_at AT TIME ZONE 'UTC', 'YYYY-MM-DD') AS day,
              effective_at < (($2::date + 1)::timestamp AT TIME ZONE 'UTC') AS applies
       FROM exchange_rate WHERE id = $1`,
      [given.exchangeRateId, date]
    );
    const row = found.rows[0];
    if (!row) throw new Refusal(400, refusal('rate_not_found', 'Exchange rate not found'));
    const pair = `${String(row.from_currency).trim()}/${String(row.to_currency).trim()}`;
    // Recorded the other way round (1 USD = 89,500 LBP): the document's rate is 1 over it.
    const inverse = pair === `${baseCurrency}/${currency}`;
    if (!inverse && pair !== `${currency}/${baseCurrency}`) throw new Refusal(400, refusal('rate_pair', `That rate is ${pair}, not ${currency}/${baseCurrency}`, { pair, expected: `${currency}/${baseCurrency}` }));
    if (!row.applies) throw new Refusal(400, refusal('rate_after_date', `That rate applies from ${row.day}, after the document's date`, { day: row.day }));
    const stated = storedRate(inverse ? inverseRateText(row.rate) : row.rate);
    if ('error' in stated) throw new Refusal(400, refusal(stated.code, stated.error));
    rate = stated.rate;
    rateId = row.id;
  }
  if (given.exchangeRate != null) {
    const typed = storedRate(given.exchangeRate);
    if ('error' in typed) throw new Refusal(400, refusal(typed.code, typed.error));
    // A draft from before rates kept more than 8 decimals has the recorded rate rounded to 8.
    const same = rate !== null && (typed.rate === rate || new Decimal(typed.rate).eq(new Decimal(rate).toDecimalPlaces(8, Decimal.ROUND_HALF_UP)));
    if (rate !== null && !same) {
      throw new Refusal(400, refusal('rate_mismatch', `The rate given (${typed.rate}) is not the recorded rate (${rate})`, { given: typed.rate, recorded: rate }));
    }
    rate ??= typed.rate;
  }
  if (rate === null && required) {
    throw new Refusal(422, {
      ...refusal('missing_rate', `Give the exchange rate of this ${currency} document: how much 1 ${currency} is in ${baseCurrency}`, { currency, baseCurrency }),
      missingRate: { fromCurrency: currency, toCurrency: baseCurrency },
    });
  }
  return { rate, rateId, baseCurrency };
}

/** The entity's realized FX gain and loss accounts. Throws Refusal when none are set. */
export async function realizedFxAccounts(fastify: FastifyInstance, entityId: string): Promise<{ gain: string; loss: string }> {
  const found = await fastify.pg.query('SELECT gain_account_id, loss_account_id FROM fx_realized_accounts WHERE legal_entity_id = $1', [entityId]);
  if (found.rows.length === 0) {
    throw new Refusal(422, {
      ...refusal('realized_accounts_missing', 'This settlement makes a realized FX gain or loss: set the entity\'s realized FX gain and loss accounts first'),
      missingRealizedFxAccounts: true,
    });
  }
  return { gain: found.rows[0].gain_account_id, loss: found.rows[0].loss_account_id };
}

/** The payment method of a receipt (payment) that is a credit balance brought in with the opening balances: no cash moved. */
export const OPENING_METHOD = 'OPENING_BALANCE';

export type PostingLine = {
  accountId: string;
  side: 'debit' | 'credit';
  /** The amount in the document's currency. Left out for a line in the entity's currency only (realized FX). */
  txn?: MoneyInput;
  /** The amount in the entity's currency (4 decimals). */
  func: string;
  /** This line's rate when not the document's (an invoice settled at its own rate). */
  rate?: string;
  customerId?: string;
  supplierId?: string;
  /** The employee the line is owed to or by (an expense claim). */
  employeeId?: string;
  /** The project the line is income or cost of. */
  projectId?: string;
  /** Where the line belongs in the company: a fixed asset's placement (asset-placement.ts). */
  branchId?: string | null;
  departmentId?: string | null;
  costCenterId?: string | null;
};

/**
 * A posted journal for an AR/AP document. Idempotent on `idempotencyKey`. The
 * document-currency lines must balance, and so must every line in the entity's
 * currency. Run it inside the caller's transaction with the document's writes.
 */
export async function createPostedJournal(
  fastify: FastifyInstance,
  request: Pick<FastifyRequest, 'tenantContext'>,
  params: {
    entityId: string;
    accountingDate: string;
    transactionCurrency: string;
    exchangeRate: string;
    description: string;
    idempotencyKey: string;
    source: string;
    /** Its number, when the caller makes several in one go (else the source and the time). */
    journalNumber?: string;
    documentReference: Record<string, unknown>;
    lines: PostingLine[];
  }
) {
  // Run inside the caller's transaction, this lock (held to its end) makes the
  // same posting arriving twice wait, then find the first one's journal.
  await lockIdempotencyKey(fastify.pg, 'posted-journal', params.entityId, params.idempotencyKey);
  const existing = await fastify.pg.query(
    'SELECT id, journal_number, status FROM journal_header WHERE legal_entity_id = $1 AND idempotency_key = $2',
    [params.entityId, params.idempotencyKey]
  );
  if (existing.rows.length > 0) return existing.rows[0];

  const entity = await fastify.pg.query(
    'SELECT base_currency FROM legal_entity WHERE id = $1 AND tenant_id = $2',
    [params.entityId, request.tenantContext!.tenantId]
  );
  if (entity.rows.length === 0) throw new Error('Legal entity not found');
  const baseCurrency = String(entity.rows[0].base_currency).trim();

  const period = await fastify.pg.query(
    `SELECT p.id FROM period p
     JOIN fiscal_calendar f ON f.id = p.fiscal_calendar_id
     WHERE f.legal_entity_id = $1 AND p.start_date <= $2::date AND p.end_date >= $2::date
     ORDER BY p.start_date DESC LIMIT 1`,
    [params.entityId, params.accountingDate]
  );
  if (period.rows.length === 0) {
    throw new Refusal(422, refusal('period_missing_on', `No fiscal period covers ${params.accountingDate}`, { day: params.accountingDate }));
  }

  // Round to storage precision first, so the checks see exactly what is stored.
  const lines = params.lines.map((line) => ({
    ...line,
    txn: line.txn === undefined ? undefined : Money.round(line.txn),
    func: Money.round(line.func),
  }));
  const total = (side: 'debit' | 'credit', pick: (l: (typeof lines)[number]) => MoneyInput | undefined) =>
    Money.sum(lines.filter((l) => l.side === side).map((l) => pick(l) ?? 0));
  if (!Money.eq(total('debit', (l) => l.txn), total('credit', (l) => l.txn))) throw new Error('Journal is unbalanced');
  if (!Money.eq(total('debit', (l) => l.func), total('credit', (l) => l.func))) throw new Error('Journal is unbalanced in the functional currency');

  const journalNumber = params.journalNumber ?? `${params.source}-${Date.now()}`;
  return fastify.pg.transaction(async (client) => {
    const header = await client.query(
      `INSERT INTO journal_header (
        tenant_id, legal_entity_id, journal_number, source, document_reference,
        accounting_date, document_date, period_id, transaction_currency, exchange_rate,
        functional_currency, description, status, idempotency_key, created_by,
        posted_by, posted_at
      ) VALUES (
        $1,$2,$3,$4,$5,$6,$6,$7,$8,$9,$10,$11,'POSTED',$12,$13,$13,NOW()
      ) RETURNING id, journal_number, status`,
      [
        request.tenantContext!.tenantId, params.entityId, journalNumber, params.source,
        JSON.stringify(params.documentReference), params.accountingDate, period.rows[0].id,
        params.transactionCurrency, rateText(params.exchangeRate), baseCurrency, params.description,
        params.idempotencyKey, request.tenantContext!.userId,
      ]
    );

    for (let index = 0; index < lines.length; index++) {
      const line = lines[index]!;
      const inDocument = line.txn !== undefined;
      const txn = inDocument ? Money.toString(line.txn!) : null;
      const func = Money.toString(line.func);
      await client.query(
        `INSERT INTO journal_line (
          journal_id, line_number, account_id, debit_txn, credit_txn,
          debit_func, credit_func, currency, exchange_rate, customer_id, supplier_id, project_id, employee_id,
          branch_id, department_id, cost_center_id
        ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16)`,
        [
          header.rows[0].id, index + 1, line.accountId,
          line.side === 'debit' ? txn : null,
          line.side === 'credit' ? txn : null,
          line.side === 'debit' ? func : '0',
          line.side === 'credit' ? func : '0',
          inDocument ? params.transactionCurrency : baseCurrency,
          rateText(inDocument ? (line.rate ?? params.exchangeRate) : 1),
          line.customerId || null,
          line.supplierId || null,
          line.projectId || null,
          line.employeeId || null,
          line.branchId || null,
          line.departmentId || null,
          line.costCenterId || null,
        ]
      );
    }
    return header.rows[0];
  });
}
