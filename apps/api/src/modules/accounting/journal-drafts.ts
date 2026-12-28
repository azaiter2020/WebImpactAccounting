/**
 * Manual journals as drafts: what one is (the shape the journal form sends), the checks it
 * must pass to be saved, and saving a new one. Used by the journal routes and by recurring
 * journals (recurring-journals.ts), so a journal made from a template passes exactly the
 * checks of one typed in.
 */
import { z } from 'zod';
import { Money } from '@impact-erp/domain';
import { decimal, isZeroDecimal } from '../../utils/decimal.js';
import { lineCurrencyProblem } from './journal-currency.js';
import { currenciesNotInUse } from '../masterdata/currencies-in-use.js';
import { lockIdempotencyKey } from '../../services/idempotency.js';
import { refusal, type Refusal } from '../../utils/refusal.js';
import { foreignRecordProblem, taxCodeDateProblem, type CompanyReference } from '../../services/company-records.js';
import { isoDate } from '../../utils/request-validation.js';

type Client = { query: (sql: string, params?: unknown[]) => Promise<{ rows: any[] }> };
/** The request's database (fastify.pg): queries, and transactions on one connection. */
export type Pg = Client & { transaction: <T>(work: (client: Client) => Promise<T>) => Promise<T> };

const dateSchema = isoDate;

export const CreateJournalSchema = z.object({
  accountingDate: dateSchema,
  documentDate: dateSchema.optional(),
  transactionCurrency: z.string().length(3),
  exchangeRate: decimal('positive', 8),
  description: z.string().min(1).max(500),
  descriptionAr: z.string().max(500).optional(),
  attachmentIds: z.array(z.string().uuid()).optional(),
  /** An accrual: the day its full reversal is posted by itself (after the accounting date). */
  reverseOn: dateSchema.optional(),
  lines: z.array(z.object({
    accountId: z.string().uuid(),
    debitTxn: decimal('nonnegative').optional(),
    creditTxn: decimal('nonnegative').optional(),
    debitFunc: decimal('nonnegative').optional(),
    creditFunc: decimal('nonnegative').optional(),
    currency: z.string().length(3),
    exchangeRate: decimal('positive', 8),
    customerId: z.string().uuid().optional(),
    supplierId: z.string().uuid().optional(),
    employeeId: z.string().uuid().optional(),
    assetId: z.string().uuid().optional(),
    projectId: z.string().uuid().optional(),
    costCenterId: z.string().uuid().optional(),
    departmentId: z.string().uuid().optional(),
    profitCenterId: z.string().uuid().optional(),
    branchId: z.string().uuid().optional(),
    taxCodeId: z.string().uuid().optional(),
    taxAmountFunc: decimal().optional(),
    taxClassification: z.string().optional(),
    description: z.string().min(1).max(500),
    descriptionAr: z.string().max(500).optional(),
    sourceLineReference: z.string().optional(),
  })).min(2),
  postingRuleVersion: z.string().optional(),
  idempotencyKey: z.string().uuid(),
});

/** Editing a draft replaces its header fields and all its lines. */
export const JournalDraftSchema = CreateJournalSchema.omit({ idempotencyKey: true });
export type JournalDraft = z.infer<typeof JournalDraftSchema>;

/**
 * The checks a manual journal must pass to be saved, whether created or
 * edited. Amounts are rounded to storage precision (NUMERIC(19,4)) here, and
 * those rounded values are both checked and stored, so a journal is accepted
 * only if it balances exactly as it will sit in the ledger.
 */
