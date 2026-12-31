import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { Money } from '@impact-erp/domain';
import { decimal } from '../../utils/decimal.js';
import { RefusalSchema, refusal } from '../../utils/refusal.js';
import { requireAnyPermission, requirePermission } from '../../middleware/auth.js';
import { requireEntityContext } from '../../middleware/tenant-context.js';
import { lockIdempotencyKey } from '../../services/idempotency.js';
import { currenciesNotInUse } from '../masterdata/currencies-in-use.js';
import { Refusal } from './document-posting.js';
import { creditsOf } from './applications.js';
import { takeSeriesNumber } from './document-series.js';
import { RateFields } from './invoice-drafts.js';
import { recordSettlement, settlementCashAccount, settlementParty } from './settlement.js';
import { paymentAdviceEmail } from './payment-advice-email.js';
import { paymentPdf } from './voucher-pdf.js';
import { attachment, makePdf } from './pdf-reply.js';
import { isoDate } from '../../utils/request-validation.js';

/**
 * Supplier payment runs: someone who records supplier payments lists the
 * invoices to pay from one cash or bank account on one date (usually those due
 * by a date), and someone else releases the run, which records one posted
 * payment per supplier through the same code as a payment typed in.
 */

export const PREPARE_PERMISSION = 'ap.payment.create';
export const RELEASE_PERMISSION = 'ap.payment.release';

const day = isoDate;
const EntityParams = z.object({ entityId: z.guid() });
const ItemParams = EntityParams.extend({ id: z.guid() });

const LineInput = z.object({ invoiceId: z.guid(), amount: decimal('positive') });

const CreateSchema = z.object({
  /** Empty: the next number of the company's payment run series. */
  runNumber: z.string().trim().max(50).default(''),
  paymentDate: day,
  dueBy: day.optional(),
  cashAccountId: z.guid(),
  paymentMethod: z.string().trim().min(1).max(50),
  note: z.string().trim().max(500).optional(),
  lines: z.array(LineInput).min(1).max(500),
  idempotencyKey: z.string().min(1).max(255),
});

const UpdateSchema = z.object({
  expectedVersion: z.number().int().positive(),
  paymentDate: day.optional(),
  paymentMethod: z.string().trim().min(1).max(50).optional(),
  note: z.string().trim().max(500).nullable().optional(),
  lines: z.array(LineInput).min(1).max(500).optional(),
});

const VersionSchema = z.object({ expectedVersion: z.number().int().positive() });
const ReleaseSchema = VersionSchema.extend(RateFields);
const ProposalQuery = z.object({ cashAccountId: z.guid(), dueBy: day });

const Person = z.object({ id: z.guid(), name: z.string() });
const Party = z.object({ id: z.guid(), code: z.string(), name: z.string() });

const RunSchema = z.object({
  id: z.guid(), runNumber: z.string(), paymentDate: z.string(), dueBy: z.string().nullable(),
  cashAccount: z.object({ id: z.guid(), code: z.string(), name: z.string() }),
  currency: z.string(), paymentMethod: z.string(), note: z.string().nullable(),
  status: z.enum(['DRAFT', 'RELEASED', 'CANCELLED']),
  total: z.string(), invoiceCount: z.number().int(), supplierCount: z.number().int(),
  preparedBy: Person, updatedBy: Person.nullable(), editedByIds: z.array(z.guid()), releasedBy: Person.nullable(), cancelledBy: Person.nullable(),
  createdAt: z.string(), releasedAt: z.string().nullable(), cancelledAt: z.string().nullable(),
  exchangeRate: z.string().nullable(), version: z.number().int(),
});

const LineSchema = z.object({
  invoiceId: z.guid(), invoiceNumber: z.string(), invoiceDate: z.string(), dueDate: z.string(),
  supplier: Party, amount: z.string(),
  /** What is still owed on the invoice now. */
  open: z.string(), invoiceStatus: z.string(),
  payment: z.object({ id: z.guid(), number: z.string() }).nullable(),
});

const BankSchema = z.object({
  bankName: z.string().nullable(), accountName: z.string().nullable(), accountNumber: z.string().nullable(),
  iban: z.string().nullable(), swiftBic: z.string().nullable(),
});

/** Who is paid what, and where: one row per supplier, the bank transfer list. */
const PayeeSchema = z.object({
  supplier: Party, amount: z.string(), invoiceCount: z.number().int(),
  /** A draft run: the supplier's bank details now. A released run: those it was released with. Null: none recorded. */
  bank: BankSchema.nullable(),
  bankChangedAt: z.string().nullable(), bankChangedBy: Person.nullable(),
  /** A draft run whose supplier's bank details were changed in the last RECENT_BANK_CHANGE_DAYS days: check them before releasing. */
  bankChangedRecently: z.boolean(),
  payment: z.object({ id: z.guid(), number: z.string() }).nullable(),
  /** The supplier's email address now (a payment advice goes there). */
  email: z.string().nullable(),
  /** The payment advice emailed for this supplier's payment, and how that email stands (PENDING, SENT, FAILED, CANCELLED). */
  advice: z.object({ to: z.string(), at: z.string(), by: Person, language: z.enum(['en', 'ar']), status: z.string().nullable() }).nullable(),
});

const DetailSchema = RunSchema.extend({ lines: z.array(LineSchema), payees: z.array(PayeeSchema) });

