/**
 * Emailing a posted customer invoice, or a customer receipt, to the customer's
 * address (no other), in English or Arabic, through the email outbox as kind
 * 'customer_invoice' or 'customer_receipt' (text in invoice-email.ts and
 * receipt-email.ts). The document keeps its latest email; it may be sent again
 * once that email is no longer waiting to go.
 *
 * Each email carries the document as a PDF in the same language (invoice-pdf.ts,
 * receipt-pdf.ts), which can also be downloaded on its own.
 */
import type { Buffer } from 'node:buffer';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import type { QueryResult } from 'pg';
import { z } from 'zod';
import { RefusalSchema, refusal } from '../../utils/refusal.js';
import { requireAnyPermission, requirePermission } from '../../middleware/auth.js';
import { requireEntityContext } from '../../middleware/tenant-context.js';
import { lockIdempotencyKey } from '../../services/idempotency.js';
import { contentDisposition } from '../../services/file-storage.js';
import { PdfUnavailableError } from '../../services/pdf.js';
import { invoiceEmail } from './invoice-email.js';
import { invoicePdf } from './invoice-pdf.js';
import { receiptPdf } from './receipt-pdf.js';
import { receiptEmail } from './receipt-email.js';

/** Whoever makes or posts customer invoices may email them. */
export const INVOICE_EMAIL_PERMISSIONS = ['ar.invoice.create', 'ar.invoice.approve'];
/** Whoever records customer receipts may email them. */
export const RECEIPT_EMAIL_PERMISSION = 'ar.receipt.create';

const Person = z.object({ id: z.guid(), name: z.string() });
export const InvoiceEmailSchema = z.object({
  to: z.string(), at: z.string(), by: Person, language: z.enum(['en', 'ar']),
  /** The outbox status: PENDING, SENT, FAILED or CANCELLED (null once the message is gone). */
  status: z.string().nullable(),
});
export type InvoiceEmailState = z.infer<typeof InvoiceEmailSchema>;

type Queryable = { query: (sql: string, params: unknown[]) => Promise<QueryResult> };

/** The latest email of a customer invoice, or null when it was never emailed. */
export const invoiceEmailState = (pg: Queryable, invoiceId: string) => documentEmailState(pg, 'ar_invoice', invoiceId);
/** The latest email of a customer receipt, or null when it was never emailed. */
export const receiptEmailState = (pg: Queryable, receiptId: string) => documentEmailState(pg, 'ar_receipt', receiptId);

async function documentEmailState(pg: Queryable, table: 'ar_invoice' | 'ar_receipt', id: string): Promise<InvoiceEmailState | null> {
  const row = (await pg.query(
    `SELECT i.emailed_to, i.emailed_at, i.emailed_by, i.email_language, m.status,
            COALESCE(NULLIF(trim(concat_ws(' ', u.profile->>'firstName', u.profile->>'lastName')), ''), u.email) AS by_name
     FROM ${table} i
     LEFT JOIN "user" u ON u.id = i.emailed_by
     LEFT JOIN email_message m ON m.id = i.email_message_id
     WHERE i.id = $1 AND i.emailed_to IS NOT NULL`,
    [id]
  )).rows[0];
  if (!row) return null;
  return {
    to: row.emailed_to, at: new Date(row.emailed_at).toISOString(), by: { id: row.emailed_by, name: row.by_name ?? '' },
    language: row.email_language ?? 'en', status: row.status ?? null,
  };
}

const Params = z.object({ entityId: z.guid(), id: z.guid() });
const Body = z.object({ language: z.enum(['en', 'ar']).default('en') });
const PdfQuery = z.object({ language: z.enum(['en', 'ar']).default('en') });

/** The refusal when no browser can print the PDF (services/pdf.ts). */
const pdfUnavailable = (error: PdfUnavailableError) =>
  refusal('pdf_unavailable', `The PDF cannot be made on this server: ${error.message}`);

