/**
 * Asset counts (migration 20261224180000): a sheet for a day, for one branch or the whole company,
 * listing the assets not disposed of that should be there, each with where it was placed and who
 * held it that day (asset-placement.ts). The counter marks each FOUND, MISSING or DAMAGED, with a
 * note; someone who neither made nor last filled in the sheet completes it, once every asset has a
 * result. Nothing is posted: a missing or damaged asset is followed up by disposal or impairment.
 */
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { requirePermission } from '../../middleware/auth.js';
import { requireEntityContext } from '../../middleware/tenant-context.js';
import { parseRequest, isoDate } from '../../utils/request-validation.js';
import { refusal } from '../../utils/refusal.js';
import { Refusal } from '../ar-ap-cash/document-posting.js';
import { AssetRefused, VerificationListOut, VerificationOut } from './asset-schemas.js';
import { takeSeriesNumber } from '../ar-ap-cash/document-series.js';

/** A row as read: the columns these queries select, each typed where it is used. */
type Row = Partial<Record<'id' | 'verification_number' | 'verification_date' | 'status' | 'note' | 'branch_id' | 'branch_name' | 'branch_name_ar' | 'created_by' | 'counted_by' | 'edited_by_all' | 'created_at' | 'counted_at' | 'completed_at' | 'created_by_name' | 'counted_by_name' | 'completed_by_name' | 'assets' | 'checked' | 'problems' | 'line_number' | 'asset_id' | 'asset_number' | 'name' | 'asset_status' | 'book_value' | 'result' | 'employee_number' | 'custodian_name' | 'is_active' | 'custodian_id' | 'n', unknown>>;
type Queryable = { query: (text: string, params?: unknown[]) => Promise<{ rows: Row[] }> };

export const VERIFY_MANAGE = 'assets.verification.manage';
export const VERIFY_COMPLETE = 'assets.verification.complete';
export const RESULTS = ['FOUND', 'MISSING', 'DAMAGED'] as const;

const dateSchema = isoDate;
const SheetSchema = z.object({
  /** Empty: the next number of the company's asset count series. */
  verificationNumber: z.string().trim().max(50).default(''),
  verificationDate: dateSchema,
  branchId: z.string().uuid().nullable().optional(),
  note: z.string().trim().max(1000).optional(),
  idempotencyKey: z.string().min(1).max(255),
});
const LinesSchema = z.object({
  lines: z.array(z.object({
    assetId: z.string().uuid(),
    result: z.enum(RESULTS).nullable(),
    note: z.string().trim().max(500).nullable().optional(),
  })).min(1).max(5000),
});
const EntityParams = z.object({ entityId: z.string().uuid() });
const SheetParams = EntityParams.extend({ verificationId: z.string().uuid() });

const userName = (alias: string) =>
  `COALESCE(NULLIF(trim(concat_ws(' ', ${alias}.profile->>'firstName', ${alias}.profile->>'lastName')), ''), ${alias}.email)`;

const HEADER = `
  v.id, v.verification_number, v.verification_date::text AS verification_date, v.status, v.note, v.branch_id,
  b.name AS branch_name, b.name_ar AS branch_name_ar, v.created_by, v.counted_by, v.created_at, v.counted_at, v.completed_at,
  ${userName('cu')} AS created_by_name, ${userName('ku')} AS counted_by_name, ${userName('xu')} AS completed_by_name`;
const HEADER_JOINS = `
  LEFT JOIN branch b ON b.id = v.branch_id JOIN "user" cu ON cu.id = v.created_by
  LEFT JOIN "user" ku ON ku.id = v.counted_by LEFT JOIN "user" xu ON xu.id = v.completed_by`;

const headerOut = (h: Row) => ({
  id: h.id as string, number: h.verification_number as string, date: h.verification_date as string, status: h.status as string,
  note: (h.note as string | null) ?? null,
  branch: h.branch_id ? { id: h.branch_id as string, name: h.branch_name as string, nameAr: (h.branch_name_ar as string | null) ?? null } : null,
  createdBy: h.created_by_name as string, createdAt: h.created_at as string,
  countedBy: (h.counted_by_name as string | null) ?? null, countedAt: (h.counted_at as string | null) ?? null,
  completedBy: (h.completed_by_name as string | null) ?? null, completedAt: (h.completed_at as string | null) ?? null,
});

