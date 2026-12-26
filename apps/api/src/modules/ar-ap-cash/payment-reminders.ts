import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { Money } from '@impact-erp/domain';
import { RefusalSchema, refusal } from '../../utils/refusal.js';
import { requirePermission } from '../../middleware/auth.js';
import { requireEntityContext } from '../../middleware/tenant-context.js';
import { lockIdempotencyKey } from '../../services/idempotency.js';
import { reminderEmail } from './reminder-email.js';
import { isoDate } from '../../utils/request-validation.js';

/**
 * Payment reminders: the customers with posted invoices past due by at least
 * some days, and a recorded reminder letter per customer (first, second, final
 * notice) that keeps the overdue invoices as they stood, so it prints the same
 * later. The letter is printed or saved as a PDF, or emailed once to the
 * customer's address through the email outbox (reminder-email.ts).
 */

export const SEND_PERMISSION = 'ar.reminder.send';
const READ_PERMISSION = 'ar.invoice.read';
export const FINAL_LEVEL = 3;

/** The next reminder's level: one above the last while it still has an open invoice, else a first reminder again. */
export function nextLevel(last: { level: number; stillOpen: boolean } | null): number {
  if (!last || !last.stillOpen) return 1;
  return Math.min(last.level + 1, FINAL_LEVEL);
}

const day = isoDate;
const EntityParams = z.object({ entityId: z.guid() });
const ItemParams = EntityParams.extend({ id: z.guid() });
const DueQuery = z.object({ asOf: day, minDays: z.coerce.number().int().min(0).max(3650).default(1) });
const ListQuery = z.object({ customerId: z.guid().optional() });
const CreateSchema = z.object({ customerId: z.guid(), asOf: day, minDays: z.number().int().min(0).max(3650).default(1) });

const Invoice = z.object({
  invoiceId: z.guid(), invoiceNumber: z.string(), invoiceDate: z.string(), dueDate: z.string(), currency: z.string(),
  total: z.string(), open: z.string(), daysOverdue: z.number().int(),
});
const Totals = z.array(z.object({ currency: z.string(), amount: z.string() }));
const Customer = z.object({
  id: z.guid(), code: z.string(), name: z.string(), nameAr: z.string().nullable(), email: z.string().nullable(), phone: z.string().nullable(), taxId: z.string().nullable(),
});
const LastReminder = z.object({ id: z.guid(), date: z.string(), level: z.number().int(), stillOpen: z.boolean() });

const DueSchema = z.object({
  asOf: z.string(), minDays: z.number().int(),
  customers: z.array(z.object({
    customer: Customer, invoices: z.array(Invoice), totals: Totals, oldestDays: z.number().int(),
    lastReminder: LastReminder.nullable(), nextLevel: z.number().int(),
    /** A reminder already recorded for this customer on the date asked. */
    remindedOn: z.guid().nullable(),
  })),
});

const Person = z.object({ id: z.guid(), name: z.string() });
const EmailSent = z.object({
  to: z.string(), at: z.string(), by: Person, language: z.enum(['en', 'ar']),
  /** The outbox's: PENDING (queued), SENT, FAILED or CANCELLED (may be sent again); null if the outbox row is gone. */
  status: z.string().nullable(),
});
const ReminderSchema = z.object({
  id: z.guid(), date: z.string(), level: z.number().int(), customer: Customer, invoices: z.array(Invoice), totals: Totals,
  createdBy: Person, createdAt: z.string(),
  email: EmailSent.nullable(),
});
const EmailBody = z.object({ language: z.enum(['en', 'ar']).default('en') });

type InvoiceOut = z.infer<typeof Invoice>;
type CustomerOut = z.infer<typeof Customer>;

interface OverdueRow {
  id: string; invoice_number: string; invoice_date: string; due_date: string; currency: string; total: string; open: string; days: number;
  customer_id: string; code: string; name: string; name_ar: string | null; email: string | null; phone: string | null; tax_id: string | null;
}
interface ReminderRow {
  id: string; reminder_date: string; level: number; invoices: InvoiceOut[]; created_by: string; created_name: string; created_at: Date | string;
  emailed_to: string | null; emailed_at: Date | string | null; emailed_by: string | null; emailed_name: string | null; email_language: 'en' | 'ar' | null;
  email_status: string | null;
  customer_id: string; code: string; name: string; name_ar: string | null; email: string | null; phone: string | null; tax_id: string | null;
}
interface LastRow { customer_id: string; id: string; reminder_date: string; level: number; still_open: boolean }

