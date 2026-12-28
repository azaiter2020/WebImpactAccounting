import type { FastifyInstance } from 'fastify';
import type { PoolClient, QueryResult } from 'pg';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { engagementEndDate, engagementEndProblem, engagementExpiresAt } from '@impact-erp/domain';
import { requirePermission } from '../../middleware/auth.js';
import { refusal, RefusalSchema, type Refusal as RefusalBody } from '../../utils/refusal.js';
import { businessToday } from '../../utils/business-day.js';

/**
 * External auditor assignments. The external_auditor system role (migration
 * 20261208150000) reads like the auditor role and may approve unlocking a
 * locked period as external auditor (docs/phase-0/04 §7.3). It is assigned
 * only here, not through the roles of PUT/PATCH /users, because:
 *
 * - every assignment ends: an audit engagement has an end date (at most a year
 *   ahead; renew by assigning again);
 * - the external auditor is independent: they hold no other role in the tenant,
 *   and while they are the external auditor no other role can be given to them.
 */

export const EXTERNAL_AUDITOR_ROLE = 'external_auditor';
export const EXTERNAL_AUDITOR_ROLE_ID = 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaa0015';
const UserRefSchema = z.object({ id: z.string().uuid(), email: z.string().nullable() });

const AssignmentSchema = z.object({
  user: z.object({ id: z.string().uuid(), email: z.string(), firstName: z.string(), lastName: z.string(), status: z.string() }),
  endDate: z.string(),
  expiresAt: z.string(),
  active: z.boolean(),
  grantedBy: UserRefSchema,
  grantedAt: z.string(),
});

const ErrorSchema = RefusalSchema;

/** The engagement end problem (domain words) with its code. */
function endDateRefusal(problem: string): RefusalBody {
  if (problem.includes('in the past')) return refusal('engagement_end_past', problem);
  const most = /at most (\d+) days/.exec(problem);
  if (most) return refusal('engagement_end_too_far', problem, { days: Number(most[1]) });
  return refusal('engagement_end_not_date', problem);
}
const ParamsSchema = z.object({ userId: z.string().uuid() });
const AssignSchema = z.object({
  endDate: z.iso.date({ message: 'The end date must be a date (YYYY-MM-DD)' }),
});
const security = [{ bearerAuth: [] }];

const ASSIGNMENT_SQL = `
  SELECT u.id, u.email, u.status, u.profile, ra.expires_at, ra.granted_at, ra.granted_by, g.email AS granted_by_email
  FROM role_assignment ra
  JOIN "user" u ON u.id = ra.user_id
  LEFT JOIN "user" g ON g.id = ra.granted_by
  WHERE ra.tenant_id = $1 AND ra.role_id = '${EXTERNAL_AUDITOR_ROLE_ID}'`;

type AssignmentRow = {
  id: string; email: string; profile: { firstName?: string; lastName?: string } | null; status: string;
  expires_at: Date | string; granted_by: string; granted_by_email: string | null; granted_at: Date | string;
};

function toAssignment(row: AssignmentRow, now = new Date()) {
  const expires = new Date(row.expires_at);
  return {
    user: {
      id: row.id,
      email: row.email,
      firstName: row.profile?.firstName ?? '',
      lastName: row.profile?.lastName ?? '',
      status: row.status,
    },
    endDate: engagementEndDate(expires),
    expiresAt: expires.toISOString(),
    active: expires > now,
    grantedBy: { id: row.granted_by, email: row.granted_by_email ?? null },
    grantedAt: new Date(row.granted_at).toISOString(),
  };
}

/** True while the user is an (unexpired) external auditor of the tenant. */
export async function isExternalAuditor(db: { query: (text: string, params?: unknown[]) => Promise<QueryResult> }, tenantId: string, userId: string): Promise<boolean> {
  const result = await db.query(
    `SELECT 1 FROM role_assignment WHERE tenant_id = $1 AND user_id = $2 AND role_id = $3
       AND (expires_at IS NULL OR expires_at > now())`,
    [tenantId, userId, EXTERNAL_AUDITOR_ROLE_ID]
  );
  return result.rows.length > 0;
}

