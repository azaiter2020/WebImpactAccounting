import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { requirePermission } from '../../middleware/auth.js';
import type { Queryable } from '../../plugins/queryable.js';
import { refusal, refusalOf } from '../../utils/refusal.js';
import { personNameSql } from '../../utils/person-name.js';
import { bankAccountsReconciled, type BankAccountReconciliation } from '../ar-ap-cash/bank-reconciliation.js';
import { SUBLEDGER_KEYS, subledgersReconciled, type SubledgerAgreement } from './close-subledgers.js';
import { fxRevaluationFacts, type FxRevaluationFacts } from './close-fx.js';
import { trialBalanceFacts, type TrialBalanceFacts } from './close-trial-balance.js';
import { statementFacts, type StatementFacts } from './close-statements.js';
import { inventoryFacts, type InventoryFacts } from './close-inventory.js';
import { accrualFacts, type AccrualFacts } from './close-accruals.js';
import { taxFacts, type TaxFacts } from './close-tax.js';

/**
 * The period close checklist (docs/phase-0/04_ACCOUNTING_ENGINE_SPEC.md §7.2).
 *
 * Steps 1-9 must each be DONE or NOT_APPLICABLE before the period can close;
 * step 10 (approval and close) is POST /periods/:id/close itself. Manual steps
 * are signed off by a user (table period_close_task); a step without a row is
 * PENDING. Depreciation is AUTOMATIC: done when the period has a depreciation
 * run, not applicable when the entity has no active asset in service by the
 * period's end. Sign-offs can change only while the period is OPEN or
 * SOFT_CLOSE, and reopening a period clears them. Bank reconciliation shows
 * each active bank account's latest statement in the period and whether it
 * reconciles to the ledger; it can be signed DONE only when every one does
 * (NOT_APPLICABLE, with the reason, stays open to the user). Subledger
 * reconciliation shows every subledger against its control accounts at the
 * period's end, and can be signed DONE only when none has anything unexplained.
 * FX revaluation shows the foreign currencies held on revalued accounts and the
 * period's run; DONE needs its journal posted, or nothing foreign to revalue.
 * Trial balance review shows the ledger's totals at the period's end, the
 * period's journals not posted yet and the accounts in credit that are normally
 * in debit (and the reverse); DONE needs the totals to agree, the rest is for
 * the reviewer to judge. Financial statement preview shows the balance sheet's
 * totals at the period's end, the period's profit and the accounts the
 * statements cannot place yet; DONE needs the balance sheet to balance.
 * Inventory valuation shows the stock value against the inventory accounts,
 * the counts recorded in the period and the items in stock no count covered;
 * DONE needs the valuation all posted (uncounted items are the reviewer's call).
 * Accruals shows the cut-off: goods received not invoiced (accrued) and goods
 * delivered not invoiced; both are for the accountant to judge. Tax review
 * shows the tax on the period's posted invoices, the tax accounts and the
 * recorded tax transactions; the liability is the tax reviewer's to judge.
 */

export type StepStatus = 'PENDING' | 'DONE' | 'NOT_APPLICABLE';

export const CHECKLIST_STEPS = [
  { code: 'SUBLEDGER_RECONCILIATION', kind: 'MANUAL', title: 'Subledger reconciliation',
    description: 'AR, AP, inventory, assets and payroll control accounts match their subledgers.' },
  { code: 'BANK_RECONCILIATION', kind: 'MANUAL', title: 'Bank reconciliation',
    description: 'Every bank account is reconciled: statement balance equals book balance.' },
  { code: 'INVENTORY_VALUATION', kind: 'MANUAL', title: 'Inventory valuation and counts',
    description: 'Valuation is posted and count variances are recorded.' },
  { code: 'DEPRECIATION', kind: 'AUTOMATIC', title: 'Depreciation run',
    description: 'Every asset is depreciated for the period (checked by the system).' },
  { code: 'FX_REVALUATION', kind: 'MANUAL', title: 'FX revaluation',
    description: 'Unrealised exchange gains and losses are posted, as the policy requires.' },
  { code: 'ACCRUALS', kind: 'MANUAL', title: 'Accruals and deferrals',
    description: 'Period cut-off entries are posted.' },
  { code: 'TAX_REVIEW', kind: 'MANUAL', title: 'Tax review and provision',
    description: 'Tax liabilities are recorded.' },
  { code: 'TRIAL_BALANCE_REVIEW', kind: 'MANUAL', title: 'Trial balance review',
    description: 'Balances are reviewed and anomalies resolved.' },
  { code: 'STATEMENT_PREVIEW', kind: 'MANUAL', title: 'Financial statement preview',
    description: 'Draft financial statements are generated and reviewed.' },
] as const;

