/**
 * Price list prices from CSV (price-list-import.ts reads the file):
 * - GET  /entities/:entityId/price-lists/:listId/export: every price on the list as CSV, in the import's columns
 * - GET  /entities/:entityId/price-lists/import/sample: a sample file
 * - POST /entities/:entityId/price-lists/:listId/import: check a file (dryRun) or set its prices, all or none.
 *   Each row names an active item of the company by code; a price the list already has for that
 *   item and date is replaced, as when prices are set on the screen.
 */
import type { FastifyInstance } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { RefusalSchema, refusal } from '../../utils/refusal.js';
import { requirePermission } from '../../middleware/auth.js';
import { requireEntityContext } from '../../middleware/tenant-context.js';
import { lockIdempotencyKey } from '../../services/idempotency.js';
import { toCsv } from '../../utils/csv-table.js';
import { PRICE_CSV_COLUMNS, pricesFromCsv, samplePriceCsv, type PriceProblem, type PriceRow } from './price-list-import.js';

const IMPORT_TYPE = 'PRICE_LIST';
const EntityParams = z.object({ entityId: z.guid() });
const ListParams = z.object({ entityId: z.guid(), listId: z.guid() });
const ProblemSchema = z.object({
  line: z.number().int(), item: z.string(), code: z.string(), message: z.string(),
  details: z.record(z.string(), z.union([z.string(), z.number()])).optional(),
});
const PreviewSchema = z.object({
  itemCode: z.string(), itemName: z.string(), validFrom: z.string(), unitPrice: z.string(), replaces: z.string().nullable(),
});
const ResultSchema = z.object({
  dryRun: z.boolean(), importId: z.guid().nullable(), fileName: z.string(), prices: z.array(PreviewSchema), problems: z.array(ProblemSchema), existed: z.boolean(),
});
const ImportBody = z.object({
  fileName: z.string().trim().min(1).max(255),
  csv: z.string().min(1).max(4_000_000),
  dryRun: z.boolean().default(false),
  idempotencyKey: z.guid(),
});

type Preview = z.infer<typeof PreviewSchema>;
type Item = { id: string; code: string; name: string; is_active: boolean };