/** Registered inside the identity module's authenticated, tenant-scoped routes. */
export async function externalAuditorRoutes(app: FastifyInstance) {
  const fastify = app.withTypeProvider<ZodTypeProvider>();
  fastify.get('/external-auditors', {
    schema: { response: { 200: z.object({ externalAuditors: z.array(AssignmentSchema) }) }, tags: ['Roles'], security },
    preHandler: [requirePermission('identity.role.read')],
  }, async (request, reply) => {
    const result = await fastify.pg.query(`${ASSIGNMENT_SQL} ORDER BY ra.expires_at DESC, u.email`, [request.tenantContext!.tenantId]);
    reply.send({ externalAuditors: result.rows.map((r: AssignmentRow) => toAssignment(r)) });
  });

  fastify.put('/external-auditors/:userId', {
    schema: {
      params: ParamsSchema,
      body: AssignSchema,
      response: { 200: AssignmentSchema, 400: ErrorSchema, 403: ErrorSchema, 404: ErrorSchema, 409: ErrorSchema },
      tags: ['Roles'],
      security,
    },
    preHandler: [requirePermission('identity.role.assign')],
  }, async (request, reply) => {
    const { tenantId, userId: actorId } = request.tenantContext!;
    const { userId } = request.params;
    const { endDate } = request.body;

    if (userId === actorId) return reply.code(403).send(refusal('auditor_self', 'You cannot make yourself the external auditor'));
    const problem = engagementEndProblem(endDate, businessToday());
    if (problem) return reply.code(400).send(endDateRefusal(problem));

    const outcome = await fastify.pg.transaction(async (client: PoolClient) => {
      const member = await client.query(
        `SELECT u.id FROM "user" u
         JOIN membership m ON m.user_id = u.id AND m.tenant_id = $2 AND m.status = 'ACTIVE'
           AND (m.expires_at IS NULL OR m.expires_at > now())
         WHERE u.id = $1
         FOR UPDATE OF u`,
        [userId, tenantId]
      );
      if (member.rows.length === 0) return { status: 404 as const, refused: refusal('auditor_member_not_found', 'No active member of this tenant has that id') };

      // Independence: an external auditor holds no other role here.
      const others = await client.query(
        `SELECT DISTINCT r.name FROM role_assignment ra JOIN role r ON r.id = ra.role_id
         WHERE ra.user_id = $1 AND ra.tenant_id = $2 AND ra.role_id <> $3
           AND (ra.expires_at IS NULL OR ra.expires_at > now())
         ORDER BY r.name`,
        [userId, tenantId, EXTERNAL_AUDITOR_ROLE_ID]
      );
      if (others.rows.length > 0) {
        const names = others.rows.map((r: { name: string }) => r.name).join(', ');
        return { status: 409 as const, refused: refusal('auditor_other_roles', `An external auditor must hold no other role; this user holds ${names}`, { roles: names }) };
      }

      // Assigning again renews (or shortens) the engagement.
      await client.query(
        'DELETE FROM role_assignment WHERE user_id = $1 AND tenant_id = $2 AND role_id = $3',
        [userId, tenantId, EXTERNAL_AUDITOR_ROLE_ID]
      );
      await client.query(
        `INSERT INTO role_assignment (user_id, tenant_id, role_id, scope_type, granted_by, granted_at, expires_at)
         VALUES ($1, $2, $3, 'TENANT', $4, now(), $5)`,
        [userId, tenantId, EXTERNAL_AUDITOR_ROLE_ID, actorId, engagementExpiresAt(endDate)]
      );
      const row = await client.query(`${ASSIGNMENT_SQL} AND ra.user_id = $2`, [tenantId, userId]);
      return { status: 200 as const, assignment: toAssignment(row.rows[0]) };
    });

    if ('refused' in outcome) return reply.code(outcome.status).send(outcome.refused);
    reply.send(outcome.assignment);
  });

  fastify.delete('/external-auditors/:userId', {
    schema: { params: ParamsSchema, response: { 204: z.null(), 404: ErrorSchema }, tags: ['Roles'], security },
    preHandler: [requirePermission('identity.role.assign')],
  }, async (request, reply) => {
    const result = await fastify.pg.query(
      'DELETE FROM role_assignment WHERE user_id = $1 AND tenant_id = $2 AND role_id = $3',
      [request.params.userId, request.tenantContext!.tenantId, EXTERNAL_AUDITOR_ROLE_ID]
    );
    if (result.rowCount === 0) return reply.code(404).send(refusal('auditor_not_found', 'That user is not an external auditor of this tenant'));
    reply.code(204).send(null);
  });
}
