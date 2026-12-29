/**
 * Opening balances: what a company brings with it when it starts (migration 20261230090000).
 * - GET    /entities/:entityId/opening-balances: the files loaded, and what the clearing accounts hold
 * - GET    /entities/:entityId/opening-balances/sample?kind=: a sample file
 * - GET    /entities/:entityId/opening-balances/:batchId: a file's rows
 * - POST   /entities/:entityId/opening-balances: check a file (dryRun) or keep it as a draft, all or none
 * - POST   /entities/:entityId/opening-balances/:batchId/post: someone else posts it (checked again first)
 * - DELETE /entities/:entityId/opening-balances/:batchId: drops a draft
 * Bank, loan, equity and other balances come in by a journal against the same clearing account
 * (journal-import-routes.ts); when all is in, the clearing account is at zero.
 */
import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { RefusalSchema, refusal } from '../../utils/refusal.js';
import { isoDate } from '../../utils/request-validation.js';
import { personNameSql } from '../../utils/person-name.js';
import { requirePermission } from '../../middleware/auth.js';
import { requireEntityContext } from '../../middleware/tenant-context.js';
import { lockIdempotencyKey } from '../../services/idempotency.js';
import { Refusal } from '../ar-ap-cash/document-posting.js';
import { checkOpening, type Db, type OpeningInput } from './opening-balance-check.js';
import { OPENING_KINDS, openingSample, type OpeningKind } from './opening-balance-csv.js';
import { postOpening } from './opening-balance-posting.js';

const Kind = z.enum(OPENING_KINDS);
const EntityParams = z.object({ entityId: z.guid() });
const BatchParams = EntityParams.extend({ batchId: z.guid() });
const Person = z.object({ id: z.guid(), name: z.string().nullable() });
const BatchSchema = z.object({
  id: z.guid(), kind: Kind, openingDate: z.string(), fileName: z.string(), rowCount: z.number().int(), total: z.string(), status: z.enum(['DRAFT', 'POSTED']),
  clearingAccount: z.object({ id: z.guid(), code: z.string(), nameEn: z.string(), nameAr: z.string().nullable() }),
  createdBy: Person, createdAt: z.string(), postedBy: Person.nullable(), postedAt: z.string().nullable(),
  journals: z.array(z.object({ id: z.guid(), number: z.string() })),
});
const RowSchema = z.object({
  line: z.number().int(), reference: z.string(), name: z.string(), date: z.string().nullable(), dueDate: z.string().nullable(), currency: z.string(), amount: z.string(),
  quantity: z.string().nullable(), depreciation: z.string().nullable(), total: z.string(),
});
const ProblemSchema = z.object({
  line: z.number().int(), subject: z.string(), code: z.string(), message: z.string(), details: z.record(z.string(), z.union([z.string(), z.number()])).optional(),
});
const LoadedSchema = z.object({ dryRun: z.boolean(), batchId: z.guid().nullable(), currency: z.string(), total: z.string(), rows: z.array(RowSchema), problems: z.array(ProblemSchema), existed: z.boolean() });
const Refused = RefusalSchema.extend({ problems: z.array(ProblemSchema).optional() });
const refusals = { 400: Refused, 403: Refused, 404: Refused, 409: Refused, 422: Refused };
const LoadBody = z.object({
  kind: Kind, openingDate: isoDate, clearingAccountId: z.guid(), fileName: z.string().trim().min(1).max(255), csv: z.string().min(1).max(4_000_000),
  dryRun: z.boolean().default(false), idempotencyKey: z.guid(),
});

