/**
 * The people to deal with at a customer or supplier (migration 20261225090000): name, job title, email,
 * phone and a note. At most one is the main contact; making another the main one takes it from the
 * first. Read and changed under the customer's or supplier's own read and update permissions.
 * Documents are still emailed to the customer's or supplier's own address.
 */
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { requirePermission } from '../../middleware/auth.js';
import { requireEntityContext } from '../../middleware/tenant-context.js';
import { parseRequest } from '../../utils/request-validation.js';
import { refusal } from '../../utils/refusal.js';
import { ContactListOut, ContactOut, PartyRefused } from './party-schemas.js';

const KINDS = {
  customers: { column: 'customer_id', table: 'customer', read: 'ar.customer.read', update: 'ar.customer.update', missing: 'customer_not_found', noun: 'Customer' },
  suppliers: { column: 'supplier_id', table: 'supplier', read: 'ap.supplier.read', update: 'ap.supplier.update', missing: 'supplier_not_found', noun: 'Supplier' },
} as const;

type Queryable = { query: (text: string, params?: unknown[]) => Promise<{ rows: Array<Record<string, unknown>> }> };
const PartyParams = z.object({ entityId: z.string().uuid(), partyId: z.string().uuid() });
const ContactParams = PartyParams.extend({ contactId: z.string().uuid() });
const text = (max: number) => z.string().trim().max(max).nullable().optional().transform((v) => (v ? v : null));
const ContactSchema = z.object({
  name: z.string().trim().min(1).max(200),
  jobTitle: text(200),
  email: z.union([z.literal(''), z.string().trim().email().max(254)]).nullable().optional().transform((v) => (v ? v : null)),
  phone: text(50),
  note: text(500),
  isPrimary: z.boolean().optional().default(false),
});

const COLUMNS = `id, name, job_title, email, phone, note, is_primary, created_at`;
type Row = Partial<Record<'id' | 'name' | 'job_title' | 'email' | 'phone' | 'note' | 'is_primary' | 'created_at', unknown>>;
const shape = (r: Row) => ({
  id: r.id as string, name: r.name as string, jobTitle: (r.job_title as string | null) ?? null, email: (r.email as string | null) ?? null,
  phone: (r.phone as string | null) ?? null, note: (r.note as string | null) ?? null, isPrimary: Boolean(r.is_primary),
});

export async function partyContactRoutes(fastify: FastifyInstance): Promise<void> {
  const pg = fastify.pg as unknown as Queryable;

  for (const [path, k] of Object.entries(KINDS)) {
    const party = async (q: Queryable, entityId: string, partyId: string) =>
      (await q.query(`SELECT id FROM ${k.table} WHERE id = $1 AND legal_entity_id = $2`, [partyId, entityId])).rows[0];
    const list = async (partyId: string) =>
      (await pg.query(`SELECT ${COLUMNS} FROM party_contact WHERE ${k.column} = $1 ORDER BY is_primary DESC, name, created_at`, [partyId])).rows.map(shape);
    const notFound = (reply: FastifyReply) => reply.code(404).send(refusal(k.missing, `${k.noun} not found`));
    const contactGone = (reply: FastifyReply) => reply.code(404).send(refusal('contact_not_found', 'Contact not found'));

    fastify.get(`/entities/:entityId/${path}/:partyId/contacts`, { schema: { response: { 200: ContactListOut, ...PartyRefused } }, preHandler: [requireEntityContext, requirePermission(k.read)] },
      async (request: FastifyRequest, reply: FastifyReply) => {
        const { entityId, partyId } = parseRequest(PartyParams, request.params, 'params');
        if (!(await party(pg, entityId, partyId))) return notFound(reply);
        return { contacts: await list(partyId) };
      });

    fastify.post(`/entities/:entityId/${path}/:partyId/contacts`, { schema: { body: ContactSchema, response: { 201: ContactOut, ...PartyRefused } }, preHandler: [requireEntityContext, requirePermission(k.update)] },
      async (request: FastifyRequest, reply: FastifyReply) => {
        const { entityId, partyId } = parseRequest(PartyParams, request.params, 'params');
        const body = (request.body as z.output<typeof ContactSchema>);
        const { tenantId, userId } = request.tenantContext!;
        const made = await fastify.pg.transaction(async (client) => {
          const q = client as unknown as Queryable;
          if (!(await q.query(`SELECT id FROM ${k.table} WHERE id = $1 AND legal_entity_id = $2 FOR UPDATE`, [partyId, entityId])).rows[0]) return null;
          if (body.isPrimary) await q.query(`UPDATE party_contact SET is_primary = false, updated_at = now() WHERE ${k.column} = $1 AND is_primary`, [partyId]);
          return (await q.query(
            `INSERT INTO party_contact (tenant_id, legal_entity_id, ${k.column}, name, job_title, email, phone, note, is_primary, created_by)
             VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) RETURNING ${COLUMNS}`,
            [tenantId, entityId, partyId, body.name, body.jobTitle, body.email, body.phone, body.note, body.isPrimary, userId]
          )).rows[0];
        });
        if (!made) return notFound(reply);
        return reply.code(201).send(shape(made));
      });

    fastify.put(`/entities/:entityId/${path}/:partyId/contacts/:contactId`, { schema: { body: ContactSchema, response: { 200: ContactOut, ...PartyRefused } }, preHandler: [requireEntityContext, requirePermission(k.update)] },
      async (request: FastifyRequest, reply: FastifyReply) => {
        const { entityId, partyId, contactId } = parseRequest(ContactParams, request.params, 'params');
        const body = (request.body as z.output<typeof ContactSchema>);
        const changed = await fastify.pg.transaction(async (client) => {
          const q = client as unknown as Queryable;
          if (!(await q.query(`SELECT id FROM ${k.table} WHERE id = $1 AND legal_entity_id = $2 FOR UPDATE`, [partyId, entityId])).rows[0]) return 'party';
          if (body.isPrimary) {
            await q.query(`UPDATE party_contact SET is_primary = false, updated_at = now() WHERE ${k.column} = $1 AND is_primary AND id <> $2`, [partyId, contactId]);
          }
          return (await q.query(
            `UPDATE party_contact SET name = $3, job_title = $4, email = $5, phone = $6, note = $7, is_primary = $8, updated_at = now()
             WHERE id = $1 AND ${k.column} = $2 RETURNING ${COLUMNS}`,
            [contactId, partyId, body.name, body.jobTitle, body.email, body.phone, body.note, body.isPrimary]
          )).rows[0] ?? 'contact';
        });
        if (changed === 'party') return notFound(reply);
        if (changed === 'contact') return contactGone(reply);
        return shape(changed);
      });

    fastify.delete(`/entities/:entityId/${path}/:partyId/contacts/:contactId`, { preHandler: [requireEntityContext, requirePermission(k.update)] },
      async (request: FastifyRequest, reply: FastifyReply) => {
        const { entityId, partyId, contactId } = parseRequest(ContactParams, request.params, 'params');
        if (!(await party(pg, entityId, partyId))) return notFound(reply);
        const gone = (await pg.query(`DELETE FROM party_contact WHERE id = $1 AND ${k.column} = $2 RETURNING id`, [contactId, partyId])).rows[0];
        if (!gone) return contactGone(reply);
        return reply.code(204).send();
      });
  }
}