export async function checkJournalDraft(
  pg: Pg,
  entityId: string,
  draft: JournalDraft,
  options: { period?: boolean } = {}
): Promise<Refusal | { amounts: Array<{ debitFunc: Money; creditFunc: Money }>; periodId: string }> {
  const { lines, accountingDate } = draft;
  if (draft.reverseOn && draft.reverseOn <= accountingDate) {
    return refusal('journal_reverse_on_before', `The reversal day ${draft.reverseOn} must come after the accounting date ${accountingDate}`, { date: draft.reverseOn, accountingDate });
  }
  const amounts = lines.map((line) => ({
    debitFunc: Money.round(line.debitFunc ?? 0),
    creditFunc: Money.round(line.creditFunc ?? 0),
  }));

  for (const amount of amounts) {
    if (Money.isPositive(amount.debitFunc) && Money.isPositive(amount.creditFunc)) {
      return refusal('line_both_sides', 'Line cannot have both debit and credit');
    }
    if (Money.isZero(amount.debitFunc) && Money.isZero(amount.creditFunc)) {
      return refusal('line_no_amount', 'Line must have either debit or credit amount');
    }
  }

  // Exact, no tolerance.
  const totalDebitFunc = Money.sum(amounts.map((a) => a.debitFunc));
  const totalCreditFunc = Money.sum(amounts.map((a) => a.creditFunc));
  if (!Money.eq(totalDebitFunc, totalCreditFunc)) {
    return refusal('journal_unbalanced', `Journal unbalanced: DR ${Money.toString(totalDebitFunc)} ≠ CR ${Money.toString(totalCreditFunc)}`,
      { debit: Money.toString(totalDebitFunc), credit: Money.toString(totalCreditFunc) });
  }

  const entity = await pg.query('SELECT tenant_id, base_currency FROM legal_entity WHERE id = $1', [entityId]);
  const functionalCurrency: string = entity.rows[0]?.base_currency;
  const notInUse = await currenciesNotInUse(pg, entity.rows[0]?.tenant_id, [draft.transactionCurrency, ...lines.map((l) => l.currency)]);
  if (notInUse.length > 0) return refusal('currency_not_used', `Not a currency this company uses: ${notInUse.join(', ')}`, { currencies: notInUse.join(', ') });
  for (const [index, line] of lines.entries()) {
    const problem = lineCurrencyProblem(line, index + 1, functionalCurrency);
    if (problem) return { error: problem };
  }

  for (const line of lines) {
    const accountCheck = await pg.query(
      `SELECT a.id, a.code, a.is_active, a.blocked_for_posting, a.active_from::text AS active_from, a.active_to::text AS active_to,
              a.currency_restriction
       FROM account a
       JOIN chart_of_accounts coa ON a.chart_of_accounts_id = coa.id
       WHERE a.id = $1 AND coa.legal_entity_id = $2`,
      [line.accountId, entityId]
    );
    if (accountCheck.rows.length === 0) return refusal('account_not_found', `Account ${line.accountId} not found`, { account: line.accountId });
    const account = accountCheck.rows[0];
    if (!account.is_active) return refusal('account_inactive', `Account ${account.code} is inactive`, { account: account.code });
    if (account.blocked_for_posting) return refusal('account_blocked', `Account ${account.code} is blocked for posting`, { account: account.code });
    // Compared as YYYY-MM-DD text, as the database trigger compares them (migration 20261214210000).
    const day = String(accountingDate).slice(0, 10);
    if (day < account.active_from || (account.active_to && day > account.active_to)) {
      return refusal(account.active_to ? 'account_dates_to' : 'account_dates',
        `Account ${account.code} is open for posting from ${account.active_from}${account.active_to ? ` to ${account.active_to}` : ''}, not on ${day}`,
        { account: account.code, from: account.active_from, ...(account.active_to ? { to: account.active_to } : {}), day });
    }
    if (account.currency_restriction && account.currency_restriction !== line.currency) {
      return refusal('account_currency', `Account ${account.code} takes only ${account.currency_restriction}, not ${line.currency}`,
        { account: account.code, allowed: account.currency_restriction, currency: line.currency });
    }
  }

  // Everything else a line names must be this company's too, and a tax code in effect on the date.
  const foreign = await foreignRecordProblem(pg, entityId, lines.flatMap((line): CompanyReference[] => [
    ['customer', line.customerId], ['supplier', line.supplierId], ['employee', line.employeeId],
    ['asset', line.assetId], ['project', line.projectId], ['costCenter', line.costCenterId],
    ['department', line.departmentId], ['profitCenter', line.profitCenterId], ['branch', line.branchId],
    ['taxCode', line.taxCodeId],
  ]));
  if (foreign) return foreign;
  const party = await controlAccountPartyProblem(pg, entityId, lines);
  if (party) return party;
  const taxDate = await taxCodeDateProblem(pg, entityId, lines.map((line) => line.taxCodeId), accountingDate);
  if (taxDate) return taxDate;

  if (options.period === false) return { amounts, periodId: "" };
  const periodResult = await pg.query(
    `SELECT p.id, p.state FROM period p
     JOIN fiscal_calendar fc ON p.fiscal_calendar_id = fc.id
     WHERE fc.legal_entity_id = $1 AND $2 BETWEEN p.start_date AND p.end_date`,
    [entityId, accountingDate]
  );
  if (periodResult.rows.length === 0) return refusal('period_missing', 'No open period for accounting date');
  const period = periodResult.rows[0];
  if (!['OPEN', 'SOFT_CLOSE'].includes(period.state)) return refusal('period_not_open', `Period is ${period.state}, cannot post`, { state: period.state });

  return { amounts, periodId: period.id };
}

