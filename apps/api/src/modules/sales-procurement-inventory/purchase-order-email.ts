/**
 * A purchase order emailed to the supplier, in English or Arabic, as plain
 * text with the same words as the printed order where they overlap (web i18n
 * poprint.* and print.*: purchase order, deliver to, subtotal, tax, total):
 * keep them in step. POST /purchase-orders/:id/email queues it on the outbox
 * as kind 'supplier_purchase_order' to the supplier's own address only.
 */
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type { PoolClient } from 'pg';
import { z } from 'zod';
import { Money } from '@impact-erp/domain';
import { requirePermission } from '../../middleware/auth.js';
import { requireEntityContext } from '../../middleware/tenant-context.js';
import { parseRequest } from '../../utils/request-validation.js';
import { refusal } from '../../utils/refusal.js';
import { amount, type EmailLanguage } from '../ar-ap-cash/reminder-email.js';
import { quantity } from '../ar-ap-cash/invoice-email.js';

export type PurchaseOrderEmailLine = { item: string; deliverTo: string | null; quantity: string; unitPrice: string; taxAmount: string; lineTotal: string };

const TEXT = {
  en: {
    title: 'Purchase order',
    subject: (number: string, buyer: string) => `Purchase order ${number} from ${buyer}`,
    dear: (name: string) => `Dear ${name},`,
    intro: (number: string, date: string) => `Please supply the goods below under our purchase order ${number} dated ${date}.`,
    line: (l: PurchaseOrderEmailLine, currency: string, n: number) =>
      `${n}. ${l.item}: ${quantity(l.quantity)} x ${amount(l.unitPrice)}${Money.isZero(l.taxAmount) ? '' : ` + tax ${amount(l.taxAmount)}`} = ${amount(l.lineTotal)} ${currency}`
      + (l.deliverTo ? ` (deliver to ${l.deliverTo})` : ''),
    subtotal: 'Subtotal',
    tax: 'Tax',
    total: 'Total',
    quote: (number: string) => `Please quote ${number} on your delivery note and invoice, and tell us at once if you cannot supply any line in full.`,
    buyerTax: (id: string) => `Tax number: ${id}`,
    signOff: 'Yours faithfully,',
  },
  ar: {
    title: 'أمر شراء',
    subject: (number: string, buyer: string) => `أمر الشراء ${number} من ${buyer}`,
    dear: (name: string) => `السادة ${name} المحترمين،`,
    intro: (number: string, date: string) => `يرجى توريد البضائع أدناه بموجب أمر الشراء رقم ${number} بتاريخ ${date}.`,
    line: (l: PurchaseOrderEmailLine, currency: string, n: number) =>
      `${n}. ${l.item}: ${quantity(l.quantity)} × ${amount(l.unitPrice)}${Money.isZero(l.taxAmount) ? '' : ` + ضريبة ${amount(l.taxAmount)}`} = ${amount(l.lineTotal)} ${currency}`
      + (l.deliverTo ? ` (التسليم إلى ${l.deliverTo})` : ''),
    subtotal: 'المجموع قبل الضريبة',
    tax: 'الضريبة',
    total: 'المجموع',
    quote: (number: string) => `يرجى ذكر الرقم ${number} على إشعار التسليم والفاتورة، وإبلاغنا فورًا إن تعذّر توريد أي بند كاملًا.`,
    buyerTax: (id: string) => `الرقم الضريبي: ${id}`,
    signOff: 'وتفضلوا بقبول فائق الاحترام،',
  },
};

export function purchaseOrderEmail(input: {
  language: EmailLanguage; buyer: { name: string; taxId: string | null };
  supplier: { name: string; nameAr: string | null };
  order: { number: string; date: string; currency: string; subtotal: string; tax: string; total: string };
  lines: PurchaseOrderEmailLine[];
}): { subject: string; text: string } {
  const t = TEXT[input.language];
  const o = input.order;
  const name = input.language === 'ar' && input.supplier.nameAr ? input.supplier.nameAr : input.supplier.name;
  const money = (value: string) => `${amount(value)} ${o.currency}`;
  return {
    subject: t.subject(o.number, input.buyer.name),
    text: [
      `${t.title} ${o.number}`,
      '',
      t.dear(name),
      '',
      t.intro(o.number, o.date),
      '',
      ...input.lines.map((l, i) => t.line(l, o.currency, i + 1)),
      '',
      `${t.subtotal}: ${money(o.subtotal)}`,
      `${t.tax}: ${money(o.tax)}`,
      `${t.total}: ${money(o.total)}`,
      '',
      t.quote(o.number),
      '',
      t.signOff,
      input.buyer.name,
      ...(input.buyer.taxId ? [t.buyerTax(input.buyer.taxId)] : []),
    ].join('\n'),
  };
}

type EmailRow = { emailed_to: string; emailed_at: string | Date; emailed_by: string; email_language: string | null; status: string | null; by_name: string | null };
type Queryable = { query: (text: string, params?: unknown[]) => Promise<{ rows: EmailRow[] }> };