const SELECT = `
  SELECT b.id, b.kind, b.opening_date::text AS opening_date, b.file_name, b.row_count, b.total::text AS total, b.status, b.clearing_account_id, b.csv,
         a.code, a.name_en, a.name_ar, b.created_by, ${personNameSql('b.created_by')} AS created_by_name, b.created_at, b.posted_by, ${personNameSql('b.posted_by')} AS posted_by_name, b.posted_at,
         COALESCE((SELECT json_agg(json_build_object('id', h.id, 'number', h.journal_number) ORDER BY h.journal_number) FROM journal_header h WHERE h.id = ANY(b.journal_ids)), '[]') AS journals
  FROM opening_balance_batch b JOIN account a ON a.id = b.clearing_account_id
  WHERE b.legal_entity_id = $1`;
type OpeningDraft = { kind: OpeningKind; opening_date: string; clearing_account_id: string; csv: string };
type BatchRow = {
  id: string; kind: OpeningKind; opening_date: string; file_name: string; row_count: number; total: string; status: 'DRAFT' | 'POSTED'; clearing_account_id: string; csv: string;
  code: string; name_en: string; name_ar: string | null; created_by: string; created_by_name: string | null; created_at: Date; posted_by: string | null;
  posted_by_name: string | null; posted_at: Date | null; journals: Array<{ id: string; number: string }>;
};
const batchOf = (r: BatchRow): z.infer<typeof BatchSchema> => ({
  id: r.id, kind: r.kind, openingDate: r.opening_date, fileName: r.file_name, rowCount: r.row_count, total: r.total, status: r.status,
  clearingAccount: { id: r.clearing_account_id, code: r.code, nameEn: r.name_en, nameAr: r.name_ar ?? null },
  createdBy: { id: r.created_by, name: r.created_by_name ?? null }, createdAt: new Date(r.created_at).toISOString(),
  postedBy: r.posted_by ? { id: r.posted_by, name: r.posted_by_name ?? null } : null, postedAt: r.posted_at ? new Date(r.posted_at).toISOString() : null, journals: r.journals,
});

type Kept = Array<z.infer<typeof RowSchema>>;
const hasProblems = (problems: Array<z.infer<typeof ProblemSchema>>) => new Refusal(400, {
  ...refusal('opening_problems', `${problems.length} problem${problems.length === 1 ? '' : 's'}: nothing was saved`, { count: problems.length }), problems,
});

