/**
 * Orders emailed to the other party, in English or Arabic, as plain text with
 * the same words as the printed order where they overlap (web i18n oprint.*
 * and print.*: purchase order / order confirmation, deliver to / from,
 * subtotal, tax, total): keep them in step.
 * - A purchase order goes to the supplier, kind 'supplier_purchase_order'.
 * - A sales order goes to the customer as an order confirmation, kind 'customer_sales_order'.
 * Each goes to the party's own address only, while the order is open (draft), with the
 * order as a PDF in the email's language (order-pdf.ts).
 */
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type { PoolClient } from 'pg';
import { z } from 'zod';
import { Money } from '@impact-erp/domain';
import { requirePermission } from '../../middleware/auth.js';
import { requireEntityContext } from '../../middleware/tenant-context.js';
import { parseRequest, orEmptyBody } from '../../utils/request-validation.js';
import { RefusalSchema, refusal } from '../../utils/refusal.js';
import { amount, type EmailLanguage } from '../ar-ap-cash/reminder-email.js';
import { EmailStateOut, OrderRefused } from './order-schemas.js';
import { quantity } from '../ar-ap-cash/invoice-email.js';
import { attachment, makePdf } from '../ar-ap-cash/pdf-reply.js';
import { tradePdf } from './order-pdf.js';

export type OrderEmailKind = 'purchase' | 'sales';
export type OrderEmailLine = {
  item: string; warehouse: string | null; quantity: string; unitPrice: string; discount: string; taxAmount: string; lineTotal: string;
};

const lineText = (words: { x: string; discount: string; tax: string; place: (w: string) => string }) =>
  (l: OrderEmailLine, currency: string, n: number) =>
    `${n}. ${l.item}: ${quantity(l.quantity)} ${words.x} ${amount(l.unitPrice)}`
    + (Money.isZero(l.discount) ? '' : ` - ${words.discount} ${amount(l.discount)}`)
    + (Money.isZero(l.taxAmount) ? '' : ` + ${words.tax} ${amount(l.taxAmount)}`)
    + ` = ${amount(l.lineTotal)} ${currency}`
    + (l.warehouse ? ` (${words.place(l.warehouse)})` : '');

const TEXT = {
  en: {
    purchase: {
      title: 'Purchase order',
      subject: (number: string, company: string) => `Purchase order ${number} from ${company}`,
      intro: (number: string, date: string) => `Please supply the goods below under our purchase order ${number} dated ${date}.`,
      line: lineText({ x: 'x', discount: 'discount', tax: 'tax', place: (w) => `deliver to ${w}` }),
      close: (number: string) => `Please quote ${number} on your delivery note and invoice, and tell us at once if you cannot supply any line in full.`,
    },
    sales: {
      title: 'Order confirmation',
      subject: (number: string, company: string) => `Order confirmation ${number} from ${company}`,
      intro: (number: string, date: string) => `Thank you for your order. We confirm order ${number} dated ${date} as below.`,
      line: lineText({ x: 'x', discount: 'discount', tax: 'tax', place: (w) => `from ${w}` }),
      close: (number: string) => `Please quote ${number} in any message about this order, and tell us at once if anything above is not as you ordered.`,
    },
    dear: (name: string) => `Dear ${name},`,
    subtotal: 'Subtotal',
    tax: 'Tax',
    total: 'Total',
    companyTax: (id: string) => `Tax number: ${id}`,
    attached: { purchase: 'The purchase order is attached as a PDF.', sales: 'The order confirmation is attached as a PDF.' },
    signOff: 'Yours faithfully,',
  },
  ar: {
    purchase: {
      title: 'أمر شراء',
      subject: (number: string, company: string) => `أمر الشراء ${number} من ${company}`,
      intro: (number: string, date: string) => `يرجى توريد البضائع أدناه بموجب أمر الشراء رقم ${number} بتاريخ ${date}.`,
      line: lineText({ x: '×', discount: 'خصم', tax: 'ضريبة', place: (w) => `التسليم إلى ${w}` }),
      close: (number: string) => `يرجى ذكر الرقم ${number} على إشعار التسليم والفاتورة، وإبلاغنا فورًا إن تعذّر توريد أي بند كاملًا.`,
    },
    sales: {
      title: 'تأكيد طلبية',
      subject: (number: string, company: string) => `تأكيد الطلبية ${number} من ${company}`,
      intro: (number: string, date: string) => `نشكركم على طلبكم. نؤكد الطلبية رقم ${number} بتاريخ ${date} كما يلي.`,
      line: lineText({ x: '×', discount: 'خصم', tax: 'ضريبة', place: (w) => `من ${w}` }),
      close: (number: string) => `يرجى ذكر الرقم ${number} في أي مراسلة بشأن هذه الطلبية، وإبلاغنا فورًا إن كان أي مما سبق يخالف طلبكم.`,
    },
    dear: (name: string) => `السادة ${name} المحترمين،`,
    subtotal: 'المجموع قبل الضريبة',
    tax: 'الضريبة',
    total: 'المجموع',
    companyTax: (id: string) => `الرقم الضريبي: ${id}`,
    attached: { purchase: 'تجدون أمر الشراء مرفقاً بصيغة PDF.', sales: 'تجدون تأكيد الطلبية مرفقاً بصيغة PDF.' },
    signOff: 'وتفضلوا بقبول فائق الاحترام،',
  },
};