/**
 * A line on a receivables or payables control account must name whose balance it moves, or the
 * customers' (suppliers') ledger stops agreeing with the account (decision 2026-12-27). A control
 * account is one a customer (supplier) of this company is set to post to; on one used by both,
 * either a customer or a supplier will do.
 */
async function controlAccountPartyProblem(
  pg: Client,
  entityId: string,
  lines: JournalDraft['lines'],
): Promise<Refusal | null> {
  const accountIds = [...new Set(lines.map((line) => line.accountId))];
  const { rows } = await pg.query(
    `SELECT a.id, a.code,
            EXISTS (SELECT 1 FROM customer c WHERE c.legal_entity_id = $1 AND c.account_id = a.id) AS receivable,
            EXISTS (SELECT 1 FROM supplier s WHERE s.legal_entity_id = $1 AND s.account_id = a.id) AS payable
     FROM account a WHERE a.id = ANY($2::uuid[])`,
    [entityId, accountIds]
  );
  const control = new Map(rows.map((r) => [r.id as string, r as { code: string; receivable: boolean; payable: boolean }]));
  for (const [index, line] of lines.entries()) {
    const account = control.get(line.accountId);
    if (!account || (!account.receivable && !account.payable)) continue;
    const named = (account.receivable && line.customerId) || (account.payable && line.supplierId);
    if (named) continue;
    const kind = account.receivable && account.payable ? 'party' : account.receivable ? 'customer' : 'supplier';
    return refusal(`line_${kind}_required`,
      `Journal line ${index + 1}: account ${account.code} is a ${account.receivable && account.payable ? 'customer and supplier' : kind} control account; name the ${kind === 'party' ? 'customer or supplier' : kind}`,
      { line: index + 1, account: account.code });
  }
  return null;
}

export async function insertJournalLines(
  client: { query: (sql: string, params?: unknown[]) => Promise<unknown> },
  journalId: string,
  lines: JournalDraft['lines'],
  amounts: Array<{ debitFunc: Money; creditFunc: Money }>
): Promise<void> {
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;
    await client.query(
      `INSERT INTO journal_line (journal_id, line_number, account_id, debit_txn, credit_txn, debit_func, credit_func, currency, exchange_rate, customer_id, supplier_id, employee_id, asset_id, project_id, cost_center_id, department_id, profit_center_id, branch_id, tax_code_id, tax_amount_func, tax_classification, description, description_ar, source_line_reference)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, $19, $20, $21, $22, $23, $24)`,
      [
        journalId,
        i + 1,
        line.accountId,
        isZeroDecimal(line.debitTxn) ? null : line.debitTxn,
        isZeroDecimal(line.creditTxn) ? null : line.creditTxn,
        Money.toString(amounts[i]!.debitFunc),
        Money.toString(amounts[i]!.creditFunc),
        line.currency,
        line.exchangeRate,
        line.customerId || null,
        line.supplierId || null,
        line.employeeId || null,
        line.assetId || null,
        line.projectId || null,
        line.costCenterId || null,
        line.departmentId || null,
        line.profitCenterId || null,
        line.branchId || null,
        line.taxCodeId || null,
        isZeroDecimal(line.taxAmountFunc) ? null : line.taxAmountFunc,
        line.taxClassification || null,
        line.description,
        line.descriptionAr || null,
        line.sourceLineReference || null,
      ]
    );
  }
}

/** A journal saved as a draft, or found again by its idempotency key (existed). */
export type SavedJournal = { id: string; journal_number: string; status: string; accounting_date: string; version: number; existed?: boolean };

/**
 * Saves a new manual journal as a DRAFT prepared by `userId`, numbered JE-n in the company,
 * after the checks above; or finds the one already saved with the idempotency key. A journal
 * made from a recurring template names it in `documentReference`.
 */
