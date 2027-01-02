/**
 * The accounts and tax codes the company's invoices take when nobody chooses others (migration 20270106090000):
 * income, expense and tax for customer and supplier invoices, and the inventory and cost of sales accounts a new
 * stock item gets. An item's own, where it names one, come first. The forms fill them in; what is saved on an invoice
 * is what the form showed, so changing these changes no invoice already made.
 */
import type { FastifyInstance } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { requirePermission } from '../../middleware/auth.js';
import { requireEntityContext } from '../../middleware/tenant-context.js';
import { RefusalSchema, refusal } from '../../utils/refusal.js';
import { itemAccountsProblem } from './inventory-routes.js';
import type { Queryable } from '../../plugins/queryable.js';

const account = z.guid().nullable();
const DefaultAccounts = z.object({
  salesAccountId: account, salesTaxAccountId: account, salesTaxCodeId: account,
  purchaseAccountId: account, purchaseTaxAccountId: account, purchaseTaxCodeId: account,
  inventoryAccountId: account, cogsAccountId: account,
});
const DefaultAccountsOut = DefaultAccounts.extend({
  /** Active stock items, never moved, without an inventory or cost of sales account: what `fillItems` would complete. */
  itemsWithoutAccounts: z.number().int(),
});
const SavedOut = DefaultAccountsOut.extend({ itemsFilled: z.number().int() });
const Body = DefaultAccounts.extend({
  /** Also give the inventory and cost of sales accounts to the stock items that have none. */
  fillItems: z.boolean().default(false),
});
const EntityParams = z.object({ entityId: z.guid() });

/** A stock item that has moved keeps its inventory account, even none: what it holds was posted without one. */
const INCOMPLETE = `legal_entity_id = $1 AND item_type = 'STOCK' AND is_active AND (inventory_account_id IS NULL OR cogs_account_id IS NULL)
  AND NOT EXISTS (SELECT 1 FROM inventory_movement m WHERE m.item_id = item.id)`;

async function readDefaults(pg: Queryable, entityId: string): Promise<z.infer<typeof DefaultAccountsOut>> {
  const row = (await pg.query('SELECT * FROM default_accounts WHERE legal_entity_id = $1', [entityId])).rows[0] ?? {};
  const items = (await pg.query(`SELECT COUNT(*)::int AS n FROM item WHERE ${INCOMPLETE}`, [entityId])).rows[0];
  return {
    salesAccountId: row.sales_account_id ?? null, salesTaxAccountId: row.sales_tax_account_id ?? null, salesTaxCodeId: row.sales_tax_code_id ?? null,
    purchaseAccountId: row.purchase_account_id ?? null, purchaseTaxAccountId: row.purchase_tax_account_id ?? null, purchaseTaxCodeId: row.purchase_tax_code_id ?? null,
    inventoryAccountId: row.inventory_account_id ?? null, cogsAccountId: row.cogs_account_id ?? null,
    itemsWithoutAccounts: items.n,
  };
}

/** The inventory and cost of sales accounts a new stock item gets where it names none (an account since made inactive is not given). */
export async function newStockItemAccounts(pg: Queryable, entityId: string): Promise<{ inventoryAccountId: string | null; cogsAccountId: string | null }> {
  const row = (await pg.query(`SELECT i.id AS inventory_account_id, c.id AS cogs_account_id FROM default_accounts d
     LEFT JOIN account i ON i.id = d.inventory_account_id AND i.is_active LEFT JOIN account c ON c.id = d.cogs_account_id AND c.is_active
     WHERE d.legal_entity_id = $1`, [entityId])).rows[0];
  return { inventoryAccountId: row?.inventory_account_id ?? null, cogsAccountId: row?.cogs_account_id ?? null };
}

export async function defaultAccountRoutes(app: FastifyInstance) {
  const fastify = app.withTypeProvider<ZodTypeProvider>();
  const security = [{ bearerAuth: [] }];

  // Read by everyone who may choose an account on a form.
  fastify.get('/entities/:entityId/default-accounts', {
    schema: { params: EntityParams, response: { 200: DefaultAccountsOut }, tags: ['Accounting'], security },
    preHandler: [requireEntityContext, requirePermission('accounting.coa.read')],
  }, async (request) => readDefaults(fastify.pg as never, request.params.entityId));

  fastify.put('/entities/:entityId/default-accounts', {
    schema: { params: EntityParams, body: Body, response: { 200: SavedOut, 400: RefusalSchema, 403: RefusalSchema }, tags: ['Accounting'], security },
    preHandler: [requireEntityContext, requirePermission('accounting.coa.manage')],
  }, async (request, reply) => {
    const { entityId } = request.params;
    const { fillItems, ...chosen } = request.body;
    const { tenantId, userId } = request.tenantContext!;
    if (fillItems && !request.user!.permissions.includes('inventory.item.create')) {
      return reply.code(403).send(refusal('default_accounts_items_not_allowed', 'You may not change items: save without giving the items these accounts'));
    }
    const problem = await itemAccountsProblem(fastify.pg, entityId, chosen);
    if (problem) return reply.code(400).send(problem);
    // The answer is sent after the transaction ends: a reply sent inside it releases the connection before COMMIT.
    const itemsFilled = await fastify.pg.transaction(async () => {
      await fastify.pg.query(
        `INSERT INTO default_accounts (legal_entity_id, tenant_id, updated_by, sales_account_id, sales_tax_account_id, sales_tax_code_id,
           purchase_account_id, purchase_tax_account_id, purchase_tax_code_id, inventory_account_id, cogs_account_id)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)
         ON CONFLICT (legal_entity_id) DO UPDATE SET sales_account_id = EXCLUDED.sales_account_id, sales_tax_account_id = EXCLUDED.sales_tax_account_id,
           sales_tax_code_id = EXCLUDED.sales_tax_code_id, purchase_account_id = EXCLUDED.purchase_account_id,
           purchase_tax_account_id = EXCLUDED.purchase_tax_account_id, purchase_tax_code_id = EXCLUDED.purchase_tax_code_id,
           inventory_account_id = EXCLUDED.inventory_account_id, cogs_account_id = EXCLUDED.cogs_account_id,
           updated_by = EXCLUDED.updated_by, updated_at = now()`,
        [entityId, tenantId, userId, chosen.salesAccountId, chosen.salesTaxAccountId, chosen.salesTaxCodeId, chosen.purchaseAccountId,
          chosen.purchaseTaxAccountId, chosen.purchaseTaxCodeId, chosen.inventoryAccountId, chosen.cogsAccountId]
      );
      if (!fillItems || (!chosen.inventoryAccountId && !chosen.cogsAccountId)) return 0;
      const filled = await fastify.pg.query(
        `UPDATE item SET inventory_account_id = COALESCE(inventory_account_id, $2::uuid), cogs_account_id = COALESCE(cogs_account_id, $3::uuid), updated_at = NOW()
         WHERE ${INCOMPLETE} AND ((inventory_account_id IS NULL AND $2::uuid IS NOT NULL) OR (cogs_account_id IS NULL AND $3::uuid IS NOT NULL))`,
        [entityId, chosen.inventoryAccountId, chosen.cogsAccountId]
      );
      return filled.rowCount ?? 0;
    });
    return reply.code(200).send({ ...await readDefaults(fastify.pg as never, entityId), itemsFilled });
  });
}
