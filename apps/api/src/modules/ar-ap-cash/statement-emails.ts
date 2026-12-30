/**
 * Emailing a customer's statement of account to the customer's address (no
 * other), in English or Arabic, through the email outbox as kind
 * 'customer_statement' (text in statement-email.ts). Whoever sends payment
 * reminders may send it. Each statement emailed is recorded with the period,
 * currency and closing balance it showed; the same statement is not sent again
 * while the last one is still waiting to go.
 *
 * The email carries the statement as a PDF in its language (statement-pdf.ts), which can
 * also be downloaded on its own.
 */
import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { Money } from '@impact-erp/domain';
import { RefusalSchema, refusal } from '../../utils/refusal.js';
import { requirePermission } from '../../middleware/auth.js';
import { requireEntityContext } from '../../middleware/tenant-context.js';
import { lockIdempotencyKey } from '../../services/idempotency.js';
import { Bounds, readStatement } from './party-statement.js';
import { statementEmail } from './statement-email.js';
import { SEND_PERMISSION } from './payment-reminders.js';
import { statementPdf, statementPdfFor } from './statement-pdf.js';
import { attachment, makePdf, sendPdf } from './pdf-reply.js';

const READ_PERMISSION = 'ar.invoice.read';
const Params = z.object({ entityId: z.guid(), partyId: z.guid() });
const Body = Bounds.extend({ language: z.enum(['en', 'ar']).default('en') });
const PdfQuery = Body;

const StatementEmailSchema = z.object({
  id: z.guid(), from: z.string(), to: z.string(), currency: z.string(), closingBalance: z.string(),
  language: z.enum(['en', 'ar']), emailedTo: z.string(), emailedAt: z.string(), emailedBy: z.object({ id: z.guid(), name: z.string() }),
  /** The outbox status: PENDING, SENT, FAILED or CANCELLED (null once the message is gone). */
  status: z.string().nullable(),
});

const SELECT = `
  SELECT s.id, s.period_from::text AS period_from, s.period_to::text AS period_to, trim(s.currency) AS currency, s.closing_balance::text AS closing_balance,
         s.language, s.emailed_to, s.emailed_at, s.emailed_by, m.status,
         COALESCE(NULLIF(trim(concat_ws(' ', u.profile->>'firstName', u.profile->>'lastName')), ''), u.email) AS by_name
  FROM ar_statement_email s
  JOIN "user" u ON u.id = s.emailed_by
  LEFT JOIN email_message m ON m.id = s.email_message_id`;

/** A row of SELECT. */
type StatementEmailRow = {
  id: string; period_from: string; period_to: string; currency: string; closing_balance: string; language: 'en' | 'ar';
  emailed_to: string; emailed_at: string; emailed_by: string; status: string | null; by_name: string | null;
};

const out = (r: StatementEmailRow): z.infer<typeof StatementEmailSchema> => ({
  id: r.id, from: r.period_from, to: r.period_to, currency: r.currency, closingBalance: Money.toString(r.closing_balance),
  language: r.language, emailedTo: r.emailed_to, emailedAt: new Date(r.emailed_at).toISOString(),
  emailedBy: { id: r.emailed_by, name: r.by_name ?? '' }, status: r.status ?? null,
});