export async function assetVerificationRoutes(fastify: FastifyInstance): Promise<void> {
  const pg = fastify.pg as unknown as Queryable;

  async function readSheet(entityId: string, id: string) {
    const h = (await pg.query(`SELECT ${HEADER} FROM asset_verification v ${HEADER_JOINS} WHERE v.id = $1 AND v.legal_entity_id = $2`, [id, entityId])).rows[0];
    if (!h) return null;
    const lines = (await pg.query(
      `SELECT l.line_number, l.asset_id, f.asset_number, f.name, f.status AS asset_status, f.current_book_value::text AS book_value,
              l.result, l.note, b.name AS branch_name, b.name_ar AS branch_name_ar,
              e.employee_number, e.first_name || ' ' || e.last_name AS custodian_name
       FROM asset_verification_line l JOIN fixed_asset f ON f.id = l.asset_id
       LEFT JOIN branch b ON b.id = l.expected_branch_id LEFT JOIN payroll_employee e ON e.id = l.expected_custodian_id
       WHERE l.verification_id = $1 ORDER BY l.line_number`, [id]
    )).rows;
    const out = lines.map((l) => ({
      lineNumber: l.line_number as number, assetId: l.asset_id as string, assetNumber: l.asset_number as string, name: l.name as string,
      assetStatus: l.asset_status as string, bookValue: l.book_value as string,
      branch: l.branch_name ? { name: l.branch_name as string, nameAr: (l.branch_name_ar as string | null) ?? null } : null,
      custodian: l.custodian_name ? { number: l.employee_number as string, name: l.custodian_name as string } : null,
      result: (l.result as string | null) ?? null, note: (l.note as string | null) ?? null,
    }));
    const tally = (r: string | null) => out.filter((l) => l.result === r).length;
    return { ...headerOut(h), lines: out, totals: { assets: out.length, found: tally('FOUND'), missing: tally('MISSING'), damaged: tally('DAMAGED'), open: tally(null) } };
  }

  const refuse = (reply: FastifyReply, error: unknown) => {
    if (error instanceof Refusal) return reply.code(error.status).send(error.body);
    throw error;
  };

  const draftSheet = async (q: Queryable, entityId: string, id: string) => {
    const sheet = (await q.query('SELECT id, status, verification_number, created_by, counted_by, edited_by_all FROM asset_verification WHERE id = $1 AND legal_entity_id = $2 FOR UPDATE', [id, entityId])).rows[0];
    if (!sheet) throw new Refusal(404, refusal('asset_verification_not_found', 'Asset count not found'));
    if (sheet.status !== 'DRAFT') {
      throw new Refusal(409, refusal('asset_verification_not_draft', `Asset count ${sheet.verification_number} is ${String(sheet.status).toLowerCase()}: it cannot change`,
        { number: String(sheet.verification_number), status: String(sheet.status) }));
    }
    return sheet;
  };

  fastify.get('/entities/:entityId/asset-verifications', { schema: { response: { 200: VerificationListOut } }, preHandler: [requireEntityContext, requirePermission('assets.asset.read')] },
    async (request: FastifyRequest) => {
      const { entityId } = parseRequest(EntityParams, request.params, 'params');
      const rows = (await pg.query(
        `SELECT ${HEADER},
                (SELECT count(*) FROM asset_verification_line l WHERE l.verification_id = v.id)::int AS assets,
                (SELECT count(*) FROM asset_verification_line l WHERE l.verification_id = v.id AND l.result IS NOT NULL)::int AS checked,
                (SELECT count(*) FROM asset_verification_line l WHERE l.verification_id = v.id AND l.result IN ('MISSING', 'DAMAGED'))::int AS problems
         FROM asset_verification v ${HEADER_JOINS}
         WHERE v.legal_entity_id = $1 ORDER BY v.verification_date DESC, v.created_at DESC LIMIT 100`, [entityId]
      )).rows;
      return { verifications: rows.map((r) => ({ ...headerOut(r), assets: r.assets as number, checked: r.checked as number, problems: r.problems as number })) };
    });

  fastify.get('/entities/:entityId/asset-verifications/:verificationId', { schema: { response: { 200: VerificationOut, ...AssetRefused } }, preHandler: [requireEntityContext, requirePermission('assets.asset.read')] },
    async (request: FastifyRequest, reply: FastifyReply) => {
      const { entityId, verificationId } = parseRequest(SheetParams, request.params, 'params');
      const sheet = await readSheet(entityId, verificationId);
      if (!sheet) return reply.code(404).send(refusal('asset_verification_not_found', 'Asset count not found'));
      return sheet;
    });

  // A new sheet: the assets not disposed of, acquired by the day, placed at the branch that day (or all).
  fastify.post('/entities/:entityId/asset-verifications', { schema: { body: SheetSchema, response: { 200: VerificationOut, 201: VerificationOut, ...AssetRefused } }, preHandler: [requireEntityContext, requirePermission(VERIFY_MANAGE)] },
    async (request: FastifyRequest, reply: FastifyReply) => {
      const { entityId } = parseRequest(EntityParams, request.params, 'params');
      const body = (request.body as z.output<typeof SheetSchema>);
      const { tenantId, userId } = request.tenantContext!;
      try {
        const outcome = await fastify.pg.transaction(async (client) => {
          const q = client as unknown as Queryable;
          await q.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [`asset-verification:${entityId}:${body.idempotencyKey}`]);
          const again = (await q.query('SELECT id FROM asset_verification WHERE legal_entity_id = $1 AND idempotency_key = $2', [entityId, body.idempotencyKey])).rows[0];
          if (again) return { status: 200, id: again.id as string };
          const number = body.verificationNumber || await takeSeriesNumber(q as never, entityId, 'ASSET_COUNT', body.verificationDate) || '';
          if (!number) throw new Refusal(400, refusal('asset_verification_number_needed', 'Give the asset count a number: the company has no numbering series for asset counts'));
          if ((await q.query('SELECT 1 FROM asset_verification WHERE legal_entity_id = $1 AND verification_number = $2', [entityId, number])).rows[0]) {
            throw new Refusal(409, refusal('asset_verification_number_taken', `Asset count ${number} already exists`, { number }));
          }
          let branchName: string | null = null;
          if (body.branchId) {
            const branch = (await q.query('SELECT name, is_active FROM branch WHERE id = $1 AND legal_entity_id = $2', [body.branchId, entityId])).rows[0];
            if (!branch) throw new Refusal(400, refusal('record_other_company', `Branch ${body.branchId} is not one of this company's`, { record: 'branch', id: body.branchId }));
            branchName = String(branch.name);
          }
          const assets = (await q.query(
            `SELECT f.id, p.branch_id, p.custodian_id
             FROM fixed_asset f
             LEFT JOIN LATERAL (SELECT branch_id, custodian_id FROM fixed_asset_placement
                                WHERE asset_id = f.id AND effective_date <= $2::date ORDER BY effective_date DESC LIMIT 1) p ON true
             WHERE f.legal_entity_id = $1 AND f.status <> 'DISPOSED' AND f.acquisition_date <= $2::date
               AND ($3::uuid IS NULL OR p.branch_id = $3)
             ORDER BY f.asset_number`, [entityId, body.verificationDate, body.branchId ?? null]
          )).rows;
          if (assets.length === 0) {
            throw new Refusal(422, branchName
              ? refusal('asset_verification_nothing', `No asset is placed at ${branchName} on ${body.verificationDate}`, { branch: branchName, date: body.verificationDate })
              : refusal('asset_verification_nothing', `There is no asset to count on ${body.verificationDate}`, { branch: '', date: body.verificationDate }));
          }
          const made = (await q.query(
            `INSERT INTO asset_verification (tenant_id, legal_entity_id, verification_number, verification_date, branch_id, note, idempotency_key, created_by)
             VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING id`,
            [tenantId, entityId, number, body.verificationDate, body.branchId ?? null, body.note || null, body.idempotencyKey, userId]
          )).rows[0] as { id: string };
          await q.query(
            `INSERT INTO asset_verification_line (tenant_id, legal_entity_id, verification_id, line_number, asset_id, expected_branch_id, expected_custodian_id)
             SELECT $1, $2, $3, n, asset_id, branch_id, custodian_id FROM unnest($4::uuid[], $5::uuid[], $6::uuid[]) WITH ORDINALITY AS t(asset_id, branch_id, custodian_id, n)`,
            [tenantId, entityId, made.id, assets.map((a) => a.id), assets.map((a) => a.branch_id), assets.map((a) => a.custodian_id)]
          );
          return { status: 201, id: made.id };
        });
        return reply.code(outcome.status).send(await readSheet(entityId, outcome.id));
      } catch (error) {
        return refuse(reply, error);
      }
    });

  // What was found: a result (or none yet) and a note per asset on the sheet.
  fastify.put('/entities/:entityId/asset-verifications/:verificationId/lines', { schema: { body: LinesSchema, response: { 200: VerificationOut, ...AssetRefused } }, preHandler: [requireEntityContext, requirePermission(VERIFY_MANAGE)] },
    async (request: FastifyRequest, reply: FastifyReply) => {
      const { entityId, verificationId } = parseRequest(SheetParams, request.params, 'params');
      const body = (request.body as z.output<typeof LinesSchema>);
      const { userId } = request.tenantContext!;
      try {
        await fastify.pg.transaction(async (client) => {
          const q = client as unknown as Queryable;
          await draftSheet(q, entityId, verificationId);
          for (const line of body.lines) {
            const saved = await q.query('UPDATE asset_verification_line SET result = $1, note = $2 WHERE verification_id = $3 AND asset_id = $4 RETURNING id',
              [line.result, line.note || null, verificationId, line.assetId]);
            if (saved.rows.length === 0) throw new Refusal(400, refusal('asset_verification_not_on_sheet', 'That asset is not on this count', { asset: line.assetId }));
          }
          await q.query('UPDATE asset_verification SET counted_by = $1, counted_at = now() WHERE id = $2', [userId, verificationId]);
        });
        return reply.send(await readSheet(entityId, verificationId));
      } catch (error) {
        return refuse(reply, error);
      }
    });

  fastify.post('/entities/:entityId/asset-verifications/:verificationId/cancel', { schema: { response: { 200: VerificationOut, ...AssetRefused } }, preHandler: [requireEntityContext, requirePermission(VERIFY_MANAGE)] },
    async (request: FastifyRequest, reply: FastifyReply) => {
      const { entityId, verificationId } = parseRequest(SheetParams, request.params, 'params');
      try {
        await fastify.pg.transaction(async (client) => {
          const q = client as unknown as Queryable;
          await draftSheet(q, entityId, verificationId);
          await q.query(`UPDATE asset_verification SET status = 'CANCELLED' WHERE id = $1`, [verificationId]);
        });
        return reply.send(await readSheet(entityId, verificationId));
      } catch (error) {
        return refuse(reply, error);
      }
    });

  // Completing: every asset has a result, and whoever completes it neither made nor filled it in.
  fastify.post('/entities/:entityId/asset-verifications/:verificationId/complete', { schema: { response: { 200: VerificationOut, ...AssetRefused } }, preHandler: [requireEntityContext, requirePermission(VERIFY_COMPLETE)] },
    async (request: FastifyRequest, reply: FastifyReply) => {
      const { entityId, verificationId } = parseRequest(SheetParams, request.params, 'params');
      const { userId } = request.tenantContext!;
      try {
        await fastify.pg.transaction(async (client) => {
          const q = client as unknown as Queryable;
          const sheet = await draftSheet(q, entityId, verificationId);
          if (sheet.created_by === userId || sheet.counted_by === userId || (sheet.edited_by_all as string[]).includes(userId)) {
            throw new Refusal(403, refusal('sod_own_asset_verification', 'You made or filled in this asset count, so someone else must complete it'));
          }
          const open = (await q.query(
            `SELECT f.asset_number, count(*) OVER ()::int AS n FROM asset_verification_line l JOIN fixed_asset f ON f.id = l.asset_id
             WHERE l.verification_id = $1 AND l.result IS NULL ORDER BY l.line_number LIMIT 1`, [verificationId]
          )).rows[0];
          if (open) {
            throw new Refusal(409, refusal('asset_verification_unchecked', `${open.n} asset(s) have no result yet (first: ${open.asset_number})`, { count: Number(open.n), asset: String(open.asset_number) }));
          }
          await q.query(`UPDATE asset_verification SET status = 'COMPLETED', completed_by = $1, completed_at = now() WHERE id = $2`, [userId, verificationId]);
        });
        return reply.send(await readSheet(entityId, verificationId));
      } catch (error) {
        return refuse(reply, error);
      }
    });
}
