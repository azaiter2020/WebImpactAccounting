import type { FastifyInstance } from 'fastify';
import { notify, withdraw } from '../notifications/notify.js';

/**
 * Follow-up reminders. Each morning whoever has a follow-up due that day or before gets an in-app
 * notification, once per follow-up and due day (crm_activity still to do). Doing it, moving it to another
 * day, giving it to someone else or deleting it takes the reminder away (routes.ts).
 */
export const FOLLOW_UP_KIND = 'crm_follow_up';
export const followUpKey = (activityId: string) => `crm-follow-up:${activityId}`;

export async function runFollowUpReminders(fastify: FastifyInstance, options: { today: string; tenantId?: string }): Promise<Array<{ entityId: string; reminded: number; error?: string }>> {
  const entities = await fastify.pg.system.query(
    `SELECT le.tenant_id, le.id FROM legal_entity le JOIN tenant t ON t.id = le.tenant_id
      WHERE le.status = 'ACTIVE' AND t.status = 'ACTIVE' AND ($1::uuid IS NULL OR le.tenant_id = $1::uuid)
      ORDER BY le.tenant_id, le.id`, [options.tenantId ?? null]);
  const results: Array<{ entityId: string; reminded: number; error?: string }> = [];
  for (const { tenant_id: tenantId, id: entityId } of entities.rows as Array<{ tenant_id: string; id: string }>) {
    try {
      await fastify.pg.asTenant({ tenantId, entityId, correlationId: `crm-follow-ups:${options.today}` }, async () => {
        const due = (await fastify.pg.query(
          `SELECT a.id, a.kind, a.summary, a.day::text AS day, a.assigned_to, a.lead_id, a.opportunity_id, a.customer_id, COALESCE(l.name, o.title, c.name) AS name
             FROM crm_activity a JOIN "user" u ON u.id = a.assigned_to AND u.status = 'ACTIVE'
             LEFT JOIN crm_lead l ON l.id = a.lead_id LEFT JOIN crm_opportunity o ON o.id = a.opportunity_id LEFT JOIN customer c ON c.id = a.customer_id
            WHERE a.legal_entity_id = $1 AND a.done_at IS NULL AND a.day <= $2::date
              AND NOT EXISTS (SELECT 1 FROM notification n WHERE n.user_id = a.assigned_to AND n.dedupe_key = 'crm-follow-up:' || a.id)
            ORDER BY a.day, a.id`, [entityId, options.today])).rows as Array<{
              id: string; kind: string; summary: string; day: string; assigned_to: string; lead_id: string | null; opportunity_id: string | null; customer_id: string | null; name: string;
            }>;
        for (const a of due) {
          await withdraw(fastify.pg, followUpKey(a.id), [a.assigned_to]);
          await notify(fastify.pg, {
            tenantId, entityId, userIds: [a.assigned_to], kind: FOLLOW_UP_KIND,
            title: `Follow up: ${a.summary}`, body: `${a.name}, due ${a.day}`,
            data: { activityId: a.id, activityKind: a.kind, summary: a.summary, name: a.name, day: a.day, leadId: a.lead_id, opportunityId: a.opportunity_id, customerId: a.customer_id },
            dedupeKey: followUpKey(a.id),
          });
        }
        if (due.length > 0) results.push({ entityId, reminded: due.length });
      });
    } catch (error) {
      fastify.log.error({ err: error, tenantId, entityId }, 'Follow-up reminders failed');
      results.push({ entityId, reminded: 0, error: error instanceof Error ? error.message : String(error) });
    }
  }
  return results;
}