export async function statementEmailRoutes(app: FastifyInstance) {
  const fastify = app.withTypeProvider<ZodTypeProvider>();
  const tags = ['Accounts Receivable'];
  const security = [{ bearerAuth: [] }];
  const base = '/entities/:entityId/customers/:partyId/statement/emails';
  const user = (request: FastifyRequest) => request.tenantContext as { tenantId: string; userId: string };

  /** A customer's (supplier's) statement for the period and currency (as GET .../statement shows it), as a PDF. */
  const pdfSides = [
    { side: 'customer' as const, path: 'customers', read: READ_PERMISSION, tags },
    { side: 'supplier' as const, path: 'suppliers', read: 'ap.invoice.read', tags: ['Accounts Payable'] },
  ];
  for (const s of pdfSides) {
    fastify.get(`/entities/:entityId/${s.path}/:partyId/statement/pdf`, {
      schema: { params: Params, querystring: PdfQuery, response: { 400: RefusalSchema, 404: RefusalSchema, 503: RefusalSchema }, tags: s.tags, security },
      preHandler: [requireEntityContext, requirePermission(s.read)],
    }, async (request, reply) => {
      const { entityId, partyId } = request.params;
      const { language, ...bounds } = request.query;
      const result = await makePdf(request, () => statementPdf(fastify.pg, s.side, entityId, partyId, bounds, language));
      if ('refused' in result) return reply.code(503).send(result.refused);
      if ('refused' in result.made) return reply.code(result.made.refused.status as 400).send(result.made.refused.body);
      return sendPdf(reply, result.made.made);
    });
  }

  /** The statements emailed to a customer, newest first (the last 20). */
  fastify.get(base, {
    schema: { params: Params, response: { 200: z.object({ emails: z.array(StatementEmailSchema) }) }, tags, security },
    preHandler: [requireEntityContext, requirePermission(READ_PERMISSION)],
  }, async (request) => {
    const { entityId, partyId } = request.params;
    const rows = (await fastify.pg.query(
      `${SELECT} WHERE s.customer_id = $1 AND s.legal_entity_id = $2 ORDER BY s.emailed_at DESC, s.id DESC LIMIT 20`, [partyId, entityId]
    )).rows;
    return { emails: rows.map(out) };
  });

  /** Emails the customer's statement for the period and currency (as GET .../statement would show it). */
  fastify.post(base, {
    schema: {
      params: Params, body: Body,
      response: { 201: StatementEmailSchema, 400: RefusalSchema, 404: RefusalSchema, 409: RefusalSchema, 503: RefusalSchema },
      tags, security,
    },
    preHandler: [requireEntityContext, requirePermission(SEND_PERMISSION)],
  }, async (request, reply) => {
    const { entityId, partyId } = request.params;
    const { tenantId, userId } = user(request);
    const { language, ...bounds } = request.body;
    const outcome = await fastify.pg.transaction(async () => {
      await lockIdempotencyKey(fastify.pg, 'ar_statement_email', entityId, partyId);
      const result = await readStatement(fastify.pg, 'customer', entityId, partyId, bounds);
      if ('refused' in result) return { refused: result.refused };
      const st = result.statement;
      const to = String(st.party.email ?? '').trim();
      if (!to) return { refused: { status: 400, body: refusal('customer_no_email', `${st.party.name} has no email address: add one on the customer first`, { name: st.party.name }) } };
      const waiting = (await fastify.pg.query(
        `SELECT s.emailed_to FROM ar_statement_email s JOIN email_message m ON m.id = s.email_message_id
         WHERE s.customer_id = $1 AND s.period_from = $2 AND s.period_to = $3 AND s.currency = $4 AND m.status = 'PENDING' LIMIT 1`,
        [partyId, st.from, st.to, st.currency]
      )).rows[0];
      if (waiting) {
        return { refused: { status: 409, body: refusal('statement_email_pending', `This statement is already on its way to ${waiting.emailed_to}`, { email: waiting.emailed_to }) } };
      }
      const seller = (await fastify.pg.query("SELECT COALESCE(NULLIF(legal_name, ''), name) AS name FROM legal_entity WHERE id = $1", [entityId])).rows[0] as { name: string };
      const email = statementEmail({ language, seller: seller.name, statement: st, attached: true });
      // The statement itself, as a PDF in the email's language.
      const pdf = await makePdf(request, () => statementPdfFor(fastify.pg, entityId, st, language));
      if ('refused' in pdf) return { refused: { status: 503, body: pdf.refused } };
      const message = await fastify.pg.query(
        `INSERT INTO email_message (tenant_id, user_id, kind, to_address, subject, body_text, attachments)
         VALUES ($1, $2, 'customer_statement', $3, $4, $5, $6) RETURNING id`,
        [tenantId, userId, to, email.subject, email.text, attachment(pdf.made)]
      );
      const saved = await fastify.pg.query(
        `INSERT INTO ar_statement_email (tenant_id, legal_entity_id, customer_id, period_from, period_to, currency, closing_balance, language, email_message_id, emailed_to, emailed_by)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11) RETURNING id`,
        [tenantId, entityId, partyId, st.from, st.to, st.currency, st.closingBalance, language, message.rows[0].id, to, userId]
      );
      return { id: saved.rows[0].id as string };
    });
    if ('refused' in outcome) return reply.code(outcome.refused.status as 400).send(outcome.refused.body);
    const row = (await fastify.pg.query(`${SELECT} WHERE s.id = $1`, [outcome.id])).rows[0];
    return reply.code(201).send(out(row));
  });
}