export function orderEmail(input: {
  kind: OrderEmailKind; language: EmailLanguage; company: { name: string; taxId: string | null };
  party: { name: string; nameAr: string | null };
  order: { number: string; date: string; currency: string; subtotal: string; tax: string; total: string };
  lines: OrderEmailLine[];
  /** The order goes with it as a PDF (order-pdf.ts). */
  attached?: boolean;
}): { subject: string; text: string } {
  const all = TEXT[input.language];
  const t = all[input.kind];
  const o = input.order;
  const name = input.language === 'ar' && input.party.nameAr ? input.party.nameAr : input.party.name;
  const money = (value: string) => `${amount(value)} ${o.currency}`;
  return {
    subject: t.subject(o.number, input.company.name),
    text: [
      `${t.title} ${o.number}`,
      '',
      all.dear(name),
      '',
      t.intro(o.number, o.date),
      '',
      ...input.lines.map((l, i) => t.line(l, o.currency, i + 1)),
      '',
      `${all.subtotal}: ${money(o.subtotal)}`,
      `${all.tax}: ${money(o.tax)}`,
      `${all.total}: ${money(o.total)}`,
      '',
      t.close(o.number),
      ...(input.attached ? [all.attached[input.kind]] : []),
      '',
      all.signOff,
      input.company.name,
      ...(input.company.taxId ? [all.companyTax(input.company.taxId)] : []),
    ].join('\n'),
  };
}

const KINDS = {
  purchase: {
    table: 'purchase_order', lineTable: 'purchase_order_line', path: 'purchase-orders', party: 'supplier', partyColumn: 'supplier_id',
    permission: 'purchase.order.create', outbox: 'supplier_purchase_order', discount: '0::numeric',
    noEmail: (name: string) => refusal('supplier_no_email', `${name} has no email address: add one on the supplier first`, { name }),
    pending: 'purchase_order_email_pending',
  },
  sales: {
    table: 'sales_order', lineTable: 'sales_order_line', path: 'sales-orders', party: 'customer', partyColumn: 'customer_id',
    permission: 'sales.order.create', outbox: 'customer_sales_order', discount: 'l.discount_amount',
    noEmail: (name: string) => refusal('customer_no_email', `${name} has no email address: add one on the customer first`, { name }),
    pending: 'sales_order_email_pending',
  },
} as const;

type EmailRow = { emailed_to: string; emailed_at: string | Date; emailed_by: string; email_language: string | null; status: string | null; by_name: string | null };
type Queryable = { query: (text: string, params?: unknown[]) => Promise<{ rows: EmailRow[] }> };

/** The order's latest email (to, at, by, language, outbox status), or null when never emailed. */
export async function orderEmailState(db: Queryable, kind: OrderEmailKind, orderId: string) {
  const row = (await db.query(
    `SELECT o.emailed_to, o.emailed_at, o.emailed_by, o.email_language, m.status,
            COALESCE(NULLIF(trim(concat_ws(' ', u.profile->>'firstName', u.profile->>'lastName')), ''), u.email) AS by_name
     FROM ${KINDS[kind].table} o LEFT JOIN "user" u ON u.id = o.emailed_by LEFT JOIN email_message m ON m.id = o.email_message_id
     WHERE o.id = $1 AND o.emailed_to IS NOT NULL`, [orderId]
  )).rows[0];
  if (!row) return null;
  return { to: row.emailed_to, at: new Date(row.emailed_at).toISOString(), by: { id: row.emailed_by, name: row.by_name ?? '' },
    language: (row.email_language ?? 'en') as 'en' | 'ar', status: row.status ?? null };
}

const EmailBody = z.object({ language: z.enum(['en', 'ar']).default('en') });
const OrderParams = z.object({ entityId: z.string().uuid(), orderId: z.string().uuid() });
type Outcome = { status: number; body: Record<string, unknown> };

