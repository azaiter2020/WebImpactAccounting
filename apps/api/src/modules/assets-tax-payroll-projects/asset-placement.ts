/**
 * Where a fixed asset sits (migration 20261224170000): its branch, department and cost centre, and the
 * employee looking after it (custodian), as dated moves. The latest move on or before a day is the
 * placement that day; depreciation tags its journal lines with the placement on the run date
 * (placementsOn), so the charge lands where the asset is.
 *
 * A move names the whole new placement (anything left out is cleared). It is refused for a disposed
 * asset, before the asset was acquired, on or before its last move, or on or before the last
 * depreciation or impairment posted for it (posted lines keep where it was then); each record must be this
 * company's and active, and something must change. Needs assets.asset.transfer.
 */
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { requirePermission } from '../../middleware/auth.js';
import { requireEntityContext } from '../../middleware/tenant-context.js';
import { foreignRecordProblem } from '../../services/company-records.js';
import { parseRequest, isoDate } from '../../utils/request-validation.js';
import { AssetRefused, PlacementListOut } from './asset-schemas.js';
import { refusal } from '../../utils/refusal.js';

type Queryable = { query: (text: string, params?: unknown[]) => Promise<{ rows: unknown[] }> };
type Text = string | null;
type Row = {
  id: string; effective_date: string; note: Text; created_at: string; created_name: Text;
  branch_id: Text; branch_name: Text; branch_name_ar: Text;
  department_id: Text; department_code: Text; department_name: Text; department_name_ar: Text;
  cost_center_id: Text; cost_center_code: Text; cost_center_name: Text; cost_center_name_ar: Text;
  custodian_id: Text; custodian_number: Text; custodian_name: Text;
};
type Last = { day: string; branch_id: Text; department_id: Text; cost_center_id: Text; custodian_id: Text };

export const ASSET_TRANSFER = 'assets.asset.transfer';
const DateText = isoDate;
const Id = z.string().uuid().nullable().optional();
const MoveSchema = z.object({
  effectiveDate: DateText,
  branchId: Id,
  departmentId: Id,
  costCenterId: Id,
  custodianId: Id,
  note: z.string().trim().max(500).optional(),
});
const Params = z.object({ entityId: z.string().uuid(), assetId: z.string().uuid() });

export type Placement = { branchId: string | null; departmentId: string | null; costCenterId: string | null };

/** One asset's placement on the day, to spread over the lines of its journal; nothing when never placed. */
export async function placementTags(db: Queryable, assetId: string, day: string): Promise<Partial<Placement>> {
  return (await placementsOn(db, [assetId], day)).get(assetId) ?? {};
}

/** Each asset's placement in force on the day (the latest move on or before it); assets never placed are left out. */
export async function placementsOn(db: Queryable, assetIds: string[], day: string): Promise<Map<string, Placement>> {
  if (assetIds.length === 0) return new Map();
  const rows = (await db.query(
    `SELECT DISTINCT ON (asset_id) asset_id, branch_id, department_id, cost_center_id
     FROM fixed_asset_placement WHERE asset_id = ANY($1::uuid[]) AND effective_date <= $2::date
     ORDER BY asset_id, effective_date DESC`,
    [assetIds, day]
  )).rows as Array<{ asset_id: string; branch_id: Text; department_id: Text; cost_center_id: Text }>;
  return new Map(rows.map((r) => [r.asset_id, { branchId: r.branch_id, departmentId: r.department_id, costCenterId: r.cost_center_id }]));
}

/** The SELECT of a placement row with the names of what it names (alias p). */
export const PLACEMENT_COLUMNS = `
  p.id, p.effective_date::text AS effective_date, p.note, p.created_at,
  p.branch_id, b.name AS branch_name, b.name_ar AS branch_name_ar,
  p.department_id, d.code AS department_code, d.name AS department_name, d.name_ar AS department_name_ar,
  p.cost_center_id, cc.code AS cost_center_code, cc.name AS cost_center_name, cc.name_ar AS cost_center_name_ar,
  p.custodian_id, e.employee_number AS custodian_number, e.first_name || ' ' || e.last_name AS custodian_name,
  COALESCE(NULLIF(trim(concat_ws(' ', u.profile->>'firstName', u.profile->>'lastName')), ''), u.email) AS created_name`;
