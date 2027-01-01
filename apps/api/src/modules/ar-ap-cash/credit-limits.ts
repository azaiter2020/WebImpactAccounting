/**
 * Customer credit limits (migration 20261221110000). What a customer owes is what their posted
 * documents leave on the receivables account, in the company's currency, counted as the
 * receivables reconciliation counts it (partyBalance). A customer invoice that would take it
 * above the customer's limit is refused at posting, unless someone allowed to override says so;
 * the override is kept on the invoice. A limit of 0 means the customer has none.
 */
import type { FastifyInstance } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { Money, type MoneyInput } from '@impact-erp/domain';
import { requireAnyPermission, requirePermission } from '../../middleware/auth.js';
import { requireEntityContext } from '../../middleware/tenant-context.js';
import { RefusalSchema, refusal, type Refusal as RefusalBody } from '../../utils/refusal.js';
import { partyBalance } from './ar-ap-reconciliation.js';
import type { Queryable } from '../../plugins/queryable.js';
import { SEES_CREDIT } from '../../services/field-access.js';

export const OVERRIDE_PERMISSION = 'ar.credit.override';

export type CreditPosition = {
  currency: string;
  /** null: no limit. */
  limit: string | null;
  owed: string;
  /** The limit less what is owed (negative when over), or null without a limit. */
  available: string | null;
};

/** The position from a limit and what is owed. */
export function creditPosition(limit: MoneyInput, owed: MoneyInput, currency: string): CreditPosition {
  const hasLimit = Money.isPositive(limit);
  return {
    currency,
    limit: hasLimit ? Money.toString(Money.fromString(String(limit))) : null,
    owed: Money.toString(Money.fromString(String(owed))),
    available: hasLimit ? Money.toString(Money.sub(limit, owed)) : null,
  };
}

/** What owing `adding` more would come to, and by how much it would pass the limit (null when it would not). */
export function creditExcess(position: CreditPosition, adding: MoneyInput): { after: string; over: string | null } {
  const after = Money.add(position.owed, adding);
  if (position.limit === null || !Money.isPositive(adding)) return { after: Money.toString(after), over: null };
  const over = Money.sub(after, position.limit);
  return { after: Money.toString(after), over: Money.isPositive(over) ? Money.toString(over) : null };
}

/** The customer's position now; `lock` holds the customer row until the transaction ends (posting). */
export async function customerCredit(db: Queryable, entityId: string, customerId: string, options: { lock?: boolean } = {}) {
  const customer = (await db.query(
    `SELECT c.name, c.credit_limit::text AS credit_limit, trim(e.base_currency) AS currency
     FROM customer c JOIN legal_entity e ON e.id = c.legal_entity_id
     WHERE c.id = $1 AND c.legal_entity_id = $2${options.lock ? ' FOR UPDATE OF c' : ''}`,
    [customerId, entityId]
  )).rows[0] as { name: string; credit_limit: string | null; currency: string } | undefined;
  if (!customer) return null;
  const owed = await partyBalance(db, entityId, 'ar', customerId);
  return { name: customer.name, ...creditPosition(customer.credit_limit ?? '0', owed, customer.currency) };
}

/** The refusal for an invoice that would pass the limit. */
export function overLimitRefusal(name: string, position: CreditPosition, invoice: string, excess: { after: string; over: string }): RefusalBody {
  return {
    ...refusal('credit_limit_exceeded',
      `Posting this invoice would take ${name} to ${excess.after} ${position.currency}, ${excess.over} over their credit limit of ${position.limit} ${position.currency}`,
      { name, currency: position.currency, limit: position.limit ?? '0', owed: position.owed, invoice, after: excess.after, over: excess.over }),
    credit: { ...position, invoice, after: excess.after, over: excess.over },
  };
}

/** The same for someone who may not see credit limits: that it would pass the limit, without the figures. */
export const overHiddenLimitRefusal = (name: string): RefusalBody =>
  refusal('credit_limit_exceeded_hidden', `Posting this invoice would take ${name} over their credit limit`, { name });

const PositionSchema = z.object({
  currency: z.string(), limit: z.string().nullable(), owed: z.string(), available: z.string().nullable(),
});

export async function creditLimitRoutes(app: FastifyInstance) {
  const fastify = app.withTypeProvider<ZodTypeProvider>();

  /** What a customer owes against their limit (for the invoice and customer screens). */
  fastify.get('/entities/:entityId/customers/:id/credit', {
    schema: {
      params: z.object({ entityId: z.guid(), id: z.guid() }),
      response: { 200: PositionSchema, 404: RefusalSchema },
      tags: ['Accounts Receivable'], security: [{ bearerAuth: [] }],
    },
    preHandler: [requireEntityContext, requireAnyPermission('ar.customer.read', 'ar.invoice.read'), requirePermission(SEES_CREDIT)],
  }, async (request, reply) => {
    const found = await customerCredit(fastify.pg, request.params.entityId, request.params.id);
    if (!found) return reply.code(404).send(refusal('customer_not_found', 'Customer not found'));
    const { name: _name, ...position } = found;
    return position;
  });
}
