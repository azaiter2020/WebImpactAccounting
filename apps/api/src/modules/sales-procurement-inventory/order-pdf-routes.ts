/**
 * Purchase orders, sales orders (order confirmations) and sales quotations as PDFs
 * (order-pdf.ts), in English or Arabic, for whoever may read them. The emails that send them
 * carry the same files (order-email.ts, sales-quotations.ts).
 */
import type { FastifyInstance } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { RefusalSchema, refusal } from '../../utils/refusal.js';
import { requirePermission } from '../../middleware/auth.js';
import { requireEntityContext } from '../../middleware/tenant-context.js';
import { makePdf, sendPdf } from '../ar-ap-cash/pdf-reply.js';
import { tradePdf, type TradeKind } from './order-pdf.js';

const Params = z.object({ entityId: z.guid(), id: z.guid() });
const PdfQuery = z.object({ language: z.enum(['en', 'ar']).default('en') });

const DOCUMENTS: Array<{ kind: TradeKind; path: string; read: string; tag: string; notFound: [string, string] }> = [
  { kind: 'purchase', path: 'purchase-orders', read: 'purchase.order.read', tag: 'Purchasing', notFound: ['order_not_found', 'Order not found'] },
  { kind: 'sales', path: 'sales-orders', read: 'sales.order.read', tag: 'Sales', notFound: ['order_not_found', 'Order not found'] },
  { kind: 'quotation', path: 'sales-quotations', read: 'sales.quotation.read', tag: 'Sales', notFound: ['quotation_not_found', 'Quotation not found'] },
];

export async function orderPdfRoutes(app: FastifyInstance) {
  const fastify = app.withTypeProvider<ZodTypeProvider>();
  for (const document of DOCUMENTS) {
    fastify.get(`/entities/:entityId/${document.path}/:id/pdf`, {
      schema: {
        params: Params, querystring: PdfQuery, response: { 404: RefusalSchema, 503: RefusalSchema },
        tags: [document.tag], security: [{ bearerAuth: [] }],
      },
      preHandler: [requireEntityContext, requirePermission(document.read)],
    }, async (request, reply) => {
      const { entityId, id } = request.params;
      const result = await makePdf(request, () => tradePdf(fastify.pg, document.kind, entityId, id, request.query.language));
      if ('refused' in result) return reply.code(503).send(result.refused);
      if (!result.made) return reply.code(404).send(refusal(...document.notFound));
      return sendPdf(reply, result.made);
    });
  }
}