export async function createManualJournal(pg: Pg, input: {
  tenantId: string; entityId: string; userId: string; draft: JournalDraft; idempotencyKey: string;
  documentReference?: Record<string, unknown>;
}): Promise<Refusal | SavedJournal> {
  const { tenantId, entityId, userId, draft, idempotencyKey } = input;
  const entity = await pg.query('SELECT base_currency FROM legal_entity WHERE id = $1 AND tenant_id = $2', [entityId, tenantId]);
  if (entity.rows.length === 0) return refusal('entity_not_found', 'Legal entity not found');
  const functionalCurrency: string = entity.rows[0].base_currency;

  const existing = await pg.query(
    'SELECT id, journal_number, status, accounting_date, version FROM journal_header WHERE idempotency_key = $1 AND legal_entity_id = $2',
    [idempotencyKey, entityId]
  );
  if (existing.rows.length > 0) return { ...existing.rows[0], existed: true };

  const checked = await checkJournalDraft(pg, entityId, draft);
  if ('error' in checked) return checked;
  const { amounts, periodId } = checked;

  return pg.transaction(async (client) => {
    // The same request again, arriving with this one: whichever comes second
    // waits here for the first to commit, then finds its journal.
    await lockIdempotencyKey(client, 'journal', entityId, idempotencyKey);
    const again = await client.query(
      'SELECT id, journal_number, status, accounting_date, version FROM journal_header WHERE idempotency_key = $1 AND legal_entity_id = $2',
      [idempotencyKey, entityId]
    );
    if (again.rows.length > 0) return { ...again.rows[0], existed: true };

    return insertManualJournal(client, { tenantId, entityId, userId, draft, idempotencyKey, functionalCurrency, amounts, periodId, documentReference: input.documentReference });
  });
}

/**
 * Inserts a checked manual journal as a DRAFT numbered JE-n, on the caller's connection and in its
 * transaction (several journals can be saved all or none). The draft must have passed checkJournalDraft.
 */
export async function insertManualJournal(client: Client, input: {
  tenantId: string; entityId: string; userId: string; draft: JournalDraft; idempotencyKey: string; functionalCurrency: string;
  amounts: Array<{ debitFunc: Money; creditFunc: Money }>; periodId: string; documentReference?: Record<string, unknown> | undefined;
}): Promise<SavedJournal> {
  const { tenantId, entityId, userId, draft, idempotencyKey, functionalCurrency, amounts, periodId } = input;
  // Next JE number for the entity. The lock (held until commit) stops two
  // concurrent creates taking the same number; only JE-<digits> numbers
  // count, so REV-, AR_INVOICE- etc. journals don't break the sequence. The predicate is
  // journal_header_je_number_idx's (migration 20261226370000) word for word, so MAX reads one
  // index entry instead of every JE journal of the company while the lock is held.
  await client.query(`SELECT pg_advisory_xact_lock(hashtext('journal_number:' || $1))`, [entityId]);
  const next = await client.query(
    `SELECT COALESCE(MAX(substring(journal_number FROM 4)::bigint), 0) + 1 AS next_number
     FROM journal_header
     WHERE legal_entity_id = $1 AND journal_number ~ '^JE-[0-9]{1,18}$'`,
    [entityId]
  );
  const journalNumber = `JE-${String(next.rows[0].next_number).padStart(6, '0')}`;

  const header = await client.query(
    `INSERT INTO journal_header (tenant_id, legal_entity_id, journal_number, source, document_reference, accounting_date, document_date, period_id, transaction_currency, exchange_rate, functional_currency, description, description_ar, attachment_ids, status, posting_rule_version, idempotency_key, created_by, created_at, reverse_on)
     VALUES ($1, $2, $3, 'MANUAL', $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, 'DRAFT', $14, $15, $16, NOW(), $17)
     RETURNING id, journal_number, status, accounting_date, version`,
    [
      tenantId, entityId, journalNumber,
      input.documentReference ? JSON.stringify(input.documentReference) : null,
      draft.accountingDate, draft.documentDate || draft.accountingDate, periodId,
      draft.transactionCurrency, draft.exchangeRate, functionalCurrency,
      draft.description, draft.descriptionAr || null, draft.attachmentIds || [],
      draft.postingRuleVersion || '1.0.0', idempotencyKey, userId, draft.reverseOn ?? null,
    ]
  );
  await insertJournalLines(client, header.rows[0].id, draft.lines, amounts);
  return header.rows[0] as SavedJournal;
}