/** How long a change to a supplier's bank details is pointed out on a draft run. */
export const RECENT_BANK_CHANGE_DAYS = 30;

const ProposalSchema = z.object({
  currency: z.string(),
  invoices: z.array(z.object({
    invoiceId: z.guid(), invoiceNumber: z.string(), invoiceDate: z.string(), dueDate: z.string(),
    supplier: Party, total: z.string(), open: z.string(),
  })),
  /** Invoices due by then that are already in another draft run, left out. */
  inOtherRuns: z.number().int(),
  /** Suppliers on payment hold whose invoices due by then are left out, with why and how much. */
  held: z.array(z.object({ supplier: Party, reason: z.string(), invoices: z.number().int(), open: z.string() })),
  /**
   * What the proposed suppliers already have on account in the run's currency (payments not
   * all applied, credit notes not used): better applied to their invoices than paid again.
   */
  onAccount: z.array(z.object({
    supplier: Party, total: z.string(),
    documents: z.array(z.object({ type: z.enum(['PAYMENT', 'CREDIT_NOTE']), id: z.guid(), number: z.string(), date: z.string(), available: z.string() })),
  })),
});

const NAME = (alias: string) =>
  `COALESCE(NULLIF(trim(concat_ws(' ', ${alias}.profile->>'firstName', ${alias}.profile->>'lastName')), ''), ${alias}.email)`;

const stamp = (v: unknown) => (v == null ? null : v instanceof Date ? v.toISOString() : String(v));
const person = (id: string | null, name: string | null) => (id ? { id, name: name ?? '' } : null);

const SELECT_RUN = `
  SELECT r.*, r.payment_date::text AS payment_day, r.due_by::text AS due_day, r.exchange_rate::text AS rate,
         c.code AS cash_code, c.name AS cash_name,
         ${NAME('pu')} AS prepared_name, ${NAME('uu')} AS updated_name, ${NAME('ru')} AS released_name, ${NAME('cu')} AS cancelled_name,
         COALESCE((SELECT SUM(l.amount) FROM ap_payment_run_line l WHERE l.run_id = r.id), 0)::text AS total,
         (SELECT COUNT(*) FROM ap_payment_run_line l WHERE l.run_id = r.id)::int AS invoice_count,
         (SELECT COUNT(DISTINCT l.supplier_id) FROM ap_payment_run_line l WHERE l.run_id = r.id)::int AS supplier_count
  FROM ap_payment_run r
  JOIN cash_account c ON c.id = r.cash_account_id
  JOIN "user" pu ON pu.id = r.created_by
  LEFT JOIN "user" uu ON uu.id = r.updated_by
  LEFT JOIN "user" ru ON ru.id = r.released_by
  LEFT JOIN "user" cu ON cu.id = r.cancelled_by`;

type Stamp = Date | string | null;
interface RunRow {
  id: string; run_number: string; payment_day: string; due_day: string | null; cash_account_id: string; cash_code: string; cash_name: string;
  currency: string; payment_method: string; note: string | null; status: 'DRAFT' | 'RELEASED' | 'CANCELLED';
  total: string; invoice_count: number; supplier_count: number; rate: string | null; version: number;
  created_by: string; prepared_name: string; updated_by: string | null; edited_by_all: string[]; updated_name: string | null;
  released_by: string | null; released_name: string | null; cancelled_by: string | null; cancelled_name: string | null;
  created_at: Stamp; released_at: Stamp; cancelled_at: Stamp;
}
interface LineRow {
  invoice_id: string; amount: string; invoice_number: string; invoice_date: string; due_date: string; open: string; invoice_status: string;
  supplier_id: string; supplier_code: string; supplier_name: string; payment_id: string | null; payment_number: string | null;
}
interface OpenRow {
  id: string; invoice_number: string; invoice_date: string; due_date: string; total: string; open: string;
  supplier_id: string; supplier_code: string; supplier_name: string; in_run: boolean;
}
interface CheckRow {
  id: string; invoice_number: string; status: string; currency: string; supplier_id: string; open: string;
  supplier_name: string; is_active: boolean; account_id: string | null; other_run: string | null;
  payment_hold: boolean; payment_hold_reason: string | null;
}
interface ReleaseLine { invoice_id: string; amount: string; supplier_id: string }
interface PayeeRow {
  supplier_id: string; supplier_code: string; supplier_name: string; amount: string; invoice_count: number;
  supplier_name_ar: string | null; supplier_email: string | null;
  advice_to: string | null; advice_at: Stamp; advice_by: string | null; advice_by_name: string | null; advice_language: 'en' | 'ar' | null; advice_status: string | null;
  bank_name: string | null; bank_account_name: string | null; bank_account_number: string | null; iban: string | null; swift_bic: string | null;
  snapshot: BankDetails | null; changed_at: Stamp; changed_by: string | null; changed_by_name: string | null; recent: boolean;
  payment_id: string | null; payment_number: string | null;
}
type BankDetails = z.infer<typeof BankSchema>;

/** The supplier's bank details as stored on a released run's lines, or null when it has none. */
function bankOf(row: Pick<PayeeRow, 'bank_name' | 'bank_account_name' | 'bank_account_number' | 'iban' | 'swift_bic'>): BankDetails | null {
  const bank = {
    bankName: row.bank_name ?? null, accountName: row.bank_account_name ?? null, accountNumber: row.bank_account_number ?? null,
    iban: row.iban ?? null, swiftBic: row.swift_bic ?? null,
  };
  return Object.values(bank).some((v) => v) ? bank : null;
}
type RouteRefusal = z.infer<typeof RefusalSchema>;

