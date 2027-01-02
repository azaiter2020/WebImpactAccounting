/**
 * Items from CSV (item-import.ts reads the file):
 * - GET  /entities/:entityId/items/export: the company's items as CSV, in the import's columns
 * - GET  /entities/:entityId/items/import/sample: a sample file
 * - POST /entities/:entityId/items/import: check a file (dryRun) or add its items, all or none.
 *   Each needs a new code; the accounts it names (by code) must be the company's, active, open
 *   for posting and of the right type, as on the item form. A unit not yet used is added. A category
 *   (by code) must be the company's and active.
 */
import type { FastifyInstance } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { RefusalSchema, refusal } from '../../utils/refusal.js';
import { requirePermission } from '../../middleware/auth.js';
import { requireEntityContext } from '../../middleware/tenant-context.js';
import { lockIdempotencyKey } from '../../services/idempotency.js';
import { toCsv } from '../../utils/csv-table.js';
import { newStockItemAccounts } from './default-accounts.js';
import { ITEM_CSV_COLUMNS, itemsFromCsv, sampleItemCsv, type ItemProblem, type ItemRow } from './item-import.js';

const IMPORT_TYPE = 'ITEMS';
const EntityParams = z.object({ entityId: z.guid() });
const ProblemSchema = z.object({
  line: z.number().int(), item: z.string(), code: z.string(), message: z.string(),
  details: z.record(z.string(), z.union([z.string(), z.number()])).optional(),
});
const PreviewSchema = z.object({
  code: z.string(), name: z.string(), nameAr: z.string().nullable(), itemType: z.string(), unit: z.string(),
  productionRole: z.string().nullable(), newUnit: z.boolean(), id: z.guid().optional(),
});
const ResultSchema = z.object({
  dryRun: z.boolean(), importId: z.guid().nullable(), fileName: z.string(), items: z.array(PreviewSchema), problems: z.array(ProblemSchema), existed: z.boolean(),
});
const ImportBody = z.object({
  fileName: z.string().trim().min(1).max(255),
  csv: z.string().min(1).max(4_000_000),
  dryRun: z.boolean().default(false),
  idempotencyKey: z.guid(),
});

type Preview = z.infer<typeof PreviewSchema>;
type Account = { id: string; code: string; account_type: string; is_active: boolean; blocked_for_posting: boolean };

/** Each account column, the account type it must be (as on the item form). */
const ACCOUNT_COLUMNS = [
  { field: 'inventoryAccount', key: 'inventory', label: 'inventory', type: 'ASSET', kind: 'an asset account', needed: 'asset' },
  { field: 'cogsAccount', key: 'cogs', label: 'cost of sales', type: 'EXPENSE', kind: 'an expense account', needed: 'expense' },
  { field: 'salesAccount', key: 'sales', label: 'sales', type: 'REVENUE', kind: 'a revenue account', needed: 'revenue' },
] as const;