export const PLACEMENT_JOINS = `
  LEFT JOIN branch b ON b.id = p.branch_id LEFT JOIN department d ON d.id = p.department_id
  LEFT JOIN cost_center cc ON cc.id = p.cost_center_id LEFT JOIN payroll_employee e ON e.id = p.custodian_id
  LEFT JOIN "user" u ON u.id = p.created_by`;

const named = (id: string | null, name: string | null, nameAr: string | null, code: string | null = null) =>
  (id ? { id, name: name ?? '', nameAr: nameAr ?? null, code } : null);

export const placementOf = (r: Row) => ({
  id: r.id, effectiveDate: r.effective_date, note: r.note ?? null, createdAt: r.created_at, createdBy: r.created_name ?? null,
  branch: named(r.branch_id, r.branch_name, r.branch_name_ar),
  department: named(r.department_id, r.department_name, r.department_name_ar, r.department_code),
  costCenter: named(r.cost_center_id, r.cost_center_name, r.cost_center_name_ar, r.cost_center_code),
  custodian: r.custodian_id ? { id: r.custodian_id, number: r.custodian_number, name: r.custodian_name } : null,
});

async function inactiveProblem(db: Queryable, body: z.infer<typeof MoveSchema>) {
  const checks: Array<[string | null | undefined, string, string]> = [
    [body.branchId, `SELECT name AS label, is_active FROM branch WHERE id = $1`, 'branch'],
    [body.departmentId, `SELECT COALESCE(code, name) AS label, is_active FROM department WHERE id = $1`, 'department'],
    [body.costCenterId, `SELECT code AS label, is_active FROM cost_center WHERE id = $1`, 'cost_center'],
    [body.custodianId, `SELECT first_name || ' ' || last_name AS label, employment_status = 'ACTIVE' AS is_active FROM payroll_employee WHERE id = $1`, 'employee'],
  ];
  for (const [id, sql, record] of checks) {
    if (!id) continue;
    const row = (await db.query(sql, [id])).rows[0] as { label: string; is_active: boolean };
    if (!row.is_active) return refusal('asset_placement_inactive', `${row.label} is no longer in use`, { record, name: row.label });
  }
  return null;
}