function toRun(row: RunRow) {
  return {
    id: row.id, runNumber: row.run_number, paymentDate: row.payment_day, dueBy: row.due_day ?? null,
    cashAccount: { id: row.cash_account_id, code: row.cash_code, name: row.cash_name },
    currency: String(row.currency).trim(), paymentMethod: row.payment_method, note: row.note ?? null,
    status: row.status, total: Money.toString(row.total), invoiceCount: row.invoice_count, supplierCount: row.supplier_count,
    preparedBy: person(row.created_by, row.prepared_name)!, updatedBy: person(row.updated_by, row.updated_name), editedByIds: row.edited_by_all,
    releasedBy: person(row.released_by, row.released_name), cancelledBy: person(row.cancelled_by, row.cancelled_name),
    createdAt: stamp(row.created_at)!, releasedAt: stamp(row.released_at), cancelledAt: stamp(row.cancelled_at),
    exchangeRate: row.rate ?? null, version: row.version,
  };
}

const NOT_FOUND = () => refusal('payment_run_not_found', 'Payment run not found');
const CHANGED = (expected: number, current: number) =>
  refusal('payment_run_changed', 'The payment run has changed since you loaded it: reload it and try again', { expected, current });
const NOT_DRAFT = (status: string) =>
  refusal('payment_run_not_draft', `The payment run is ${status.toLowerCase()}: only a draft run is changed, released or cancelled`, { runStatus: status });

type Pg = FastifyInstance['pg'];

/** Open posted supplier invoices in a currency due by a date, oldest due first. */
const OPEN_INVOICES = `
  SELECT i.id, i.invoice_number, i.invoice_date::text AS invoice_date, i.due_date::text AS due_date,
         i.total_amount::text AS total, (i.total_amount - i.paid_amount)::text AS open,
         s.id AS supplier_id, s.code AS supplier_code, s.name AS supplier_name,
         EXISTS (SELECT 1 FROM ap_payment_run_line l JOIN ap_payment_run r ON r.id = l.run_id
                 WHERE l.invoice_id = i.id AND r.status = 'DRAFT') AS in_run
  FROM ap_invoice i JOIN supplier s ON s.id = i.supplier_id
  WHERE i.legal_entity_id = $1 AND i.status = 'POSTED' AND i.currency = $2 AND i.due_date <= $3
    AND i.total_amount > i.paid_amount AND s.is_active AND s.account_id IS NOT NULL AND NOT s.payment_hold
  ORDER BY i.due_date, s.code, i.invoice_number`;

/** Suppliers on payment hold with invoices a run would otherwise pay: left out, and said so. */
const HELD_SUPPLIERS = `
  SELECT s.id, s.code, s.name, s.payment_hold_reason AS reason, count(*)::int AS invoices, SUM(i.total_amount - i.paid_amount)::text AS open
  FROM ap_invoice i JOIN supplier s ON s.id = i.supplier_id
  WHERE i.legal_entity_id = $1 AND i.status = 'POSTED' AND i.currency = $2 AND i.due_date <= $3
    AND i.total_amount > i.paid_amount AND s.is_active AND s.payment_hold
  GROUP BY s.id, s.code, s.name, s.payment_hold_reason ORDER BY s.code`;

/**
 * Checks the lines of a draft run (inside its transaction, invoices locked): each
 * a posted invoice of an active supplier in the run's currency, paid no more than
 * is open, and in no other draft run. Returns each line with its supplier.
 */