type MadePdf = { filename: string; pdf: Buffer } | null;
type PdfMaker = (pg: FastifyInstance['pg'], entityId: string, id: string, language: 'en' | 'ar') => Promise<MadePdf>;

/** The documents a customer receives, as PDFs: where each is found and what is said when it is not. */
const PDF_DOCUMENTS: Array<{ path: string; make: PdfMaker; notFound: [string, string] }> = [
  { path: 'ar-invoices', make: invoicePdf, notFound: ['invoice_not_found', 'Invoice not found'] },
  { path: 'ar-receipts', make: receiptPdf, notFound: ['receipt_not_found', 'Receipt not found'] },
];

/** The document's PDF, or the 503 refusal when this server cannot print one (logged). */
async function makePdf(request: FastifyRequest, make: () => Promise<MadePdf>): Promise<{ made: MadePdf } | { refused: ReturnType<typeof pdfUnavailable> }> {
  try {
    return { made: await make() };
  } catch (error) {
    if (!(error instanceof PdfUnavailableError)) throw error;
    request.log.error({ err: error }, 'PDF not made');
    return { refused: pdfUnavailable(error) };
  }
}

/** As an email attachment (email_message.attachments). */
const attachment = (made: MadePdf) => JSON.stringify(made ? [{ filename: made.filename, contentType: 'application/pdf', contentBase64: made.pdf.toString('base64') }] : []);