/** The order's latest email (to, at, by, language, outbox status), or null when never emailed. */
export async function purchaseOrderEmailState(db: Queryable, orderId: string) {
  const row = (await db.query(
    `SELECT o.emailed_to, o.emailed_at, o.emailed_by, o.email_language, m.status,
            COALESCE(NULLIF(trim(concat_ws(' ', u.profile->>'firstName', u.profile->>'lastName')), ''), u.email) AS by_name
     FROM purchase_order o LEFT JOIN "user" u ON u.id = o.emailed_by LEFT JOIN email_message m ON m.id = o.email_message_id
     WHERE o.id = $1 AND o.emailed_to IS NOT NULL`, [orderId]
  )).rows[0];
  if (!row) return null;
  return { to: row.emailed_to as string, at: new Date(row.emailed_at as string).toISOString(), by: { id: row.emailed_by as string, name: (row.by_name ?? '') as string },
    language: (row.email_language ?? 'en') as 'en' | 'ar', status: (row.status ?? null) as string | null };
}

const EmailBody = z.object({ language: z.enum(['en', 'ar']).default('en') });
const OrderParams = z.object({ entityId: z.string().uuid(), orderId: z.string().uuid() });
type Outcome = { status: number; body: Record<string, unknown> };

export async function purchaseOrderEmailRoutes(fastify: FastifyInstance) {
  const pg = fastify.pg as unknown as Queryable;
  // Email an open purchase order to the supplier's address (no other), in English or Arabic; one email waiting at a time.
  fastify.post('/entities/:entityId/purchase-orders/:orderId/email', {
    preHandler: [requireEntityContext, requirePermission('purchase.order.create')],
  }, async (request: FastifyRequest, reply: FastifyReply) => {
    const { entityId, orderId } = parseRequest(OrderParams, request.params, 'params');
    const { language } = parseRequest(EmailBody, request.body ?? {});
    const { tenantId, userId } = request.tenantContext!;
    const outcome: Outcome | null = await fastify.pg.transaction(async (client: PoolClient) => {
      const o = (await client.query(
        `SELECT o.order_number, o.order_date::text AS order_date, o.currency, o.status, o.subtotal::text AS subtotal, o.tax_amount::text AS tax_amount,
                o.total_amount::text AS total_amount, s.name, s.name_ar, s.email
           FROM purchase_order o JOIN supplier s ON s.id = o.supplier_id WHERE o.id = $1 AND o.legal_entity_id = $2 FOR UPDATE OF o`, [orderId, entityId]
      )).rows[0];
      if (!o) return { status: 404, body: refusal('order_not_found', 'Order not found') };
      if (o.status !== 'DRAFT') {
        return { status: 409, body: refusal('order_not_open', `Order ${o.order_number} is ${String(o.status).toLowerCase()} already`, { number: o.order_number, status: o.status }) };
      }
      const last = await purchaseOrderEmailState(client as unknown as Queryable, orderId);
      if (last?.status === 'PENDING') {
        return { status: 409, body: refusal('purchase_order_email_pending', `Order ${o.order_number} is already on its way to ${last.to}`,
          { number: o.order_number, email: last.to }) };
      }
      const to = String(o.email ?? '').trim();
      if (!to) return { status: 400, body: refusal('supplier_no_email', `${o.name} has no email address: add one on the supplier first`, { name: o.name }) };
      const buyer = (await client.query(
        "SELECT COALESCE(NULLIF(legal_name, ''), name) AS name, NULLIF(tax_id, '') AS tax_id FROM legal_entity WHERE id = $1", [entityId]
      )).rows[0] as { name: string; tax_id: string | null };
      const lines = (await client.query(
        `SELECT i.code, i.name, w.code AS warehouse_code, w.name AS warehouse_name, l.quantity::text AS quantity, l.unit_price::text AS unit_price,
                l.tax_amount::text AS tax_amount, l.line_total::text AS line_total
           FROM purchase_order_line l JOIN item i ON i.id = l.item_id LEFT JOIN warehouse w ON w.id = l.warehouse_id
          WHERE l.order_id = $1 ORDER BY l.line_number`, [orderId]
      )).rows;
      const email = purchaseOrderEmail({
        language, buyer: { name: buyer.name, taxId: buyer.tax_id }, supplier: { name: o.name, nameAr: o.name_ar },
        order: { number: o.order_number, date: o.order_date, currency: String(o.currency).trim(), subtotal: o.subtotal, tax: o.tax_amount, total: o.total_amount },
        lines: lines.map((l) => ({ item: `${l.code} ${l.name}`, deliverTo: l.warehouse_code ? `${l.warehouse_code} ${l.warehouse_name}` : null,
          quantity: l.quantity, unitPrice: l.unit_price, taxAmount: l.tax_amount, lineTotal: l.line_total })),
      });
      const message = (await client.query(
        `INSERT INTO email_message (tenant_id, user_id, kind, to_address, subject, body_text) VALUES ($1, $2, 'supplier_purchase_order', $3, $4, $5) RETURNING id`,
        [tenantId, userId, to, email.subject, email.text]
      )).rows[0];
      await client.query(
        `UPDATE purchase_order SET email_message_id = $2, emailed_to = $3, emailed_at = now(), emailed_by = $4, email_language = $5, updated_at = now() WHERE id = $1`,
        [orderId, message.id, to, userId, language]
      );
      return null;
    });
    if (outcome) return reply.code(outcome.status).send(outcome.body);
    return purchaseOrderEmailState(pg, orderId);
  });
}