export type StepCode = (typeof CHECKLIST_STEPS)[number]['code'];
export const MANUAL_STEP_CODES = CHECKLIST_STEPS.filter((s) => s.kind === 'MANUAL').map((s) => s.code) as StepCode[];
const EDITABLE_STATES = ['OPEN', 'SOFT_CLOSE'];

const StepSchema = z.object({
  number: z.number(),
  code: z.string(),
  kind: z.enum(['MANUAL', 'AUTOMATIC']),
  title: z.string(),
  description: z.string(),
  status: z.enum(['PENDING', 'DONE', 'NOT_APPLICABLE']),
  note: z.string().nullable(),
  completedBy: z.object({ id: z.string(), email: z.string().nullable(), name: z.string().nullable() }).nullable(),
  completedAt: z.string().nullable(),
  /** Bank reconciliation only: each active bank account and its latest statement in the period. */
  bankAccounts: z.array(z.object({
    accountId: z.string(), code: z.string(), name: z.string(), statementId: z.string().nullable(), statementDate: z.string().nullable(),
    unmatchedLines: z.number(), difference: z.string().nullable(), reconciled: z.boolean(), files: z.number(),
  })).optional(),
  /** Depreciation only: the facts the system checked, so a client can word the note in its language. */
  depreciation: z.object({ hasRun: z.boolean(), runAt: z.string().nullable(), assetsInService: z.number() }).optional(),
  /** FX revaluation only: foreign currencies to revalue and the period's latest run. */
  fx: z.object({
    hasPolicy: z.boolean(), currencies: z.array(z.string()), pending: z.boolean(), settled: z.boolean(),
    run: z.object({
      journalNumber: z.string().nullable(), journalStatus: z.string().nullable(), totalGain: z.string(), totalLoss: z.string(), revaluationDate: z.string(),
    }).nullable(),
  }).optional(),
  /** Trial balance review only: totals at the period's end, unposted journals and unusual balances. */
  trialBalance: z.object({
    debits: z.string(), credits: z.string(), balanced: z.boolean(),
    pendingJournals: z.object({ draft: z.number(), submitted: z.number(), approved: z.number() }),
    unusual: z.array(z.object({ code: z.string(), nameEn: z.string(), nameAr: z.string(), side: z.enum(['DEBIT', 'CREDIT']), amount: z.string() })),
    unusualCount: z.number(),
    manualWithoutFiles: z.object({ count: z.number(), from: z.string(), to: z.string() }),
    supplierInvoicesWithoutFiles: z.object({ count: z.number() }),
    claimsWithoutFiles: z.object({ count: z.number() }),
  }).optional(),
  /** Financial statement preview only: the balance sheet at the period end, the period's profit, accounts not placed yet. */
  statements: z.object({
    assets: z.string(), liabilitiesAndEquity: z.string(), difference: z.string(), balanced: z.boolean(), netProfit: z.string(),
    unclassifiedBalanceSheet: z.array(z.string()), unclassifiedExpenses: z.array(z.string()),
  }).optional(),
  /** Inventory valuation only: stock against its accounts at the period end, and the period's counts. */
  inventory: z.object({
    itemsInStock: z.number(), stockValue: z.string(), unexplained: z.string(), posted: z.boolean(),
    counts: z.number(), countsWithDifference: z.number(), countValueChange: z.string(),
    notCounted: z.array(z.string()), notCountedCount: z.number(),
    slowDays: z.number(), slowMoving: z.array(z.string()), slowMovingCount: z.number(), slowMovingValue: z.string(),
    writeDowns: z.number(), writeDownValue: z.string(),
  }).optional(),
  /** Accruals only: goods received and goods delivered by the period end but not invoiced. */
  accruals: z.object({
    receivedNotInvoiced: z.number(), receivedValue: z.string(),
    deliveredNotInvoiced: z.number(), deliveredValue: z.string(), deliveredOrders: z.array(z.string()), deliveredOrderCount: z.number(),
    amortizationMonthsDue: z.number(), amortizationSchedules: z.array(z.string()), amortizationAwaitingApproval: z.number(),
    reversalsWaiting: z.number(), reversalJournals: z.array(z.string()),
    claimsNotPosted: z.number(), claimsNotPostedValue: z.string(),
  }).optional(),
  /** Tax review only: tax on the period's posted invoices, the tax accounts, recorded tax transactions. */
  tax: z.object({
    outputTax: z.string(), inputTax: z.string(), net: z.string(), invoices: z.number(),
    accounts: z.array(z.object({ code: z.string(), nameEn: z.string(), nameAr: z.string(), movement: z.string(), balance: z.string() })),
    transactions: z.array(z.object({ direction: z.enum(['OUTPUT', 'INPUT', 'WHT']), count: z.number(), tax: z.string() })),
  }).optional(),
  /** Subledger reconciliation only: each subledger against its control accounts at the period's end. */
  subledgers: z.array(z.object({
    key: z.enum(SUBLEDGER_KEYS), subledger: z.string(), ledger: z.string(), difference: z.string(),
    otherEntries: z.string(), unexplained: z.string(), agrees: z.boolean(),
  })).optional(),
});