const customerOf = (r: { customer_id: string; code: string; name: string; name_ar: string | null; email: string | null; phone: string | null; tax_id: string | null }): CustomerOut => ({
  id: r.customer_id, code: r.code, name: r.name, nameAr: r.name_ar, email: r.email, phone: r.phone, taxId: r.tax_id,
});

/** The open amounts per currency, in the order the currencies first appear. */
export function totalsByCurrency(invoices: Array<{ currency: string; open: string }>): Array<{ currency: string; amount: string }> {
  const sums = new Map<string, string>();
  for (const i of invoices) sums.set(i.currency, Money.toString(Money.add(sums.get(i.currency) ?? '0', i.open)));
  return [...sums.entries()].map(([currency, amount]) => ({ currency, amount }));
}

/** Posted customer invoices still open and due at least minDays before asOf (one customer when given), oldest due first. */
const OVERDUE = `
  SELECT i.id, i.invoice_number, i.invoice_date::text AS invoice_date, i.due_date::text AS due_date, trim(i.currency) AS currency,
         i.total_amount::text AS total, (i.total_amount - i.paid_amount)::text AS open, ($2::date - i.due_date)::int AS days,
         c.id AS customer_id, c.code, c.name, c.name_ar, c.email, c.phone, c.tax_id
  FROM ar_invoice i JOIN customer c ON c.id = i.customer_id
  WHERE i.legal_entity_id = $1 AND i.status = 'POSTED' AND i.total_amount > i.paid_amount
    AND i.due_date <= $2::date - $3::int AND ($4::uuid IS NULL OR i.customer_id = $4)
  ORDER BY c.code, i.due_date, i.invoice_number`;

const invoiceOut = (r: OverdueRow): InvoiceOut => ({
  invoiceId: r.id, invoiceNumber: r.invoice_number, invoiceDate: r.invoice_date, dueDate: r.due_date, currency: r.currency,
  total: Money.toString(r.total), open: Money.toString(r.open), daysOverdue: r.days,
});

const NAME = `COALESCE(NULLIF(trim(concat_ws(' ', u.profile->>'firstName', u.profile->>'lastName')), ''), u.email)`;
const SELECT_REMINDER = `
  SELECT r.id, r.reminder_date::text AS reminder_date, r.level, r.invoices, r.created_by, r.created_at, ${NAME} AS created_name,
         c.id AS customer_id, c.code, c.name, c.name_ar, c.email, c.phone, c.tax_id,
         r.emailed_to, r.emailed_at, r.emailed_by, r.email_language, em.status AS email_status,
         COALESCE(NULLIF(trim(concat_ws(' ', eu.profile->>'firstName', eu.profile->>'lastName')), ''), eu.email) AS emailed_name
  FROM ar_payment_reminder r JOIN customer c ON c.id = r.customer_id JOIN "user" u ON u.id = r.created_by
  LEFT JOIN email_message em ON em.id = r.email_message_id
  LEFT JOIN "user" eu ON eu.id = r.emailed_by`;

const iso = (v: Date | string) => (v instanceof Date ? v.toISOString() : String(v));
const reminderOut = (r: ReminderRow) => ({
  id: r.id, date: r.reminder_date, level: r.level, customer: customerOf(r), invoices: r.invoices, totals: totalsByCurrency(r.invoices),
  createdBy: { id: r.created_by, name: r.created_name }, createdAt: iso(r.created_at),
  email: r.emailed_to && r.emailed_at && r.emailed_by
    ? { to: r.emailed_to, at: iso(r.emailed_at), by: { id: r.emailed_by, name: r.emailed_name ?? '' }, language: r.email_language ?? 'en' as const, status: r.email_status }
    : null,
});

/** An email still on its way or delivered: the reminder is not emailed again. */
export const EMAIL_STANDS = ['PENDING', 'SENT'];

/** Each customer's last reminder on or before a date, and whether any invoice in it is still open. */
async function lastReminders(pg: FastifyInstance['pg'], entityId: string, asOf: string, customerIds: string[]): Promise<Map<string, LastRow>> {
  const rows = (await pg.query(
    `SELECT DISTINCT ON (r.customer_id) r.customer_id, r.id, r.reminder_date::text AS reminder_date, r.level,
            EXISTS (SELECT 1 FROM jsonb_array_elements(r.invoices) e JOIN ar_invoice i ON i.id = (e->>'invoiceId')::uuid
                    WHERE i.status = 'POSTED' AND i.total_amount > i.paid_amount) AS still_open
     FROM ar_payment_reminder r
     WHERE r.legal_entity_id = $1 AND r.customer_id = ANY($2::uuid[]) AND r.reminder_date <= $3
     ORDER BY r.customer_id, r.reminder_date DESC`,
    [entityId, customerIds, asOf]
  )).rows as LastRow[];
  return new Map(rows.map((r) => [r.customer_id, r]));
}