async function checkLines(pg: Pg, entityId: string, runId: string | null, currency: string, lines: Array<{ invoiceId: string; amount: string }>) {
  if (new Set(lines.map((l) => l.invoiceId)).size !== lines.length) {
    throw new Refusal(400, refusal('invoice_allocated_twice', 'An invoice is allocated more than once'));
  }
  const ids = lines.map((l) => l.invoiceId);
  // Locked first, in a statement of its own: the next one then sees the run another person just put them in.
  await pg.query('SELECT id FROM ap_invoice WHERE id = ANY($1::uuid[]) AND legal_entity_id = $2 ORDER BY id FOR UPDATE', [ids, entityId]);
  const found = await pg.query(
    `SELECT i.id, i.invoice_number, i.status, i.currency, i.supplier_id, (i.total_amount - i.paid_amount)::text AS open,
            s.name AS supplier_name, s.is_active, s.account_id, s.payment_hold, s.payment_hold_reason,
            (SELECT r.run_number FROM ap_payment_run_line l JOIN ap_payment_run r ON r.id = l.run_id
             WHERE l.invoice_id = i.id AND r.status = 'DRAFT' AND r.id IS DISTINCT FROM $3 LIMIT 1) AS other_run
     FROM ap_invoice i JOIN supplier s ON s.id = i.supplier_id
     WHERE i.id = ANY($1::uuid[]) AND i.legal_entity_id = $2
     ORDER BY i.id`,
    [ids, entityId, runId]
  );
  const byId = new Map((found.rows as CheckRow[]).map((r) => [r.id, r]));
  return lines.map((line) => {
    const invoice = byId.get(line.invoiceId);
    if (!invoice) throw new Refusal(404, refusal('invoice_not_found', 'Payable invoice not found'));
    if (invoice.status !== 'POSTED') {
      throw new Refusal(400, refusal('invoice_not_open', `Invoice ${invoice.invoice_number} is ${String(invoice.status).toLowerCase()}: only a posted, unpaid invoice is settled`,
        { invoice: invoice.invoice_number, documentStatus: String(invoice.status) }));
    }
    if (String(invoice.currency).trim() !== currency) {
      throw new Refusal(400, refusal('invoice_currency', `Invoice ${invoice.invoice_number} is in ${String(invoice.currency).trim()}, not ${currency}`,
        { invoice: invoice.invoice_number, invoiceCurrency: String(invoice.currency).trim(), currency }));
    }
    if (!invoice.is_active) throw new Refusal(400, refusal('party_inactive', `${invoice.supplier_name} is inactive`, { name: invoice.supplier_name }));
    if (!invoice.account_id) throw new Refusal(400, refusal('supplier_no_account', 'Supplier has no payable account'));
    if (invoice.payment_hold) {
      throw new Refusal(409, refusal('supplier_payment_hold', `${invoice.supplier_name} is on payment hold: ${invoice.payment_hold_reason}`,
        { name: invoice.supplier_name, reason: invoice.payment_hold_reason ?? '' }));
    }
    if (Money.gt(Money.round(line.amount), invoice.open)) {
      throw new Refusal(400, refusal('allocation_exceeds_open', 'Payment allocation exceeds open invoice amount', { invoice: invoice.invoice_number }));
    }
    if (invoice.other_run) {
      throw new Refusal(409, refusal('invoice_in_payment_run', `Invoice ${invoice.invoice_number} is already in draft payment run ${invoice.other_run}`,
        { invoice: invoice.invoice_number, run: invoice.other_run }));
    }
    return { invoiceId: line.invoiceId, amount: Money.toString(Money.round(line.amount)), supplierId: invoice.supplier_id as string };
  });
}

async function saveLines(pg: Pg, tenantId: string, runId: string, lines: Array<{ invoiceId: string; amount: string; supplierId: string }>) {
  await pg.query('DELETE FROM ap_payment_run_line WHERE run_id = $1', [runId]);
  for (const line of lines) {
    await pg.query(
      'INSERT INTO ap_payment_run_line (tenant_id, run_id, invoice_id, supplier_id, amount) VALUES ($1, $2, $3, $4, $5)',
      [tenantId, runId, line.invoiceId, line.supplierId, line.amount]
    );
  }
}