export async function openingBalanceRoutes(app: FastifyInstance) {
  const fastify = app.withTypeProvider<ZodTypeProvider>();
  const db = () => fastify.pg as unknown as Db;
  const docs = { tags: ['Journals'], security: [{ bearerAuth: [] }] };
  const inputOf = (request: FastifyRequest, entityId: string, b: OpeningDraft): OpeningInput => ({
    tenantId: request.tenantContext!.tenantId, entityId, kind: b.kind, openingDate: b.opening_date, clearingAccountId: b.clearing_account_id, csv: b.csv,
  });

  fastify.get('/entities/:entityId/opening-balances', {
    schema: {
      params: EntityParams, ...docs,
      response: { 200: z.object({ currency: z.string(), batches: z.array(BatchSchema), clearing: z.array(z.object({ id: z.guid(), code: z.string(), nameEn: z.string(), nameAr: z.string().nullable(), balance: z.string() })) }) },
    },
    preHandler: [requireEntityContext, requirePermission('accounting.journal.read')],
  }, async (request) => {
    const { entityId } = request.params;
    const batches = ((await db().query(`${SELECT} ORDER BY b.created_at DESC, b.id LIMIT 200`, [entityId])).rows as BatchRow[]).map(batchOf);
    // Debit less credit on every posted journal: what is still to come in (or was put in twice).
    const clearing = (await db().query(
      `SELECT a.id, a.code, a.name_en AS "nameEn", a.name_ar AS "nameAr",
              (SELECT COALESCE(SUM(l.debit_func - l.credit_func), 0)::numeric(19,4)::text FROM journal_line l JOIN journal_header h ON h.id = l.journal_id
                WHERE l.account_id = a.id AND h.legal_entity_id = $1 AND h.posted_at IS NOT NULL) AS balance
       FROM account a WHERE a.id IN (SELECT clearing_account_id FROM opening_balance_batch WHERE legal_entity_id = $1) ORDER BY a.code`, [entityId]
    )).rows as Array<{ id: string; code: string; nameEn: string; nameAr: string | null; balance: string }>;
    const currency = ((await db().query('SELECT base_currency FROM legal_entity WHERE id = $1', [entityId])).rows[0] as { base_currency: string }).base_currency.trim();
    return { currency, batches, clearing };
  });

  fastify.get('/entities/:entityId/opening-balances/sample', {
    schema: { params: EntityParams, querystring: z.object({ kind: Kind }), response: { 200: z.object({ csv: z.string() }) }, ...docs },
    preHandler: [requireEntityContext, requirePermission('accounting.journal.read')],
  }, async (request) => ({ csv: openingSample(request.query.kind) }));

  fastify.get('/entities/:entityId/opening-balances/:batchId', {
    schema: { params: BatchParams, response: { 200: BatchSchema.extend({ rows: z.array(RowSchema), problems: z.array(ProblemSchema) }), ...refusals }, ...docs },
    preHandler: [requireEntityContext, requirePermission('accounting.journal.read')],
  }, async (request, reply) => {
    const { entityId, batchId } = request.params;
    const row = (await db().query(`${SELECT} AND b.id = $2`, [entityId, batchId])).rows[0] as BatchRow | undefined;
    if (!row) return reply.code(404).send(refusal('opening_not_found', 'Opening balance file not found'));
    // A draft is checked as it stands now. Once posted its documents exist, so its rows are what was kept.
    if (row.status === 'POSTED') {
      const kept = ((await db().query('SELECT rows FROM opening_balance_batch WHERE id = $1', [batchId])).rows[0] as { rows: Kept }).rows;
      return { ...batchOf(row), rows: kept, problems: [] };
    }
    try {
      const { preview, problems } = await checkOpening(db(), inputOf(request, entityId, row));
      return { ...batchOf(row), rows: preview, problems };
    } catch (error) {
      if (error instanceof Refusal) return reply.code(error.status as 400).send(error.body as z.infer<typeof Refused>);
      throw error;
    }
  });

  fastify.post('/entities/:entityId/opening-balances', {
    schema: { params: EntityParams, body: LoadBody, response: { 200: LoadedSchema, 201: LoadedSchema, ...refusals }, ...docs },
    preHandler: [requireEntityContext, requirePermission('accounting.journal.create')],
  }, async (request, reply) => {
    const { entityId } = request.params;
    const { dryRun, idempotencyKey, ...body } = request.body;
    const { tenantId, userId } = request.tenantContext!;
    try {
      const saved = await fastify.pg.transaction(async (client) => {
        const pg = client as unknown as Db;
        if (!dryRun) {
          await lockIdempotencyKey(client, 'opening_balance', entityId, idempotencyKey);
          const again = (await pg.query(`SELECT b.id, b.rows, b.total::text AS total, trim(e.base_currency) AS currency FROM opening_balance_batch b JOIN legal_entity e ON e.id = b.legal_entity_id
             WHERE b.legal_entity_id = $1 AND b.idempotency_key = $2`, [entityId, idempotencyKey])).rows[0] as
            { id: string; rows: Kept; total: string; currency: string } | undefined;
          if (again) return { dryRun, batchId: again.id as string | null, currency: again.currency, total: again.total, rows: again.rows, problems: [], existed: true };
        }
        const checked = await checkOpening(pg, { tenantId, entityId, ...body });
        const result = { dryRun, batchId: null as string | null, currency: checked.currency, total: checked.total, rows: checked.preview, problems: checked.problems, existed: false };
        if (dryRun) return result;
        if (checked.problems.length > 0) throw hasProblems(checked.problems);
        result.batchId = ((await pg.query(
          `INSERT INTO opening_balance_batch (tenant_id, legal_entity_id, kind, opening_date, clearing_account_id, file_name, csv, rows, row_count, total, idempotency_key, created_by)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12) RETURNING id`,
          [tenantId, entityId, body.kind, body.openingDate, body.clearingAccountId, body.fileName, body.csv, JSON.stringify(checked.preview), checked.preview.length, checked.total, idempotencyKey, userId]
        )).rows[0] as { id: string }).id;
        return result;
      });
      return await reply.code(dryRun || saved.existed ? 200 : 201).send(saved);
    } catch (error) {
      if (error instanceof Refusal) return reply.code(error.status as 400).send(error.body as z.infer<typeof Refused>);
      throw error;
    }
  });

  fastify.post('/entities/:entityId/opening-balances/:batchId/post', {
    schema: { params: BatchParams, response: { 200: BatchSchema, ...refusals }, ...docs },
    preHandler: [requireEntityContext, requirePermission('accounting.journal.approve')],
  }, async (request, reply) => {
    const { entityId, batchId } = request.params;
    const { userId } = request.tenantContext!;
    try {
      await fastify.pg.transaction(async (client) => {
        const pg = client as unknown as Db;
        // One file of a company at a time: two drafts may hold the same records.
        await lockIdempotencyKey(client, 'opening_balance_post', entityId, 'post');
        const row = (await pg.query(
          `SELECT id, kind, opening_date::text AS opening_date, clearing_account_id, csv, file_name, status, created_by
           FROM opening_balance_batch WHERE id = $1 AND legal_entity_id = $2 FOR UPDATE`, [batchId, entityId]
        )).rows[0] as (OpeningDraft & { id: string; file_name: string; status: string; created_by: string }) | undefined;
        if (!row) throw new Refusal(404, refusal('opening_not_found', 'Opening balance file not found'));
        if (row.status === 'POSTED') return;
        if (row.created_by === userId) throw new Refusal(403, refusal('sod_own_opening', 'You loaded this file, so someone else must post it'));
        const checked = await checkOpening(pg, inputOf(request, entityId, row));
        if (checked.problems.length > 0) throw hasProblems(checked.problems);
        const journals = await postOpening(fastify, request, entityId,
          { id: row.id, kind: row.kind, openingDate: row.opening_date, clearingAccountId: row.clearing_account_id, createdBy: row.created_by, fileName: row.file_name }, checked);
        await pg.query(
          `UPDATE opening_balance_batch SET status = 'POSTED', posted_by = $2, posted_at = now(), journal_ids = $3::uuid[], rows = $4, total = $5 WHERE id = $1`,
          [batchId, userId, journals, JSON.stringify(checked.preview), checked.total]
        );
      });
      return batchOf((await db().query(`${SELECT} AND b.id = $2`, [entityId, batchId])).rows[0] as BatchRow);
    } catch (error) {
      if (error instanceof Refusal) return reply.code(error.status as 400).send(error.body as z.infer<typeof Refused>);
      throw error;
    }
  });

  fastify.delete('/entities/:entityId/opening-balances/:batchId', {
    schema: { params: BatchParams, response: { 204: z.null(), ...refusals }, ...docs },
    preHandler: [requireEntityContext, requirePermission('accounting.journal.create')],
  }, async (request, reply) => {
    const { entityId, batchId } = request.params;
    const gone = (await db().query("DELETE FROM opening_balance_batch WHERE id = $1 AND legal_entity_id = $2 AND status = 'DRAFT' RETURNING id", [batchId, entityId])).rows[0];
    if (gone) return reply.code(204).send(null);
    const there = (await db().query('SELECT file_name FROM opening_balance_batch WHERE id = $1 AND legal_entity_id = $2', [batchId, entityId])).rows[0] as { file_name: string } | undefined;
    return there
      ? reply.code(409).send(refusal('opening_posted', `The file ${there.file_name} is posted: it cannot be changed`, { file: there.file_name }))
      : reply.code(404).send(refusal('opening_not_found', 'Opening balance file not found'));
  });
}