export async function paymentReminderRoutes(app: FastifyInstance) {
  const fastify = app.withTypeProvider<ZodTypeProvider>();
  const tags = ['Accounts Receivable'];
  const security = [{ bearerAuth: [] }];
  const base = '/entities/:entityId/payment-reminders';
  const user = (request: FastifyRequest) => request.tenantContext as { tenantId: string; userId: string };

  const readOne = async (entityId: string, id: string) =>
    ((await fastify.pg.query(`${SELECT_REMINDER} WHERE r.id = $1 AND r.legal_entity_id = $2`, [id, entityId])).rows[0] as ReminderRow | undefined) ?? null;

  /** Customers with invoices past due by at least minDays on asOf, with their last reminder and the level the next one would be. */
  fastify.get(`${base}/due`, {
    schema: { params: EntityParams, querystring: DueQuery, response: { 200: DueSchema }, tags, security },
    preHandler: [requireEntityContext, requirePermission(READ_PERMISSION)],
  }, async (request) => {
    const { entityId } = request.params;
    const { asOf, minDays } = request.query;
    const rows = (await fastify.pg.query(OVERDUE, [entityId, asOf, minDays, null])).rows as OverdueRow[];
    const byCustomer = new Map<string, OverdueRow[]>();
    for (const row of rows) byCustomer.set(row.customer_id, [...(byCustomer.get(row.customer_id) ?? []), row]);
    const last = await lastReminders(fastify.pg, entityId, asOf, [...byCustomer.keys()]);
    return {
      asOf, minDays,
      customers: [...byCustomer.values()].map((own) => {
        const first = own[0]!;
        const previous = last.get(first.customer_id);
        const lastReminder = previous
          ? { id: previous.id, date: previous.reminder_date, level: previous.level, stillOpen: previous.still_open }
          : null;
        const invoices = own.map(invoiceOut);
        // Already reminded that day: recording again returns that reminder, at its level.
        const remindedOn = lastReminder && lastReminder.date === asOf ? lastReminder : null;
        return {
          customer: customerOf(first), invoices, totals: totalsByCurrency(invoices),
          oldestDays: Math.max(...invoices.map((i) => i.daysOverdue)),
          lastReminder,
          nextLevel: remindedOn ? remindedOn.level : nextLevel(lastReminder),
          remindedOn: remindedOn?.id ?? null,
        };
      }),
    };
  });

  fastify.get(base, {
    schema: { params: EntityParams, querystring: ListQuery, response: { 200: z.object({ reminders: z.array(ReminderSchema) }) }, tags, security },
    preHandler: [requireEntityContext, requirePermission(READ_PERMISSION)],
  }, async (request) => {
    const rows = (await fastify.pg.query(
      `${SELECT_REMINDER} WHERE r.legal_entity_id = $1 AND ($2::uuid IS NULL OR r.customer_id = $2)
       ORDER BY r.reminder_date DESC, r.created_at DESC LIMIT 200`,
      [request.params.entityId, request.query.customerId ?? null]
    )).rows as ReminderRow[];
    return { reminders: rows.map(reminderOut) };
  });

  fastify.get(`${base}/:id`, {
    schema: { params: ItemParams, response: { 200: ReminderSchema, 404: RefusalSchema }, tags, security },
    preHandler: [requireEntityContext, requirePermission(READ_PERMISSION)],
  }, async (request, reply) => {
    const row = await readOne(request.params.entityId, request.params.id);
    if (!row) return reply.code(404).send(refusal('payment_reminder_not_found', 'Payment reminder not found'));
    return reminderOut(row);
  });

  /**
   * Records a reminder for a customer's invoices overdue on asOf. A second request
   * for the same customer and date returns the first (200) rather than a new one.
   */
  fastify.post(base, {
    schema: { params: EntityParams, body: CreateSchema, response: { 200: ReminderSchema, 201: ReminderSchema, 400: RefusalSchema, 404: RefusalSchema }, tags, security },
    preHandler: [requireEntityContext, requirePermission(SEND_PERMISSION)],
  }, async (request, reply) => {
    const { entityId } = request.params;
    const { customerId, asOf, minDays } = request.body;
    const { tenantId, userId } = user(request);
    const customer = await fastify.pg.query('SELECT id FROM customer WHERE id = $1 AND legal_entity_id = $2', [customerId, entityId]);
    if (customer.rows.length === 0) return reply.code(404).send(refusal('customer_not_found', 'Customer not found'));
    const outcome = await fastify.pg.transaction(async () => {
      await lockIdempotencyKey(fastify.pg, 'ar_payment_reminder', entityId, `${customerId}:${asOf}`);
      const existing = await fastify.pg.query('SELECT id FROM ar_payment_reminder WHERE customer_id = $1 AND reminder_date = $2', [customerId, asOf]);
      if (existing.rows.length > 0) return { id: existing.rows[0].id as string, created: false };
      const invoices = ((await fastify.pg.query(OVERDUE, [entityId, asOf, minDays, customerId])).rows as OverdueRow[]).map(invoiceOut);
      if (invoices.length === 0) return null;
      const previous = (await lastReminders(fastify.pg, entityId, asOf, [customerId])).get(customerId);
      const level = nextLevel(previous ? { level: previous.level, stillOpen: previous.still_open } : null);
      const created = await fastify.pg.query(
        `INSERT INTO ar_payment_reminder (tenant_id, legal_entity_id, customer_id, reminder_date, level, invoices, created_by)
         VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING id`,
        [tenantId, entityId, customerId, asOf, level, JSON.stringify(invoices), userId]
      );
      return { id: created.rows[0].id as string, created: true };
    });
    if (!outcome) {
      return reply.code(400).send(refusal('no_overdue_invoices', `The customer has no invoices overdue by ${minDays} day(s) or more on ${asOf}`, { date: asOf, days: minDays }));
    }
    reply.code(outcome.created ? 201 : 200);
    return reminderOut((await readOne(entityId, outcome.id))!);
  });

  /**
   * Emails a recorded reminder to the customer's address (no other), in English
   * or Arabic. Once only, unless that email failed or was cancelled.
   */
  fastify.post(`${base}/:id/email`, {
    schema: { params: ItemParams, body: EmailBody, response: { 200: ReminderSchema, 400: RefusalSchema, 404: RefusalSchema, 409: RefusalSchema }, tags, security },
    preHandler: [requireEntityContext, requirePermission(SEND_PERMISSION)],
  }, async (request, reply) => {
    const { entityId, id } = request.params;
    const { tenantId, userId } = user(request);
    const outcome = await fastify.pg.transaction(async () => {
      await lockIdempotencyKey(fastify.pg, 'ar_payment_reminder_email', entityId, id);
      const row = await readOne(entityId, id);
      if (!row) return { status: 404 as const, body: refusal('payment_reminder_not_found', 'Payment reminder not found') };
      if (row.emailed_to && row.email_status && EMAIL_STANDS.includes(row.email_status)) {
        return { status: 409 as const, body: refusal('payment_reminder_emailed', `This reminder was already emailed to ${row.emailed_to}`, { email: row.emailed_to }) };
      }
      const to = row.email?.trim();
      if (!to) return { status: 400 as const, body: refusal('customer_no_email', `${row.name} has no email address: add one on the customer first`, { name: row.name }) };
      const seller = (await fastify.pg.query("SELECT COALESCE(NULLIF(legal_name, ''), name) AS name FROM legal_entity WHERE id = $1", [entityId])).rows[0] as { name: string };
      const out = reminderOut(row);
      const email = reminderEmail({
        language: request.body.language, level: row.level, date: row.reminder_date, seller: seller.name,
        customer: { code: row.code, name: row.name, nameAr: row.name_ar }, invoices: out.invoices, totals: out.totals,
      });
      const message = await fastify.pg.query(
        `INSERT INTO email_message (tenant_id, user_id, kind, to_address, subject, body_text) VALUES ($1, $2, 'payment_reminder', $3, $4, $5) RETURNING id`,
        [tenantId, userId, to, email.subject, email.text]
      );
      await fastify.pg.query(
        'UPDATE ar_payment_reminder SET email_message_id = $2, emailed_to = $3, emailed_at = now(), emailed_by = $4, email_language = $5 WHERE id = $1',
        [id, message.rows[0].id, to, userId, request.body.language]
      );
      return null;
    });
    if (outcome) return reply.code(outcome.status).send(outcome.body);
    return reminderOut((await readOne(entityId, id))!);
  });
}
