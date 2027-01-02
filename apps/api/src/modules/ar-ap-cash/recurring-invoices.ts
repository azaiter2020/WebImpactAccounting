/**
 * Recurring invoices (migrations 20261221090000, 20261221100000): a customer invoice (kind AR) or a
 * supplier invoice (AP) kept as a template with a schedule. On each date due, a DRAFT invoice of its
 * kind is made from it, numbered <code>-<date> and prepared by the template's owner; someone else
 * posts it, as any invoice. It passes the checks of an invoice typed in (invoice-drafts.ts). A
 * foreign-currency invoice is made without a rate: the approver states it when posting (none is
 * looked up). When an invoice cannot be made, the template is paused with the reason and its owner
 * is told.
 */
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { InvoiceLineSchema, createInvoiceDraft, checkInvoiceDraft, type InvoiceDraft, type InvoiceKind } from './invoice-drafts.js';
import { Refusal } from './document-posting.js';
import { nextOccurrence, occurrenceKey, type Frequency } from '../accounting/recurring-journals.js';
import { notify, usersWithPermission, withdraw } from '../notifications/notify.js';
import { refusal, refusalOf, type Refusal as RefusalBody } from '../../utils/refusal.js';

/** The permission whoever prepares a kind's invoices must hold. */
export const PREPARE_PERMISSION: Record<InvoiceKind, string> = { ar: 'ar.invoice.create', ap: 'ap.invoice.create' };
/** Catching up after a pause in the worker: at most this many invoices per template per run. */
export const CATCH_UP_LIMIT = 12;

/** A template's line: an invoice line that names no sales order line, goods receipt or warehouse (stock moves only as someone says so). */
export const TemplateLineSchema = InvoiceLineSchema.omit({ goodsReceiptId: true, salesOrderLineId: true, warehouseId: true });

const TemplateBase = z.object({
  currency: z.string().length(3).toUpperCase(),
  lines: z.array(TemplateLineSchema).min(1).max(200),
  taxAccountId: z.string().uuid().optional(),
});

/** The invoice a template makes, less its party, number, dates, rate and idempotency key. */
export const InvoiceTemplateSchemas = {
  ar: TemplateBase.extend({ arAccountId: z.string().uuid() }),
  ap: TemplateBase.extend({ apAccountId: z.string().uuid() }),
};
export type InvoiceTemplate = z.infer<typeof TemplateBase> & { arAccountId?: string; apAccountId?: string };

export type RecurringInvoiceRow = {
  id: string; tenant_id: string; legal_entity_id: string; kind: 'AR' | 'AP'; code: string; name: string;
  customer_id: string | null; supplier_id: string | null;
  frequency: Frequency; day_of_month: number; due_days: number;
  start_date: string; end_date: string | null; next_date: string | null;
  template: InvoiceTemplate; status: 'ACTIVE' | 'PAUSED' | 'ENDED'; last_error: RefusalBody | null;
  owner_id: string; version: number;
};

type Shape = Pick<RecurringInvoiceRow, 'kind' | 'code' | 'customer_id' | 'supplier_id' | 'due_days' | 'template'>;

export const kindOf = (t: Pick<RecurringInvoiceRow, 'kind'>): InvoiceKind => (t.kind === 'AP' ? 'ap' : 'ar');