export async function priceListImportRoutes(app: FastifyInstance) {
  const fastify = app.withTypeProvider<ZodTypeProvider>();
  const listOf = async (entityId: string, listId: string) =>
    (await fastify.pg.query('SELECT id, code FROM price_list WHERE id = $1 AND legal_entity_id = $2', [listId, entityId])).rows[0] as
      { id: string; code: string } | undefined;

  fastify.get('/entities/:entityId/price-lists/import/sample', {
    schema: { params: EntityParams, response: { 200: z.object({ csv: z.string() }) }, tags: ['Sales'], security: [{ bearerAuth: [] }] },
    preHandler: [requireEntityContext, requirePermission('sales.price.read')],
  }, async () => ({ csv: samplePriceCsv() }));

  fastify.get('/entities/:entityId/price-lists/:listId/export', {
    schema: {
      params: ListParams, response: { 200: z.object({ csv: z.string(), count: z.number().int() }), 404: RefusalSchema },
      tags: ['Sales'], security: [{ bearerAuth: [] }],
    },
    preHandler: [requireEntityContext, requirePermission('sales.price.read')],
  }, async (request, reply) => {
    const { entityId, listId } = request.params;
    if (!(await listOf(entityId, listId))) return reply.code(404).send(refusal('price_list_not_found', 'Price list not found'));
    const rows = (await fastify.pg.query(
      `SELECT i.code, i.name, p.valid_from::text AS valid_from, p.unit_price::text AS unit_price
         FROM price_list_price p JOIN item i ON i.id = p.item_id
        WHERE p.price_list_id = $1 ORDER BY i.code, p.valid_from`,
      [listId]
    )).rows;
    return { csv: toCsv(PRICE_CSV_COLUMNS, rows.map((r) => [r.code, r.name, r.valid_from, r.unit_price])), count: rows.length };
  });

  fastify.post('/entities/:entityId/price-lists/:listId/import', {
    schema: {
      params: ListParams, body: ImportBody,
      response: { 200: ResultSchema, 201: ResultSchema, 400: RefusalSchema.extend({ problems: z.array(ProblemSchema).optional() }), 404: RefusalSchema },
      tags: ['Sales'], security: [{ bearerAuth: [] }],
    },
    preHandler: [requireEntityContext, requirePermission('sales.price.manage')],
  }, async (request, reply) => {
    const { entityId, listId } = request.params;
    const { fileName, csv, dryRun, idempotencyKey } = request.body;
    const { tenantId, userId } = request.tenantContext!;
    if (!(await listOf(entityId, listId))) return reply.code(404).send(refusal('price_list_not_found', 'Price list not found'));

    const earlier = async (client: { query: typeof fastify.pg.query }) => {
      const found = await client.query(
        `SELECT id, summary FROM data_import
          WHERE tenant_id = $1 AND idempotency_key = $2 AND import_type = $3 AND legal_entity_id = $4 AND summary->>'listId' = $5::text`,
        [tenantId, idempotencyKey, IMPORT_TYPE, entityId, listId]
      );
      const row = found.rows[0];
      return row ? { dryRun: false, importId: row.id as string, fileName: String(row.summary.fileName), prices: row.summary.prices as Preview[], problems: [], existed: true } : null;
    };
    if (!dryRun) {
      const again = await earlier(fastify.pg);
      if (again) return reply.code(200).send(again);
    }

    const parsed = pricesFromCsv(csv);
    const problems: PriceProblem[] = [...parsed.problems];
    const items = new Map(((await fastify.pg.query(
      'SELECT id, code, name, is_active FROM item WHERE legal_entity_id = $1', [entityId]
    )).rows as Item[]).map((i) => [i.code.toLowerCase(), i]));
    const standing = new Map(((await fastify.pg.query(
      'SELECT item_id, valid_from::text AS valid_from, unit_price::text AS unit_price FROM price_list_price WHERE price_list_id = $1', [listId]
    )).rows as Array<{ item_id: string; valid_from: string; unit_price: string }>).map((p) => [`${p.item_id}|${p.valid_from}`, p.unit_price]));

    const ready: Array<{ row: PriceRow; item: Item }> = [];
    for (const row of parsed.rows) {
      const item = items.get(row.itemCode.toLowerCase());
      if (!item) { problems.push({ line: row.line, item: row.itemCode, code: 'price_import_item', message: `No item ${row.itemCode} in this company`, details: { item: row.itemCode } }); continue; }
      if (!item.is_active) { problems.push({ line: row.line, item: row.itemCode, code: 'item_inactive', message: `Item ${item.code} is not active`, details: { item: item.code } }); continue; }
      ready.push({ row, item });
    }
    problems.sort((a, b) => a.line - b.line);
    const prices: Preview[] = ready.map(({ row, item }) => ({
      itemCode: item.code, itemName: item.name, validFrom: row.validFrom, unitPrice: row.unitPrice,
      replaces: standing.get(`${item.id}|${row.validFrom}`) ?? null,
    }));

    if (dryRun) return { dryRun: true, importId: null, fileName, prices, problems, existed: false };
    if (problems.length > 0) {
      return reply.code(400).send({
        ...refusal('price_import_problems', `${problems.length} problem${problems.length === 1 ? '' : 's'}: no price was set`, { count: problems.length }),
        problems,
      });
    }

    const saved = await fastify.pg.transaction(async (client) => {
      await lockIdempotencyKey(client, 'price_list_import', listId, idempotencyKey);
      const again = await earlier(client);
      if (again) return again;
      for (const { row, item } of ready) {
        await client.query(
          `INSERT INTO price_list_price (tenant_id, legal_entity_id, price_list_id, item_id, valid_from, unit_price, created_by)
           VALUES ($1,$2,$3,$4,$5,$6,$7)
           ON CONFLICT (price_list_id, item_id, valid_from) DO UPDATE SET unit_price = EXCLUDED.unit_price`,
          [tenantId, entityId, listId, item.id, row.validFrom, row.unitPrice, userId]
        );
      }
      await client.query('UPDATE price_list SET updated_at = now() WHERE id = $1', [listId]);
      const importRow = await client.query(
        `INSERT INTO data_import (tenant_id, legal_entity_id, import_type, source_format, status, summary, idempotency_key, created_by)
         VALUES ($1, $2, $3, 'CSV', 'COMPLETED', $4, $5, $6) RETURNING id`,
        [tenantId, entityId, IMPORT_TYPE, JSON.stringify({ fileName, listId, prices }), idempotencyKey, userId]
      );
      return { dryRun: false, importId: importRow.rows[0].id as string, fileName, prices, problems: [], existed: false };
    });
    return reply.code(saved.existed ? 200 : 201).send(saved);
  });
}