export async function paymentRunRoutes(app: FastifyInstance) {
  const fastify = app.withTypeProvider<ZodTypeProvider>();
  const tags = ['Accounts Payable'];
  const security = [{ bearerAuth: [] }];
  const base = '/entities/:entityId/ap-payment-runs';
  const user = (request: FastifyRequest) => request.tenantContext as { tenantId: string; userId: string };
  const READ = requireAnyPermission(PREPARE_PERMISSION, RELEASE_PERMISSION, 'ap.invoice.read');

  const readRun = async (entityId: string, id: string) =>
    (await fastify.pg.query(`${SELECT_RUN} WHERE r.id = $1 AND r.legal_entity_id = $2`, [id, entityId])).rows[0] as RunRow | undefined ?? null;

  const detail = async (row: RunRow) => {
    const lines = await fastify.pg.query(
      `SELECT l.invoice_id, l.amount::text AS amount, i.invoice_number, i.invoice_date::text AS invoice_date, i.due_date::text AS due_date,
              (i.total_amount - i.paid_amount)::text AS open, i.status AS invoice_status,
              s.id AS supplier_id, s.code AS supplier_code, s.name AS supplier_name, p.id AS payment_id, p.payment_number
       FROM ap_payment_run_line l
       JOIN ap_invoice i ON i.id = l.invoice_id
       JOIN supplier s ON s.id = l.supplier_id
       LEFT JOIN ap_payment p ON p.id = l.payment_id
       WHERE l.run_id = $1
       ORDER BY s.code, i.due_date, i.invoice_number`,
      [row.id]
    );
    const payees = await fastify.pg.query(
      `SELECT s.id AS supplier_id, s.code AS supplier_code, s.name AS supplier_name,
              SUM(l.amount)::text AS amount, COUNT(*)::int AS invoice_count,
              s.bank_name, s.bank_account_name, s.bank_account_number, s.iban, s.swift_bic,
              (array_agg(l.bank_details) FILTER (WHERE l.bank_details IS NOT NULL))[1] AS snapshot,
              s.bank_details_changed_at AS changed_at, s.bank_details_changed_by AS changed_by, ${NAME('bu')} AS changed_by_name,
              COALESCE(s.bank_details_changed_at > now() - make_interval(days => $2), false) AS recent,
              p.id AS payment_id, p.payment_number, s.name_ar AS supplier_name_ar, s.email AS supplier_email,
              p.advice_emailed_to AS advice_to, p.advice_emailed_at AS advice_at, p.advice_emailed_by AS advice_by, p.advice_language,
              ${NAME('au')} AS advice_by_name, em.status AS advice_status
       FROM ap_payment_run_line l
       JOIN supplier s ON s.id = l.supplier_id
       LEFT JOIN "user" bu ON bu.id = s.bank_details_changed_by
       LEFT JOIN ap_payment p ON p.id = l.payment_id
       LEFT JOIN "user" au ON au.id = p.advice_emailed_by
       LEFT JOIN email_message em ON em.id = p.advice_email_message_id
       WHERE l.run_id = $1
       GROUP BY s.id, bu.id, p.id, au.id, em.id
       ORDER BY s.code`,
      [row.id, RECENT_BANK_CHANGE_DAYS]
    );
    const released = row.status === 'RELEASED';
    return {
      ...toRun(row),
      payees: (payees.rows as PayeeRow[]).map((p) => ({
        supplier: { id: p.supplier_id, code: p.supplier_code, name: p.supplier_name },
        amount: Money.toString(p.amount), invoiceCount: p.invoice_count,
        bank: released ? (p.snapshot && Object.values(p.snapshot).some((v) => v) ? p.snapshot : null) : bankOf(p),
        bankChangedAt: stamp(p.changed_at), bankChangedBy: person(p.changed_by, p.changed_by_name),
        bankChangedRecently: row.status === 'DRAFT' && p.recent,
        payment: p.payment_id && p.payment_number ? { id: p.payment_id, number: p.payment_number } : null,
        email: p.supplier_email ?? null,
        advice: p.advice_to && p.advice_at && p.advice_by
          ? { to: p.advice_to, at: stamp(p.advice_at)!, by: { id: p.advice_by, name: p.advice_by_name ?? '' }, language: p.advice_language ?? 'en' as const, status: p.advice_status }
          : null,
      })),
      lines: (lines.rows as LineRow[]).map((l) => ({
        invoiceId: l.invoice_id, invoiceNumber: l.invoice_number, invoiceDate: l.invoice_date, dueDate: l.due_date,
        supplier: { id: l.supplier_id, code: l.supplier_code, name: l.supplier_name },
        amount: Money.toString(l.amount), open: Money.toString(l.open), invoiceStatus: l.invoice_status,
        payment: l.payment_id && l.payment_number ? { id: l.payment_id, number: l.payment_number } : null,
      })),
    };
  };

  /** Answers a Refusal thrown inside the work; a run or payment number already used is 409. */
  async function refusing<T>(reply: FastifyReply, work: () => Promise<T>): Promise<T | FastifyReply> {
    try {
      return await work();
    } catch (error) {
      if (error instanceof Refusal) return reply.code(error.status as 400).send(error.body as RouteRefusal);
      const pgError = error as { code?: string; constraint?: string } | null;
      const constraint = String(pgError?.constraint ?? '');
      if (pgError?.code === '23505' && constraint === 'ap_payment_run_number_unique') {
        return reply.code(409).send(refusal('payment_run_number_used', 'That payment run number is already used'));
      }
      if (pgError?.code === '23505' && constraint.includes('payment_number')) {
        return reply.code(409).send(refusal('payment_number_used', 'That payment number is already used'));
      }
      throw error;
    }
  }

  /** The posted invoices due by a date that a run from this cash account could pay. */
  fastify.get(`${base}/proposal`, {
    schema: { params: EntityParams, querystring: ProposalQuery, response: { 200: ProposalSchema, 400: RefusalSchema, 404: RefusalSchema }, tags, security },
    preHandler: [requireEntityContext, requirePermission(PREPARE_PERMISSION)],
  }, async (request, reply) => {
    const { entityId } = request.params;
    const cash = await fastify.pg.query('SELECT currency FROM cash_account WHERE id = $1 AND legal_entity_id = $2', [request.query.cashAccountId, entityId]);
    if (cash.rows.length === 0) return reply.code(404).send(refusal('cash_account_not_found', 'Cash account not found'));
    const currency = String(cash.rows[0].currency).trim();
    const rows = (await fastify.pg.query(OPEN_INVOICES, [entityId, currency, request.query.dueBy])).rows as OpenRow[];
    const proposed = rows.filter((r) => !r.in_run);
    const supplierOf = new Map(proposed.map((r) => [r.supplier_id, { id: r.supplier_id, code: r.supplier_code, name: r.supplier_name }]));
    const onAccount = new Map<string, { supplier: { id: string; code: string; name: string }; total: string; documents: Array<{ type: 'PAYMENT' | 'CREDIT_NOTE'; id: string; number: string; date: string; available: string }> }>();
    for (const credit of await creditsOf(fastify.pg, 'ap', entityId, { currency })) {
      const supplier = supplierOf.get(credit.partyId);
      if (!supplier) continue;
      const entry = onAccount.get(supplier.id) ?? { supplier, total: '0', documents: [] };
      entry.total = Money.toString(Money.add(entry.total, credit.available));
      entry.documents.push({
        type: credit.type === 'SETTLEMENT' ? 'PAYMENT' : 'CREDIT_NOTE', id: credit.id, number: credit.number, date: credit.date,
        available: Money.toString(credit.available),
      });
      onAccount.set(supplier.id, entry);
    }
    return {
      onAccount: [...onAccount.values()],
      currency,
      invoices: proposed.map((r) => ({
        invoiceId: r.id, invoiceNumber: r.invoice_number, invoiceDate: r.invoice_date, dueDate: r.due_date,
        supplier: { id: r.supplier_id, code: r.supplier_code, name: r.supplier_name },
        total: Money.toString(r.total), open: Money.toString(r.open),
      })),
      inOtherRuns: rows.filter((r) => r.in_run).length,
      held: ((await fastify.pg.query(HELD_SUPPLIERS, [entityId, currency, request.query.dueBy])).rows as Array<{ id: string; code: string; name: string; reason: string; invoices: number; open: string }>)
        .map((h) => ({ supplier: { id: h.id, code: h.code, name: h.name }, reason: h.reason, invoices: h.invoices, open: Money.toString(h.open) })),
    };
  });

  fastify.get(base, {
    schema: { params: EntityParams, response: { 200: z.object({ runs: z.array(RunSchema) }) }, tags, security },
    preHandler: [requireEntityContext, READ],
  }, async (request) => {
    const rows = await fastify.pg.query(`${SELECT_RUN} WHERE r.legal_entity_id = $1 ORDER BY r.payment_date DESC, r.created_at DESC LIMIT 200`, [request.params.entityId]);
    return { runs: (rows.rows as RunRow[]).map(toRun) };
  });

  fastify.get(`${base}/:id`, {
    schema: { params: ItemParams, response: { 200: DetailSchema, 404: RefusalSchema }, tags, security },
    preHandler: [requireEntityContext, READ],
  }, async (request, reply) => {
    const row = await readRun(request.params.entityId, request.params.id);
    if (!row) return reply.code(404).send(NOT_FOUND());
    return detail(row);
  });

  /** A draft run; nothing is paid until someone else releases it. */
  fastify.post(base, {
    schema: { params: EntityParams, body: CreateSchema, response: { 201: DetailSchema, 400: RefusalSchema, 404: RefusalSchema, 409: RefusalSchema }, tags, security },
    preHandler: [requireEntityContext, requirePermission(PREPARE_PERMISSION)],
  }, async (request, reply) => {
    const { entityId } = request.params;
    const body = request.body;
    const { tenantId, userId } = user(request);
    return refusing(reply, async () => {
      const cash = await fastify.pg.query('SELECT currency FROM cash_account WHERE id = $1 AND legal_entity_id = $2', [body.cashAccountId, entityId]);
      if (cash.rows.length === 0) throw new Refusal(404, refusal('cash_account_not_found', 'Cash account not found'));
      const currency = String(cash.rows[0].currency).trim();
      const notInUse = await currenciesNotInUse(fastify.pg, tenantId, [currency]);
      if (notInUse.length > 0) throw new Refusal(400, refusal('currency_not_used', `Not a currency this company uses: ${currency}`, { currencies: currency }));
      await settlementCashAccount(fastify, entityId, body.cashAccountId, currency);
      const id = await fastify.pg.transaction(async () => {
        await lockIdempotencyKey(fastify.pg, 'ap_payment_run', entityId, body.idempotencyKey);
        const existing = await fastify.pg.query('SELECT id FROM ap_payment_run WHERE legal_entity_id = $1 AND idempotency_key = $2', [entityId, body.idempotencyKey]);
        if (existing.rows.length > 0) return existing.rows[0].id as string;
        const lines = await checkLines(fastify.pg, entityId, null, currency, body.lines);
        const number = body.runNumber || await takeSeriesNumber(fastify.pg as never, entityId, 'PAYMENT_RUN', body.paymentDate) || '';
        if (!number) throw new Refusal(400, refusal('payment_run_number_needed', 'Give the payment run a number: the company has no numbering series for payment runs'));
        const created = await fastify.pg.query(
          `INSERT INTO ap_payment_run (tenant_id, legal_entity_id, run_number, payment_date, due_by, cash_account_id, currency, payment_method, note,
             idempotency_key, created_by)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11) RETURNING id`,
          [tenantId, entityId, number, body.paymentDate, body.dueBy ?? null, body.cashAccountId, currency, body.paymentMethod,
            body.note || null, body.idempotencyKey, userId]
        );
        await saveLines(fastify.pg, tenantId, created.rows[0].id, lines);
        return created.rows[0].id as string;
      });
      reply.code(201);
      return detail((await readRun(entityId, id))!);
    });
  });

  /** Changes a draft run; whoever changes it can no longer release it. */
  fastify.patch(`${base}/:id`, {
    schema: { params: ItemParams, body: UpdateSchema, response: { 200: DetailSchema, 400: RefusalSchema, 404: RefusalSchema, 409: RefusalSchema }, tags, security },
    preHandler: [requireEntityContext, requirePermission(PREPARE_PERMISSION)],
  }, async (request, reply) => {
    const { entityId, id } = request.params;
    const body = request.body;
    const { tenantId, userId } = user(request);
    return refusing(reply, async () => {
      await fastify.pg.transaction(async () => {
        const run = (await fastify.pg.query('SELECT * FROM ap_payment_run WHERE id = $1 AND legal_entity_id = $2 FOR UPDATE', [id, entityId])).rows[0];
        if (!run) throw new Refusal(404, NOT_FOUND());
        if (run.version !== body.expectedVersion) throw new Refusal(409, CHANGED(body.expectedVersion, run.version));
        if (run.status !== 'DRAFT') throw new Refusal(409, NOT_DRAFT(run.status));
        if (body.lines) await saveLines(fastify.pg, tenantId, id, await checkLines(fastify.pg, entityId, id, String(run.currency).trim(), body.lines));
        await fastify.pg.query(
          `UPDATE ap_payment_run SET payment_date = $2, payment_method = $3, note = $4, updated_by = $5, updated_at = now(), version = version + 1
           WHERE id = $1`,
          [id, body.paymentDate ?? run.payment_date, body.paymentMethod ?? run.payment_method, body.note === undefined ? run.note : body.note || null, userId]
        );
      });
      return detail((await readRun(entityId, id))!);
    });
  });

  /**
   * Releases a draft run: one posted payment per supplier, numbered
   * <run number>-<n>, settling that supplier's invoices in the run, all in one
   * transaction (all are paid or none). A foreign-currency run needs the rate.
   */
  fastify.post(`${base}/:id/release`, {
    schema: {
      params: ItemParams, body: ReleaseSchema,
      response: { 200: DetailSchema, 400: RefusalSchema, 403: RefusalSchema, 404: RefusalSchema, 409: RefusalSchema, 422: RefusalSchema }, tags, security,
    },
    preHandler: [requireEntityContext, requirePermission(RELEASE_PERMISSION)],
  }, async (request, reply) => {
    const { entityId, id } = request.params;
    const body = request.body;
    const { userId } = user(request);
    return refusing(reply, async () => {
      await fastify.pg.transaction(async () => {
        const run = (await fastify.pg.query(
          'SELECT *, payment_date::text AS payment_day FROM ap_payment_run WHERE id = $1 AND legal_entity_id = $2 FOR UPDATE', [id, entityId]
        )).rows[0];
        if (!run) throw new Refusal(404, NOT_FOUND());
        if (run.version !== body.expectedVersion) throw new Refusal(409, CHANGED(body.expectedVersion, run.version));
        if (run.status !== 'DRAFT') throw new Refusal(409, NOT_DRAFT(run.status));
        if (run.created_by === userId) throw new Refusal(403, refusal('sod_own_payment_run', 'Segregation of duties: you cannot release a payment run you prepared'));
        if (run.updated_by === userId || run.edited_by_all.includes(userId)) throw new Refusal(403, refusal('sod_edited_payment_run', 'Segregation of duties: you cannot release a payment run you changed'));
        const currency = String(run.currency).trim();
        const cashAccount = await settlementCashAccount(fastify, entityId, run.cash_account_id, currency);
        const lines = (await fastify.pg.query(
          `SELECT l.invoice_id, l.amount::text AS amount, l.supplier_id, s.code
           FROM ap_payment_run_line l JOIN supplier s ON s.id = l.supplier_id WHERE l.run_id = $1 ORDER BY s.code, l.invoice_id`, [id]
        )).rows as ReleaseLine[];
        // Checked again as they stand now: an invoice may have been paid or credited since the run was prepared.
        await checkLines(fastify.pg, entityId, id, currency, lines.map((l) => ({ invoiceId: l.invoice_id, amount: l.amount })));
        const suppliers = [...new Set(lines.map((l) => l.supplier_id))];
        // Whoever last changed where a supplier is paid does not release its payment.
        const banks = (await fastify.pg.query(
          `SELECT id, name, bank_name, bank_account_name, bank_account_number, iban, swift_bic, bank_details_changed_by
           FROM supplier WHERE id = ANY($1::uuid[]) ORDER BY code`, [suppliers]
        )).rows as Array<Parameters<typeof bankOf>[0] & { id: string; name: string; bank_details_changed_by: string | null }>;
        const ownChange = banks.find((b) => b.bank_details_changed_by === userId);
        if (ownChange) {
          throw new Refusal(403, refusal('sod_own_bank_details',
            `Segregation of duties: you last changed the bank details of ${ownChange.name}, so someone else releases payments to them`, { name: ownChange.name }));
        }
        for (const bank of banks) {
          await fastify.pg.query('UPDATE ap_payment_run_line SET bank_details = $1 WHERE run_id = $2 AND supplier_id = $3',
            [JSON.stringify(bankOf(bank)), id, bank.id]);
        }
        let rate: string | null = null;
        for (const [index, supplierId] of suppliers.entries()) {
          const own = lines.filter((l) => l.supplier_id === supplierId);
          const party = await settlementParty(fastify, 'payment', entityId, supplierId);
          const payment = await recordSettlement(fastify, request, {
            kind: 'payment', entityId, party, cashAccount,
            number: `${run.run_number}-${index + 1}`,
            date: run.payment_day,
            currency,
            amount: Money.toString(Money.sum(own.map((l) => Money.round(l.amount)))),
            paymentMethod: run.payment_method,
            reference: `Payment run ${run.run_number}`,
            allocations: own.map((l) => ({ invoiceId: l.invoice_id, amount: l.amount })),
            idempotencyKey: `payment-run:${id}:${supplierId}`,
            rate: body,
          });
          rate = payment.exchangeRate;
          await fastify.pg.query('UPDATE ap_payment_run_line SET payment_id = $1 WHERE run_id = $2 AND supplier_id = $3', [payment.id, id, supplierId]);
        }
        await fastify.pg.query(
          `UPDATE ap_payment_run SET status = 'RELEASED', released_by = $2, released_at = now(), exchange_rate = $3, updated_at = now(), version = version + 1
           WHERE id = $1`,
          [id, userId, rate]
        );
      });
      return detail((await readRun(entityId, id))!);
    });
  });

  /** Cancels a draft run; its invoices may then go in another run. */
  fastify.post(`${base}/:id/cancel`, {
    schema: { params: ItemParams, body: VersionSchema, response: { 200: DetailSchema, 404: RefusalSchema, 409: RefusalSchema }, tags, security },
    preHandler: [requireEntityContext, requireAnyPermission(PREPARE_PERMISSION, RELEASE_PERMISSION)],
  }, async (request, reply) => {
    const { entityId, id } = request.params;
    return refusing(reply, async () => {
      await fastify.pg.transaction(async () => {
        const run = (await fastify.pg.query('SELECT * FROM ap_payment_run WHERE id = $1 AND legal_entity_id = $2 FOR UPDATE', [id, entityId])).rows[0];
        if (!run) throw new Refusal(404, NOT_FOUND());
        if (run.version !== request.body.expectedVersion) throw new Refusal(409, CHANGED(request.body.expectedVersion, run.version));
        if (run.status !== 'DRAFT') throw new Refusal(409, NOT_DRAFT(run.status));
        await fastify.pg.query(
          `UPDATE ap_payment_run SET status = 'CANCELLED', cancelled_by = $2, cancelled_at = now(), updated_at = now(), version = version + 1 WHERE id = $1`,
          [id, user(request).userId]
        );
      });
      return detail((await readRun(entityId, id))!);
    });
  });

  /**
   * Emails a payment advice to each supplier a released run paid that has an
   * email address: the invoices paid and the amounts, from the run's lines, and the
   * account paid to (last four characters) from the bank details it was released
   * with. Suppliers whose advice is on its way or sent are skipped; one whose
   * email failed or was cancelled gets it again.
   */
  fastify.post(`${base}/:id/advice-emails`, {
    schema: {
      params: ItemParams, body: z.object({ language: z.enum(['en', 'ar']).default('en') }),
      response: {
        200: z.object({ run: DetailSchema, queued: z.number().int(), alreadySent: z.number().int(), noAddress: z.array(z.string()) }),
        404: RefusalSchema, 409: RefusalSchema, 503: RefusalSchema,
      },
      tags, security,
    },
    preHandler: [requireEntityContext, requireAnyPermission(PREPARE_PERMISSION, RELEASE_PERMISSION)],
  }, async (request, reply) => {
    const { entityId, id } = request.params;
    const { tenantId, userId } = user(request);
    const language = request.body.language;
    const counts = { queued: 0, alreadySent: 0, noAddress: [] as string[] };
    const refused = await fastify.pg.transaction(async () => {
      await lockIdempotencyKey(fastify.pg, 'ap_payment_advice', entityId, id);
      const row = await readRun(entityId, id);
      if (!row) return { status: 404 as const, body: NOT_FOUND() };
      if (row.status !== 'RELEASED') {
        return { status: 409 as const, body: refusal('payment_run_not_released', 'Only a released payment run has payments to advise', { runStatus: row.status }) };
      }
      const seller = (await fastify.pg.query("SELECT COALESCE(NULLIF(legal_name, ''), name) AS name FROM legal_entity WHERE id = $1", [entityId])).rows[0] as { name: string };
      const run = await detail(row);
      for (const payee of run.payees) {
        if (!payee.payment) continue;
        if (payee.advice && payee.advice.status && ['PENDING', 'SENT'].includes(payee.advice.status)) { counts.alreadySent++; continue; }
        const to = payee.email?.trim();
        if (!to) { counts.noAddress.push(payee.supplier.name); continue; }
        const nameAr = (await fastify.pg.query('SELECT name_ar FROM supplier WHERE id = $1', [payee.supplier.id])).rows[0]?.name_ar ?? null;
        const email = paymentAdviceEmail({
          language, seller: seller.name, paymentNumber: payee.payment.number, date: run.paymentDate, method: run.paymentMethod, currency: run.currency,
          total: payee.amount, supplier: { name: payee.supplier.name, nameAr }, bank: payee.bank, reference: `Payment run ${run.runNumber}`,
          invoices: run.lines.filter((l) => l.supplier.id === payee.supplier.id).map((l) => ({ invoiceNumber: l.invoiceNumber, invoiceDate: l.invoiceDate, amount: l.amount })),
          attached: true,
        });
        // The payment voucher, as a PDF in the email's language.
        const pdf = await makePdf(request, () => paymentPdf(fastify.pg, entityId, payee.payment!.id, language));
        if ('refused' in pdf) return { status: 503 as const, body: pdf.refused };
        const message = await fastify.pg.query(
          `INSERT INTO email_message (tenant_id, user_id, kind, to_address, subject, body_text, attachments)
           VALUES ($1, $2, 'payment_advice', $3, $4, $5, $6) RETURNING id`,
          [tenantId, userId, to, email.subject, email.text, attachment(pdf.made)]
        );
        await fastify.pg.query(
          'UPDATE ap_payment SET advice_email_message_id = $2, advice_emailed_to = $3, advice_emailed_at = now(), advice_emailed_by = $4, advice_language = $5 WHERE id = $1',
          [payee.payment.id, message.rows[0].id, to, userId, language]
        );
        counts.queued++;
      }
      return null;
    });
    if (refused) return reply.code(refused.status).send(refused.body);
    return { run: await detail((await readRun(entityId, id))!), ...counts };
  });
}