export const ChecklistSchema = z.object({
  periodId: z.string(),
  periodState: z.string(),
  editable: z.boolean(),
  complete: z.boolean(),
  remaining: z.number(),
  steps: z.array(StepSchema),
});

export type Checklist = z.infer<typeof ChecklistSchema>;

export interface SignOff {
  step_code: string;
  status: 'DONE' | 'NOT_APPLICABLE';
  note: string | null;
  completed_by: string;
  completed_by_email: string | null;
  completed_by_name: string | null;
  completed_at: Date | string;
}

export interface DepreciationFacts {
  hasRun: boolean;
  runAt: string | null;
  assetsInService: number;
}

/** The checklist from a period's sign-offs and the depreciation facts (pure). */
export function buildChecklist(
  period: { id: string; state: string },
  signOffs: SignOff[],
  depreciation: DepreciationFacts,
  bankAccounts: BankAccountReconciliation[] = [],
  subledgers: SubledgerAgreement[] = [],
  fx: FxRevaluationFacts | null = null,
  trialBalance: TrialBalanceFacts | null = null,
  statements: StatementFacts | null = null,
  inventory: InventoryFacts | null = null,
  accruals: AccrualFacts | null = null,
  tax: TaxFacts | null = null
): Checklist {
  const byCode = new Map(signOffs.map((s) => [s.step_code, s]));
  const steps = CHECKLIST_STEPS.map((step, i) => {
    const base = {
      number: i + 1, code: step.code, kind: step.kind, title: step.title, description: step.description,
      ...(step.code === 'BANK_RECONCILIATION' ? { bankAccounts } : {}),
      ...(step.code === 'SUBLEDGER_RECONCILIATION' ? { subledgers } : {}),
      ...(step.code === 'DEPRECIATION' ? { depreciation } : {}),
      ...(step.code === 'FX_REVALUATION' && fx ? { fx } : {}),
      ...(step.code === 'TRIAL_BALANCE_REVIEW' && trialBalance ? { trialBalance } : {}),
      ...(step.code === 'STATEMENT_PREVIEW' && statements ? { statements } : {}),
      ...(step.code === 'INVENTORY_VALUATION' && inventory ? { inventory } : {}),
      ...(step.code === 'ACCRUALS' && accruals ? { accruals } : {}),
      ...(step.code === 'TAX_REVIEW' && tax ? { tax } : {}),
    };
    if (step.kind === 'AUTOMATIC') {
      if (depreciation.hasRun) {
        return { ...base, status: 'DONE' as const, note: 'Depreciation has been run for this period.', completedBy: null, completedAt: depreciation.runAt };
      }
      if (depreciation.assetsInService === 0) {
        return { ...base, status: 'NOT_APPLICABLE' as const, note: 'No active asset is in service by the end of the period.', completedBy: null, completedAt: null };
      }
      return {
        ...base, status: 'PENDING' as const,
        note: `${depreciation.assetsInService} active asset(s) in service; no depreciation run for this period yet.`,
        completedBy: null, completedAt: null,
      };
    }
    const signOff = byCode.get(step.code);
    if (!signOff) return { ...base, status: 'PENDING' as const, note: null, completedBy: null, completedAt: null };
    return {
      ...base,
      status: signOff.status,
      note: signOff.note,
      completedBy: { id: signOff.completed_by, email: signOff.completed_by_email, name: signOff.completed_by_name },
      completedAt: new Date(signOff.completed_at).toISOString(),
    };
  });
  const remaining = steps.filter((s) => s.status === 'PENDING').length;
  return {
    periodId: period.id,
    periodState: period.state,
    editable: EDITABLE_STATES.includes(period.state),
    complete: remaining === 0,
    remaining,
    steps,
  };
}