export async function invoiceEmailRoutes(app: FastifyInstance) {
  const fastify = app.withTypeProvider<ZodTypeProvider>();
  const user = (request: FastifyRequest) => request.tenantContext as { tenantId: string; userId: string };

  for (const document of PDF_DOCUMENTS) {
    fastify.get(`/entities/:entityId/${document.path}/:id/pdf`, {
      schema: {
        params: Params, querystring: PdfQuery,
        response: { 404: RefusalSchema, 503: RefusalSchema },
        tags: ['Accounts Receivable'], security: [{ bearerAuth: [] }],
      },
      // Receipts are read with the invoices' permission too (read-routes.ts).
      preHandler: [requireEntityContext, requirePermission('ar.invoice.read')],
    }, async (request, reply) => {
      const { entityId, id } = request.params;
      const result = await makePdf(request, () => document.make(fastify.pg, entityId, id, request.query.language));
      if ('refused' in result) return reply.code(503).send(result.refused);
      const { made } = result;
      if (!made) return reply.code(404).send(refusal(...document.notFound));
      return reply
        .header('Content-Type', 'application/pdf')
        .header('Content-Length', made.pdf.length)
        .header('Content-Disposition', contentDisposition(made.filename))
        .header('X-Content-Type-Options', 'nosniff')
        .header('Cache-Control', 'private, no-store')
        // Raw bytes: no 200 schema is declared, so the serializer leaves them alone.
        .send(made.pdf as never);
    });
  }

  fastify.post('/entities/:entityId/ar-invoices/:id/email', {
    schema: {
      params: Params, body: Body,
      response: { 200: InvoiceEmailSchema, 400: RefusalSchema, 404: RefusalSchema, 409: RefusalSchema, 503: RefusalSchema },
      tags: ['Accounts Receivable'], security: [{ bearerAuth: [] }],
    },
    preHandler: [requireEntityContext, requireAnyPermission(...INVOICE_EMAIL_PERMISSIONS)],
  }, async (request, reply) => {
    const { entityId, id } = request.params;
    const { tenantId, userId } = user(request);
    const language = request.body.language;
    const refused = await fastify.pg.transaction(async () => {
      await lockIdempotencyKey(fastify.pg, 'ar_invoice_email', entityId, id);
      const inv = (await fastify.pg.query(
        `SELECT i.id, i.invoice_number, i.invoice_date::text AS invoice_date, i.due_date::text AS due_date, i.currency, i.status,
                i.subtotal::text AS subtotal, i.tax_amount::text AS tax_amount, i.total_amount::text AS total_amount, i.paid_amount::text AS paid_amount,
                c.name, c.name_ar, c.email
         FROM ar_invoice i JOIN customer c ON c.id = i.customer_id
         WHERE i.id = $1 AND i.legal_entity_id = $2`,
        [id, entityId]
      )).rows[0];
      if (!inv) return { status: 404 as const, body: refusal('invoice_not_found', 'Invoice not found') };
      if (inv.status === 'DRAFT') {
        return { status: 409 as const, body: refusal('invoice_email_draft', `Invoice ${inv.invoice_number} is a draft: only a posted invoice is emailed`, { invoice: inv.invoice_number }) };
      }
      const last = await invoiceEmailState(fastify.pg, id);
      if (last?.status === 'PENDING') {
        return { status: 409 as const, body: refusal('invoice_email_pending', `Invoice ${inv.invoice_number} is already on its way to ${last.to}`, { invoice: inv.invoice_number, email: last.to }) };
      }
      const to = String(inv.email ?? '').trim();
      if (!to) return { status: 400 as const, body: refusal('customer_no_email', `${inv.name} has no email address: add one on the customer first`, { name: inv.name }) };
      const seller = (await fastify.pg.query(
        "SELECT COALESCE(NULLIF(legal_name, ''), name) AS name, NULLIF(tax_id, '') AS tax_id FROM legal_entity WHERE id = $1", [entityId]
      )).rows[0] as { name: string; tax_id: string | null };
      const lines = (await fastify.pg.query(
        `SELECT description, quantity::text AS quantity, unit_price::text AS unit_price, discount_amount::text AS discount, tax_amount::text AS tax_amount, line_total::text AS line_total
         FROM ar_invoice_line WHERE invoice_id = $1 ORDER BY line_number`,
        [id]
      )).rows;
      const email = invoiceEmail({
        language, seller: { name: seller.name, taxId: seller.tax_id }, customer: { name: inv.name, nameAr: inv.name_ar },
        invoice: {
          number: inv.invoice_number, date: inv.invoice_date, dueDate: inv.due_date, currency: String(inv.currency).trim(),
          subtotal: inv.subtotal, tax: inv.tax_amount, total: inv.total_amount, paid: inv.paid_amount,
        },
        lines: lines.map((l) => ({ description: l.description, quantity: l.quantity, unitPrice: l.unit_price, discount: l.discount, taxAmount: l.tax_amount, lineTotal: l.line_total })),
        attached: true,
      });
      // The invoice itself, as a PDF in the email's language.
      const pdf = await makePdf(request, () => invoicePdf(fastify.pg, entityId, id, language));
      if ('refused' in pdf) return { status: 503 as const, body: pdf.refused };
      const message = await fastify.pg.query(
        `INSERT INTO email_message (tenant_id, user_id, kind, to_address, subject, body_text, attachments)
         VALUES ($1, $2, 'customer_invoice', $3, $4, $5, $6) RETURNING id`,
        [tenantId, userId, to, email.subject, email.text, attachment(pdf.made)]
      );
      await fastify.pg.query(
        'UPDATE ar_invoice SET email_message_id = $2, emailed_to = $3, emailed_at = now(), emailed_by = $4, email_language = $5 WHERE id = $1',
        [id, message.rows[0].id, to, userId, language]
      );
      return null;
    });
    if (refused) return reply.code(refused.status).send(refused.body);
    return (await invoiceEmailState(fastify.pg, id))!;
  });

  fastify.post('/entities/:entityId/ar-receipts/:id/email', {
    schema: {
      params: Params, body: Body,
      response: { 200: InvoiceEmailSchema, 400: RefusalSchema, 404: RefusalSchema, 409: RefusalSchema, 503: RefusalSchema },
      tags: ['Accounts Receivable'], security: [{ bearerAuth: [] }],
    },
    preHandler: [requireEntityContext, requireAnyPermission(RECEIPT_EMAIL_PERMISSION)],
  }, async (request, reply) => {
    const { entityId, id } = request.params;
    const { tenantId, userId } = user(request);
    const language = request.body.language;
    const refused = await fastify.pg.transaction(async () => {
      await lockIdempotencyKey(fastify.pg, 'ar_receipt_email', entityId, id);
      const rc = (await fastify.pg.query(
        `SELECT r.id, r.receipt_number, r.receipt_date::text AS receipt_date, r.currency, r.status, r.amount::text AS amount,
                r.unapplied_amount::text AS unapplied, r.payment_method, r.reference, r.bounced_on::text AS bounced_on, c.name, c.name_ar, c.email
         FROM ar_receipt r JOIN customer c ON c.id = r.customer_id
         WHERE r.id = $1 AND r.legal_entity_id = $2`,
        [id, entityId]
      )).rows[0];
      if (!rc) return { status: 404 as const, body: refusal('receipt_not_found', 'Receipt not found') };
      if (rc.status !== 'POSTED') {
        return { status: 409 as const, body: refusal('receipt_email_not_posted', `Receipt ${rc.receipt_number} is not posted`, { receipt: rc.receipt_number }) };
      }
      if (rc.bounced_on) {
        return { status: 409 as const, body: refusal('receipt_email_bounced', `The cheque on receipt ${rc.receipt_number} bounced on ${rc.bounced_on}`, { receipt: rc.receipt_number, date: rc.bounced_on }) };
      }
      const last = await receiptEmailState(fastify.pg, id);
      if (last?.status === 'PENDING') {
        return { status: 409 as const, body: refusal('receipt_email_pending', `Receipt ${rc.receipt_number} is already on its way to ${last.to}`, { receipt: rc.receipt_number, email: last.to }) };
      }
      const to = String(rc.email ?? '').trim();
      if (!to) return { status: 400 as const, body: refusal('customer_no_email', `${rc.name} has no email address: add one on the customer first`, { name: rc.name }) };
      const seller = (await fastify.pg.query("SELECT COALESCE(NULLIF(legal_name, ''), name) AS name FROM legal_entity WHERE id = $1", [entityId])).rows[0] as { name: string };
      const allocations = (await fastify.pg.query(
        `SELECT i.invoice_number, a.amount::text AS amount FROM ar_receipt_allocation a JOIN ar_invoice i ON i.id = a.invoice_id
         WHERE a.receipt_id = $1 ORDER BY i.invoice_number`,
        [id]
      )).rows;
      const email = receiptEmail({
        language, seller: seller.name, customer: { name: rc.name, nameAr: rc.name_ar },
        receipt: {
          number: rc.receipt_number, date: rc.receipt_date, currency: String(rc.currency).trim(), amount: rc.amount,
          unapplied: rc.unapplied, method: rc.payment_method, reference: rc.reference ?? null,
        },
        allocations: allocations.map((a) => ({ invoiceNumber: a.invoice_number, amount: a.amount })),
        attached: true,
      });
      // The voucher itself, as a PDF in the email's language.
      const pdf = await makePdf(request, () => receiptPdf(fastify.pg, entityId, id, language));
      if ('refused' in pdf) return { status: 503 as const, body: pdf.refused };
      const message = await fastify.pg.query(
        `INSERT INTO email_message (tenant_id, user_id, kind, to_address, subject, body_text, attachments)
         VALUES ($1, $2, 'customer_receipt', $3, $4, $5, $6) RETURNING id`,
        [tenantId, userId, to, email.subject, email.text, attachment(pdf.made)]
      );
      await fastify.pg.query(
        'UPDATE ar_receipt SET email_message_id = $2, emailed_to = $3, emailed_at = now(), emailed_by = $4, email_language = $5 WHERE id = $1',
        [id, message.rows[0].id, to, userId, language]
      );
      return null;
    });
    if (refused) return reply.code(refused.status).send(refused.body);
    return (await receiptEmailState(fastify.pg, id))!;
  });
}