/** `date` plus `days` (YYYY-MM-DD). */
export function addDays(date: string, days: number): string {
  const d = new Date(`${date}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

/** The invoice number made on `date`: the template's code and the date. */
export const occurrenceNumber = (code: string, date: string) => `${code}-${date}`;

/** The invoice a template makes on `date`, as the invoice form would send it. */
export function invoiceOn(t: Shape, date: string): InvoiceDraft {
  return {
    ...t.template,
    ...(t.kind === 'AP' ? { supplierId: t.supplier_id } : { customerId: t.customer_id }),
    invoiceNumber: occurrenceNumber(t.code, date),
    invoiceDate: date,
    dueDate: addDays(date, t.due_days),
  } as InvoiceDraft;
}

/** Why the template's invoice on `date` could not be saved, or null if it could. */
export async function templateProblem(
  fastify: FastifyInstance, tenantId: string, entityId: string, t: Shape, date: string,
): Promise<{ status: number; body: Record<string, unknown> } | null> {
  try {
    await checkInvoiceDraft(fastify, kindOf(t), tenantId, entityId, invoiceOn(t, date));
    return null;
  } catch (error) {
    if (error instanceof Refusal) return { status: error.status === 404 ? 400 : error.status, body: error.body };
    throw error;
  }
}

export type OccurrenceOutcome =
  | { outcome: 'created'; date: string; invoiceId: string; invoiceNumber: string }
  | { outcome: 'failed'; date: string; error: RefusalBody };

type Tx = { query: (sql: string, params?: unknown[]) => Promise<unknown> };

/**
 * Makes the invoice for the template's next date, prepared by `userId`, then moves the template on
 * (ENDED after its last date). An invoice that cannot be made pauses the template with the reason,
 * unless `pauseOnFailure` is false (someone asked for it now and sees why). `fastify.pg` is scoped
 * to the template's tenant and company.
 */
export async function makeNextInvoice(
  fastify: FastifyInstance, t: RecurringInvoiceRow, userId: string, options: { pauseOnFailure?: boolean } = {},
): Promise<OccurrenceOutcome | null> {
  const date = t.next_date;
  if (!date) return null;
  let made: { id: string; invoice_number: string };
  try {
    made = await createInvoiceDraft(fastify, kindOf(t), { tenantId: t.tenant_id, entityId: t.legal_entity_id, userId },
      { ...invoiceOn(t, date), idempotencyKey: occurrenceKey(t.id, date, 'recurring-invoice') });
  } catch (error) {
    if (!(error instanceof Refusal)) throw error;
    const reason = refusalOf(error.body);
    if (options.pauseOnFailure === false) return { outcome: 'failed', date, error: reason };
    await fastify.pg.transaction(async (client: Tx) => {
      await client.query(
        `INSERT INTO recurring_invoice_occurrence (tenant_id, recurring_invoice_id, occurrence_date, outcome, error, made_by)
         VALUES ($1, $2, $3, 'FAILED', $4, $5)`,
        [t.tenant_id, t.id, date, JSON.stringify(reason), userId]
      );
      await client.query(
        `UPDATE recurring_invoice SET status = 'PAUSED', last_error = $2, updated_at = now(), version = version + 1
         WHERE id = $1 AND status = 'ACTIVE'`,
        [t.id, JSON.stringify(reason)]
      );
    });
    return { outcome: 'failed', date, error: reason };
  }
  const following = nextOccurrence(date, t.frequency, t.day_of_month);
  const ended = t.end_date !== null && following > t.end_date;
  await fastify.pg.transaction(async (client: Tx) => {
    await client.query(
      `INSERT INTO recurring_invoice_occurrence (tenant_id, recurring_invoice_id, occurrence_date, invoice_id, invoice_number, outcome, made_by)
       VALUES ($1, $2, $3, $4, $5, 'CREATED', $6)
       ON CONFLICT (recurring_invoice_id, occurrence_date) WHERE outcome = 'CREATED' DO NOTHING`,
      [t.tenant_id, t.id, date, made.id, made.invoice_number, userId]
    );
    // Moved on only from this date: a second worker that made the same invoice finds it done.
    await client.query(
      `UPDATE recurring_invoice
         SET next_date = $3, status = CASE WHEN $4 THEN 'ENDED' ELSE status END, last_error = NULL,
             updated_at = now(), version = version + 1
       WHERE id = $1 AND next_date = $2`,
      [t.id, date, ended ? null : following, ended]
    );
  });
  return { outcome: 'created', date, invoiceId: made.id, invoiceNumber: made.invoice_number };
}

/** Tells the owner a template was paused, with why (and takes it back once resumed). */
export async function tellPaused(fastify: FastifyInstance, t: RecurringInvoiceRow, error: RefusalBody): Promise<void> {
  const kind = kindOf(t);
  await notify(fastify.pg, {
    tenantId: t.tenant_id, entityId: t.legal_entity_id, userIds: [t.owner_id], kind: 'recurring_invoice_paused',
    title: `Recurring ${kind === 'ap' ? 'supplier' : 'customer'} invoice ${t.code} is paused`,
    body: `No invoice could be made for ${t.next_date}: ${error.error}`,
    // The facts the reader's screen words the notice from: the template's code, the date, and the refusal (its own code and details).
    data: { recurringInvoiceId: t.id, kind, code: t.code, date: t.next_date, error: error.error, ...(error.code ? { errorCode: error.code } : {}), ...(error.details ? { errorDetails: error.details } : {}) },
    dedupeKey: `recurring-invoice-paused:${t.id}`,
  });
}

export const withdrawPaused = (fastify: FastifyInstance, templateId: string) => withdraw(fastify.pg, `recurring-invoice-paused:${templateId}`);

export type DueOutcome = { recurringInvoiceId: string; tenantId: string; made: number; paused?: string };

/**
 * Makes every invoice due by `today` (worker, each day): for each active template of an active
 * tenant and company, the dates up to today in turn (at most CATCH_UP_LIMIT a run), as its owner,
 * while the owner may still prepare invoices of its kind; otherwise it is paused.
 */
export async function runDueRecurringInvoices(fastify: FastifyInstance, options: { today: string; tenantId?: string }): Promise<DueOutcome[]> {
  const due = (await fastify.pg.system.query(
    `SELECT r.id, r.tenant_id, r.legal_entity_id, r.owner_id, r.kind
     FROM recurring_invoice r
     JOIN tenant t ON t.id = r.tenant_id AND t.status = 'ACTIVE'
     JOIN legal_entity e ON e.id = r.legal_entity_id AND e.status = 'ACTIVE'
     WHERE r.status = 'ACTIVE' AND r.next_date <= $1::date AND ($2::uuid IS NULL OR r.tenant_id = $2::uuid)
     ORDER BY r.next_date, r.id
     LIMIT 500`,
    [options.today, options.tenantId ?? null]
  )).rows as Array<{ id: string; tenant_id: string; legal_entity_id: string; owner_id: string; kind: 'AR' | 'AP' }>;

  const results: DueOutcome[] = [];
  for (const d of due) {
    const result: DueOutcome = { recurringInvoiceId: d.id, tenantId: d.tenant_id, made: 0 };
    try {
      const mayPrepare = (await usersWithPermission(fastify, d.tenant_id, [PREPARE_PERMISSION[kindOf(d)]])).includes(d.owner_id);
      await fastify.pg.asTenant(
        { tenantId: d.tenant_id, entityId: d.legal_entity_id, userId: d.owner_id, correlationId: `recurring-invoice:${d.id}:${options.today}` },
        async () => {
          const read = async () => normalise((await fastify.pg.query('SELECT * FROM recurring_invoice WHERE id = $1', [d.id])).rows[0]);
          let t = await read();
          if (!mayPrepare) {
            const error = refusal('recurring_owner_cannot_prepare_invoices', 'Its owner may no longer prepare these invoices: someone who may has to resume it');
            await fastify.pg.query(
              `UPDATE recurring_invoice SET status = 'PAUSED', last_error = $2, updated_at = now(), version = version + 1 WHERE id = $1 AND status = 'ACTIVE'`,
              [t.id, JSON.stringify(error)]
            );
            await tellPaused(fastify, t, error);
            result.paused = 'recurring_owner_cannot_prepare_invoices';
            return;
          }
          while (t.status === 'ACTIVE' && t.next_date && t.next_date <= options.today && result.made < CATCH_UP_LIMIT) {
            const outcome = await makeNextInvoice(fastify, t, t.owner_id);
            if (!outcome) break;
            if (outcome.outcome === 'failed') {
              await tellPaused(fastify, t, outcome.error);
              result.paused = outcome.error.code ?? 'failed';
              break;
            }
            result.made += 1;
            t = await read();
          }
        }
      );
    } catch (err) {
      fastify.log.error({ err, recurringInvoiceId: d.id }, 'Recurring invoice failed');
      result.paused = 'unexpected';
    }
    results.push(result);
  }
  return results;
}

/** Dates from the database as YYYY-MM-DD text. */
export function normalise(row: RecurringInvoiceRow): RecurringInvoiceRow {
  const day = (v: unknown) => (v === null || v === undefined ? null : v instanceof Date ? v.toISOString().slice(0, 10) : String(v).slice(0, 10));
  return { ...row, start_date: day(row.start_date)!, end_date: day(row.end_date), next_date: day(row.next_date) };
}