/** Loads a period's checklist, or null when the period is not visible. `db` is fastify.pg or a transaction client. */
export async function loadChecklist(db: Queryable, periodId: string): Promise<Checklist | null> {
  const period = await db.query(
    `SELECT p.id, p.state, p.start_date, p.end_date, fc.legal_entity_id
     FROM period p JOIN fiscal_calendar fc ON fc.id = p.fiscal_calendar_id WHERE p.id = $1`,
    [periodId]
  );
  if (period.rows.length === 0) return null;
  const { id, state, start_date: startDate, end_date: endDate, legal_entity_id: entityId } = period.rows[0];
  const [signOffs, depreciation, bank, subledgers, fx, trialBalance, statements, inventory, accruals, tax] = await Promise.all([
    db.query(
      `SELECT t.step_code, t.status, t.note, t.completed_by, u.email AS completed_by_email, ${personNameSql('t.completed_by')} AS completed_by_name, t.completed_at
       FROM period_close_task t LEFT JOIN "user" u ON u.id = t.completed_by
       WHERE t.period_id = $1`,
      [periodId]
    ),
    db.query(
      `SELECT (SELECT max(created_at) FROM depreciation_run WHERE legal_entity_id = $1 AND period_id = $2) AS run_at,
         (SELECT count(*)::int FROM fixed_asset WHERE legal_entity_id = $1 AND status = 'ACTIVE' AND in_service_date <= $3::date) AS assets`,
      [entityId, periodId, endDate]
    ),
    bankAccountsReconciled(db, entityId, startDate, endDate),
    subledgersReconciled(db, entityId, endDate),
    fxRevaluationFacts(db, entityId, periodId, endDate),
    trialBalanceFacts(db, entityId, periodId, endDate, startDate),
    statementFacts(db, entityId, startDate, endDate),
    inventoryFacts(db, entityId, startDate, endDate),
    accrualFacts(db, entityId, endDate),
    taxFacts(db, entityId, startDate, endDate),
  ]);
  const facts = depreciation.rows[0];
  return buildChecklist({ id, state }, signOffs.rows, {
    hasRun: facts.run_at !== null,
    runAt: facts.run_at === null ? null : new Date(facts.run_at).toISOString(),
    assetsInService: facts.assets,
  }, bank, subledgers, fx, trialBalance, statements, inventory, accruals, tax);
}

const PeriodParamsSchema = z.object({ id: z.string().uuid() });
const StepParamsSchema = z.object({ id: z.string().uuid(), step: z.enum(MANUAL_STEP_CODES as [StepCode, ...StepCode[]]) });
const SignOffSchema = z.object({
  status: z.enum(['DONE', 'NOT_APPLICABLE', 'PENDING']),
  note: z.string().trim().max(2000).optional(),
}).refine((b) => b.status !== 'NOT_APPLICABLE' || (b.note?.length ?? 0) > 0, {
  message: 'Say why the step does not apply', path: ['note'],
});