export async function assetPlacementRoutes(fastify: FastifyInstance): Promise<void> {
  const db = fastify.pg as unknown as Queryable;

  const history = async (assetId: string) => ((await db.query(
    `SELECT ${PLACEMENT_COLUMNS} FROM fixed_asset_placement p ${PLACEMENT_JOINS}
     WHERE p.asset_id = $1 ORDER BY p.effective_date DESC`, [assetId]
  )).rows as Row[]).map(placementOf);

  fastify.get('/entities/:entityId/assets/:assetId/placements',
    { schema: { response: { 200: PlacementListOut, ...AssetRefused } }, preHandler: [requireEntityContext, requirePermission('assets.asset.read')] },
    async (request: FastifyRequest, reply: FastifyReply) => {
      const { entityId, assetId } = parseRequest(Params, request.params, 'params');
      const asset = (await db.query('SELECT 1 FROM fixed_asset WHERE id = $1 AND legal_entity_id = $2', [assetId, entityId])).rows[0];
      if (!asset) return reply.code(404).send(refusal('asset_not_found', 'Asset not found'));
      return { placements: await history(assetId) };
    });

  fastify.post('/entities/:entityId/assets/:assetId/placements',
    { schema: { body: MoveSchema, response: { 201: PlacementListOut, ...AssetRefused } }, preHandler: [requireEntityContext, requirePermission(ASSET_TRANSFER)] },
    async (request: FastifyRequest, reply: FastifyReply) => {
      const { entityId, assetId } = parseRequest(Params, request.params, 'params');
      const body = (request.body as z.output<typeof MoveSchema>);
      const { tenantId, userId } = request.tenantContext!;
      const outcome = await fastify.pg.transaction(async (client) => {
        const q = client as unknown as Queryable;
        const asset = (await q.query(
          `SELECT asset_number, status, acquisition_date::text AS acquired FROM fixed_asset WHERE id = $1 AND legal_entity_id = $2 FOR UPDATE`,
          [assetId, entityId]
        )).rows[0] as { asset_number: string; status: string; acquired: string } | undefined;
        if (!asset) return { status: 404, body: refusal('asset_not_found', 'Asset not found') };
        if (asset.status === 'DISPOSED') {
          return { status: 409, body: refusal('asset_placement_disposed', `${asset.asset_number} has been disposed of`, { number: asset.asset_number }) };
        }
        if (body.effectiveDate < asset.acquired) {
          return { status: 400, body: refusal('asset_placement_before_acquired', `${asset.asset_number} was acquired on ${asset.acquired}`, { number: asset.asset_number, date: asset.acquired }) };
        }
        const last = (await q.query(
          `SELECT effective_date::text AS day, branch_id, department_id, cost_center_id, custodian_id
           FROM fixed_asset_placement WHERE asset_id = $1 ORDER BY effective_date DESC LIMIT 1`, [assetId]
        )).rows[0] as Last | undefined;
        if (last && body.effectiveDate <= last.day) {
          return { status: 400, body: refusal('asset_placement_before_last', `${asset.asset_number} last moved on ${last.day}: a move must come after it`, { number: asset.asset_number, date: last.day }) };
        }
        const charged = (await q.query(
          `SELECT GREATEST(
             (SELECT max(r.run_date) FROM depreciation_line l JOIN depreciation_run r ON r.id = l.run_id WHERE l.asset_id = $1),
             (SELECT max(impairment_date) FROM asset_impairment WHERE asset_id = $1))::text AS day`, [assetId]
        )).rows[0] as { day: string | null };
        if (charged.day && body.effectiveDate <= charged.day) {
          return { status: 400, body: refusal('asset_placement_depreciated', `${asset.asset_number} has depreciation or impairment posted up to ${charged.day}: a move must come after it`, { number: asset.asset_number, date: charged.day }) };
        }
        const next = { branch_id: body.branchId ?? null, department_id: body.departmentId ?? null, cost_center_id: body.costCenterId ?? null, custodian_id: body.custodianId ?? null };
        const before = last ?? { branch_id: null, department_id: null, cost_center_id: null, custodian_id: null };
        if ((Object.keys(next) as Array<keyof typeof next>).every((k) => next[k] === before[k])) {
          return { status: 400, body: refusal('asset_placement_unchanged', `${asset.asset_number} is already placed there`, { number: asset.asset_number }) };
        }
        const foreign = await foreignRecordProblem(q as never, entityId, [
          ['branch', body.branchId], ['department', body.departmentId], ['costCenter', body.costCenterId], ['employee', body.custodianId],
        ]);
        if (foreign) return { status: 400, body: foreign };
        const inactive = await inactiveProblem(q, body);
        if (inactive) return { status: 400, body: inactive };
        await q.query(
          `INSERT INTO fixed_asset_placement (tenant_id, legal_entity_id, asset_id, effective_date, branch_id, department_id, cost_center_id, custodian_id, note, created_by)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)`,
          [tenantId, entityId, assetId, body.effectiveDate, next.branch_id, next.department_id, next.cost_center_id, next.custodian_id, body.note || null, userId]
        );
        return { status: 201, body: null };
      });
      if (outcome.body) return reply.code(outcome.status).send(outcome.body);
      return reply.code(201).send({ placements: await history(assetId) });
    });
}