export async function itemImportRoutes(app: FastifyInstance) {
  const fastify = app.withTypeProvider<ZodTypeProvider>();

  fastify.get('/entities/:entityId/items/export', {
    schema: { params: EntityParams, response: { 200: z.object({ csv: z.string(), count: z.number().int() }) }, tags: ['Inventory'], security: [{ bearerAuth: [] }] },
    preHandler: [requireEntityContext, requirePermission('inventory.item.read')],
  }, async (request) => {
    const rows = (await fastify.pg.query(
      `SELECT i.code, i.name, i.name_ar, i.barcode, lower(i.item_type) AS item_type, u.code AS unit, lower(i.production_role) AS role,
              inv.code AS inventory_account, cogs.code AS cogs_account, sales.code AS sales_account, ic.code AS category
       FROM item i JOIN uom u ON u.id = i.base_uom_id
       LEFT JOIN item_category ic ON ic.id = i.category_id
       LEFT JOIN account inv ON inv.id = i.inventory_account_id
       LEFT JOIN account cogs ON cogs.id = i.cogs_account_id
       LEFT JOIN account sales ON sales.id = i.sales_account_id
       WHERE i.legal_entity_id = $1 ORDER BY i.code`,
      [request.params.entityId]
    )).rows;
    return {
      csv: toCsv(ITEM_CSV_COLUMNS, rows.map((r) => [
        r.code, r.name, r.name_ar, r.barcode, r.item_type, r.unit, r.role, r.inventory_account, r.cogs_account, r.sales_account, r.category,
      ])),
      count: rows.length,
    };
  });

  fastify.get('/entities/:entityId/items/import/sample', {
    schema: { params: EntityParams, response: { 200: z.object({ csv: z.string() }) }, tags: ['Inventory'], security: [{ bearerAuth: [] }] },
    preHandler: [requireEntityContext, requirePermission('inventory.item.read')],
  }, async () => ({ csv: sampleItemCsv() }));

  fastify.post('/entities/:entityId/items/import', {
    schema: {
      params: EntityParams, body: ImportBody,
      response: { 200: ResultSchema, 201: ResultSchema, 400: RefusalSchema.extend({ problems: z.array(ProblemSchema).optional() }) },
      tags: ['Inventory'], security: [{ bearerAuth: [] }],
    },
    preHandler: [requireEntityContext, requirePermission('inventory.item.create')],
  }, async (request, reply) => {
    const { entityId } = request.params;
    const { fileName, csv, dryRun, idempotencyKey } = request.body;
    const { tenantId, userId } = request.tenantContext!;

    const earlier = async (client: { query: typeof fastify.pg.query }) => {
      const found = await client.query(
        'SELECT id, summary FROM data_import WHERE tenant_id = $1 AND idempotency_key = $2 AND import_type = $3 AND legal_entity_id = $4',
        [tenantId, idempotencyKey, IMPORT_TYPE, entityId]
      );
      const row = found.rows[0];
      return row ? { dryRun: false, importId: row.id as string, fileName: String(row.summary.fileName), items: row.summary.items as Preview[], problems: [], existed: true } : null;
    };
    if (!dryRun) {
      const again = await earlier(fastify.pg);
      if (again) return reply.code(200).send(again);
    }

    const parsed = itemsFromCsv(csv);
    const problems: ItemProblem[] = [...parsed.problems];
    const fail = (row: ItemRow, code: string, message: string, details: Record<string, string | number>) =>
      problems.push({ line: row.line, item: row.code, code, message, details });

    const accounts = new Map(((await fastify.pg.query(
      `SELECT a.id, a.code, a.account_type, a.is_active, a.blocked_for_posting FROM account a
       JOIN chart_of_accounts c ON c.id = a.chart_of_accounts_id WHERE c.legal_entity_id = $1 AND c.is_active`,
      [entityId]
    )).rows as Account[]).map((a) => [a.code.toLowerCase(), a]));
    const categories = new Map(((await fastify.pg.query(
      'SELECT id, code, is_active FROM item_category WHERE legal_entity_id = $1', [entityId]
    )).rows as Array<{ id: string; code: string; is_active: boolean }>).map((c) => [c.code.toLowerCase(), c]));
    const taken = new Set((await fastify.pg.query('SELECT lower(code) AS code FROM item WHERE legal_entity_id = $1', [entityId])).rows.map((r) => r.code as string));
    // The company's units, then the shared ones: the company's own wins, as on the item form.
    const units = new Map<string, string>();
    for (const u of (await fastify.pg.query(
      'SELECT id, code FROM uom WHERE legal_entity_id = $1 OR legal_entity_id IS NULL ORDER BY legal_entity_id NULLS FIRST', [entityId]
    )).rows) units.set(String(u.code).toLowerCase(), u.id);

    const ready: Array<{ row: ItemRow; ids: Record<'inventoryAccount' | 'cogsAccount' | 'salesAccount', string | null>; categoryId: string | null }> = [];
    for (const row of parsed.rows) {
      if (taken.has(row.code.toLowerCase())) { fail(row, 'item_code_taken', `An item with code ${row.code} already exists`, { code: row.code }); continue; }
      const ids = { inventoryAccount: null, cogsAccount: null, salesAccount: null } as Record<'inventoryAccount' | 'cogsAccount' | 'salesAccount', string | null>;
      let refused = false;
      for (const c of ACCOUNT_COLUMNS) {
        const code = row[c.field];
        if (!code) continue;
        const a = accounts.get(code.toLowerCase());
        const problem: [string, string, Record<string, string>] | null =
          !a ? ['item_import_account', `No account ${code} in this company's chart`, { account: code }]
          : !a.is_active ? ['setup_account_inactive', `The ${c.label} account ${a.code} is not active`, { setupAccount: c.key, account: a.code }]
          : a.blocked_for_posting ? ['account_blocked', `Account ${a.code} is blocked for posting`, { account: a.code }]
          : a.account_type !== c.type ? ['setup_account_type', `The ${c.label} account ${a.code} must be ${c.kind}`, { setupAccount: c.key, account: a.code, needed: c.needed }]
          : null;
        if (problem) { fail(row, ...problem); refused = true; break; }
        ids[c.field] = a!.id;
      }
      if (refused) continue;
      let categoryId: string | null = null;
      if (row.category) {
        const c = categories.get(row.category.toLowerCase());
        if (!c) { fail(row, 'item_import_category', `No item category ${row.category} in this company`, { category: row.category }); continue; }
        if (!c.is_active) { fail(row, 'item_category_inactive', `Item category ${c.code} is retired`, { category: c.code }); continue; }
        categoryId = c.id;
      }
      ready.push({ row, ids, categoryId });
    }
    problems.sort((a, b) => a.line - b.line);
    const preview = (row: ItemRow): Preview => ({
      code: row.code, name: row.name, nameAr: row.nameAr, itemType: row.itemType, unit: row.unit, productionRole: row.productionRole,
      newUnit: !units.has(row.unit.toLowerCase()),
    });
    const items = parsed.rows.map(preview);

    if (dryRun) return { dryRun: true, importId: null, fileName, items, problems, existed: false };
    if (problems.length > 0) {
      return reply.code(400).send({
        ...refusal('item_import_problems', `${problems.length} problem${problems.length === 1 ? '' : 's'}: nothing was added`, { count: problems.length }),
        problems,
      });
    }

    const saved = await fastify.pg.transaction(async (client) => {
      await lockIdempotencyKey(client, 'item_import', entityId, idempotencyKey);
      const again = await earlier(client);
      if (again) return again;
      const added: Preview[] = [];
      // As on the item form: a stock item without its own takes the company's inventory and cost of sales accounts.
      const usual = await newStockItemAccounts(client as never, entityId);
      for (const { row, ids, categoryId } of ready) {
        let unitId = units.get(row.unit.toLowerCase());
        if (!unitId) {
          unitId = (await client.query(
            'INSERT INTO uom (tenant_id, legal_entity_id, code, name) VALUES ($1, $2, $3, $3) RETURNING id', [tenantId, entityId, row.unit]
          )).rows[0].id as string;
          units.set(row.unit.toLowerCase(), unitId);
        }
        const inserted = await client.query(
          `INSERT INTO item (tenant_id, legal_entity_id, code, name, name_ar, barcode, item_type, valuation_method, base_uom_id,
             sales_account_id, cogs_account_id, inventory_account_id, standard_cost, is_active, production_role, category_id)
           VALUES ($1, $2, $3, $4, $5, $6, $7, 'WEIGHTED_AVERAGE', $8, $9, $10, $11, 0, true, $12, $13) RETURNING id`,
          [tenantId, entityId, row.code, row.name, row.nameAr, row.barcode, row.itemType, unitId,
            ids.salesAccount, ids.cogsAccount ?? (row.itemType === 'STOCK' ? usual.cogsAccountId : null),
            ids.inventoryAccount ?? (row.itemType === 'STOCK' ? usual.inventoryAccountId : null), row.productionRole, categoryId]
        );
        added.push({ ...preview(row), id: inserted.rows[0].id });
      }
      const importRow = await client.query(
        `INSERT INTO data_import (tenant_id, legal_entity_id, import_type, source_format, status, summary, idempotency_key, created_by)
         VALUES ($1, $2, $3, 'CSV', 'COMPLETED', $4, $5, $6) RETURNING id`,
        [tenantId, entityId, IMPORT_TYPE, JSON.stringify({ fileName, items: added }), idempotencyKey, userId]
      );
      return { dryRun: false, importId: importRow.rows[0].id as string, fileName, items: added, problems: [], existed: false };
    }).catch((error: unknown) => {
      // Added by someone else since the check.
      if ((error as { code?: string })?.code === '23505') return null;
      throw error;
    });
    if (!saved) return reply.code(400).send(refusal('item_import_changed', 'Items were added meanwhile: check the file again'));
    return reply.code(saved.existed ? 200 : 201).send(saved);
  });
}