export async function orderEmailRoutes(fastify: FastifyInstance) {
  const pg = fastify.pg as unknown as Queryable;
  for (const kind of ['purchase', 'sales'] as const) {
    const k = KINDS[kind];
    // Email an open order to the party's address (no other), in English or Arabic; one email waiting at a time.
    fastify.post(`/entities/:entityId/${k.path}/:orderId/email`, {
      schema: { body: orEmptyBody(EmailBody), response: { 200: EmailStateOut, ...OrderRefused, 503: RefusalSchema } },
      preHandler: [requireEntityContext, requirePermission(k.permission)],
    }, async (request: FastifyRequest, reply: FastifyReply) => {
      const { entityId, orderId } = parseRequest(OrderParams, request.params, 'params');
      const { language } = (request.body as z.output<typeof EmailBody>);
      const { tenantId, userId } = request.tenantContext!;
      const outcome: Outcome | null = await fastify.pg.transaction(async (client: PoolClient) => {
        const o = (await client.query(
          `SELECT o.order_number, o.order_date::text AS order_date, o.currency, o.status, o.subtotal::text AS subtotal, o.tax_amount::text AS tax_amount,
                  o.total_amount::text AS total_amount, p.name, p.name_ar, p.email
             FROM ${k.table} o JOIN ${k.party} p ON p.id = o.${k.partyColumn} WHERE o.id = $1 AND o.legal_entity_id = $2 FOR UPDATE OF o`, [orderId, entityId]
        )).rows[0];
        if (!o) return { status: 404, body: refusal('order_not_found', 'Order not found') };
        if (o.status !== 'DRAFT') {
          return { status: 409, body: refusal('order_not_open', `Order ${o.order_number} is ${String(o.status).toLowerCase()} already`, { number: o.order_number, status: o.status }) };
        }
        const last = await orderEmailState(client as unknown as Queryable, kind, orderId);
        if (last?.status === 'PENDING') {
          return { status: 409, body: refusal(k.pending, `Order ${o.order_number} is already on its way to ${last.to}`, { number: o.order_number, email: last.to }) };
        }
        const to = String(o.email ?? '').trim();
        if (!to) return { status: 400, body: k.noEmail(o.name) };
        const company = (await client.query(
          "SELECT COALESCE(NULLIF(legal_name, ''), name) AS name, NULLIF(tax_id, '') AS tax_id FROM legal_entity WHERE id = $1", [entityId]
        )).rows[0] as { name: string; tax_id: string | null };
        const lines = (await client.query(
          `SELECT i.code, i.name, w.code AS warehouse_code, w.name AS warehouse_name, l.quantity::text AS quantity, l.unit_price::text AS unit_price,
                  ${k.discount}::text AS discount_amount, l.tax_amount::text AS tax_amount, l.line_total::text AS line_total
             FROM ${k.lineTable} l JOIN item i ON i.id = l.item_id LEFT JOIN warehouse w ON w.id = l.warehouse_id
            WHERE l.order_id = $1 ORDER BY l.line_number`, [orderId]
        )).rows;
        const email = orderEmail({
          kind, language, company: { name: company.name, taxId: company.tax_id }, party: { name: o.name, nameAr: o.name_ar },
          order: { number: o.order_number, date: o.order_date, currency: String(o.currency).trim(), subtotal: o.subtotal, tax: o.tax_amount, total: o.total_amount },
          lines: lines.map((l) => ({ item: `${l.code} ${l.name}`, warehouse: l.warehouse_code ? `${l.warehouse_code} ${l.warehouse_name}` : null,
            quantity: l.quantity, unitPrice: l.unit_price, discount: l.discount_amount, taxAmount: l.tax_amount, lineTotal: l.line_total })),
          attached: true,
        });
        // The order itself, as a PDF in the email's language.
        const pdf = await makePdf(request, () => tradePdf(client, kind, entityId, orderId, language));
        if ('refused' in pdf) return { status: 503, body: pdf.refused };
        const message = (await client.query(
          'INSERT INTO email_message (tenant_id, user_id, kind, to_address, subject, body_text, attachments) VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING id',
          [tenantId, userId, k.outbox, to, email.subject, email.text, attachment(pdf.made)]
        )).rows[0];
        await client.query(
          `UPDATE ${k.table} SET email_message_id = $2, emailed_to = $3, emailed_at = now(), emailed_by = $4, email_language = $5, updated_at = now() WHERE id = $1`,
          [orderId, message.id, to, userId, language]
        );
        return null;
      });
      if (outcome) return reply.code(outcome.status).send(outcome.body);
      return orderEmailState(pg, kind, orderId);
    });
  }
}