/** Registered by organizationRoutes (its hook authenticates and sets the tenant). */
export async function closeChecklistRoutes(fastify: FastifyInstance) {
  fastify.get<{ Params: z.infer<typeof PeriodParamsSchema> }>('/periods/:id/checklist', {
    schema: { params: PeriodParamsSchema, response: { 200: ChecklistSchema }, tags: ['Periods'], security: [{ bearerAuth: [] }] },
    preHandler: [requirePermission('organization.period.read')],
  }, async (request, reply) => {
    const checklist = await loadChecklist(fastify.pg, request.params.id);
    if (!checklist) return reply.code(404).send(refusal('period_not_found', 'Period not found'));
    return checklist;
  });

  // Signs a step off (DONE / NOT_APPLICABLE with a note) or takes the sign-off back (PENDING).
  fastify.put<{ Params: z.infer<typeof StepParamsSchema>; Body: z.infer<typeof SignOffSchema> }>('/periods/:id/checklist/:step', {
    schema: {
      params: StepParamsSchema, body: SignOffSchema, response: { 200: ChecklistSchema },
      tags: ['Periods'], security: [{ bearerAuth: [] }],
    },
    preHandler: [requirePermission('organization.period.checklist')],
  }, async (request, reply) => {
    const { id, step } = request.params;
    const { status, note } = request.body;
    const { tenantId, userId } = request.tenantContext!;
    const outcome = await fastify.pg.transaction(async (client) => {
      // Lock the period so it cannot close (or reopen) while the step changes.
      const period = await client.query(
        `SELECT p.state, p.start_date, p.end_date, fc.legal_entity_id FROM period p JOIN fiscal_calendar fc ON fc.id = p.fiscal_calendar_id
         WHERE p.id = $1 FOR UPDATE OF p`,
        [id]
      );
      if (period.rows.length === 0) return { status: 404, error: 'Period not found', code: 'period_not_found' };
      const { state, start_date: startDate, end_date: endDate, legal_entity_id: entityId } = period.rows[0];
      if (!EDITABLE_STATES.includes(state)) return { status: 409, ...refusal('checklist_period_fixed', `The checklist of a ${state} period cannot change`, { state }) };
      if (step === 'SUBLEDGER_RECONCILIATION' && status === 'DONE') {
        const off = (await subledgersReconciled(client, entityId, endDate)).filter((x) => !x.agrees);
        if (off.length > 0) {
          const subledgers = off.map((x) => x.key).join(', ');
          return { status: 409, ...refusal('subledger_not_reconciled',
            `Documents and their journals disagree at the period end in: ${subledgers}. See each subledger's reconciliation`, { subledgers }) };
        }
      }
      if (step === 'FX_REVALUATION' && status === 'DONE') {
        const fx = await fxRevaluationFacts(client, entityId, id, endDate);
        if (fx.pending) {
          return { status: 409, ...refusal('fx_revaluation_unposted',
            `Revaluation journal ${fx.run?.journalNumber} is not posted yet: post or cancel it first`, { journal: fx.run?.journalNumber ?? '' }) };
        }
        if (!fx.settled) {
          const currencies = fx.currencies.join(', ');
          return { status: 409, ...refusal('fx_not_revalued',
            `Balances in ${currencies} are not revalued for this period: run the revaluation, or mark the step not applicable with the reason`, { currencies }) };
        }
      }
      if (step === 'TRIAL_BALANCE_REVIEW' && status === 'DONE') {
        const tb = await trialBalanceFacts(client, entityId, id, endDate, startDate);
        if (!tb.balanced) {
          return { status: 409, ...refusal('trial_balance_unbalanced',
            `The ledger does not balance at the period end: debits ${tb.debits}, credits ${tb.credits}`, { debits: tb.debits, credits: tb.credits }) };
        }
      }
      if (step === 'STATEMENT_PREVIEW' && status === 'DONE') {
        const st = await statementFacts(client, entityId, startDate, endDate);
        if (!st.balanced) {
          return { status: 409, ...refusal('statement_unbalanced',
            `The balance sheet does not balance at the period end: assets ${st.assets}, liabilities and equity ${st.liabilitiesAndEquity}`,
            { assets: String(st.assets), liabilitiesAndEquity: String(st.liabilitiesAndEquity) }) };
        }
      }
      if (step === 'INVENTORY_VALUATION' && status === 'DONE') {
        const inv = await inventoryFacts(client, entityId, startDate, endDate);
        if (!inv.posted) {
          return { status: 409, ...refusal('inventory_not_posted',
            `The stock value and the inventory accounts disagree at the period end by ${inv.unexplained}. See the inventory reconciliation`, { amount: inv.unexplained }) };
        }
      }
      if (step === 'BANK_RECONCILIATION' && status === 'DONE') {
        const open = (await bankAccountsReconciled(client, entityId, startDate, endDate)).filter((a) => !a.reconciled);
        if (open.length > 0) {
          const accounts = open.map((a) => a.code).join(', ');
          return { status: 409, ...refusal('bank_not_reconciled',
            `Not reconciled for this period: ${accounts}. Reconcile a statement of each in the period, or mark the step not applicable with the reason`, { accounts }) };
        }
      }
      if (status === 'PENDING') {
        await client.query('DELETE FROM period_close_task WHERE period_id = $1 AND step_code = $2', [id, step]);
      } else {
        await client.query(
          `INSERT INTO period_close_task (tenant_id, legal_entity_id, period_id, step_code, status, note, completed_by)
           VALUES ($1, $2, $3, $4, $5, $6, $7)
           ON CONFLICT (period_id, step_code) DO UPDATE
             SET status = EXCLUDED.status, note = EXCLUDED.note, completed_by = EXCLUDED.completed_by, completed_at = now()`,
          [tenantId, entityId, id, step, status, note || null, userId]
        );
      }
      return { status: 200, checklist: await loadChecklist(client, id) };
    });
    if (outcome.status !== 200) return reply.code(outcome.status).send(refusalOf(outcome));
    return outcome.checklist;
  });
}
