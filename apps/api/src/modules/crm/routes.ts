/**
 * Customer relations (migration 20270102090000): leads, opportunities, and the calls, meetings, notes and
 * follow-ups on them and on customers. Nothing here posts to the books. Quotations are made and sent on
 * their own screen; an opportunity lists those made for it.
 */
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { requirePermission } from '../../middleware/auth.js';
import { requireEntityContext } from '../../middleware/tenant-context.js';
import { parseRequest } from '../../utils/request-validation.js';
import { refusal } from '../../utils/refusal.js';
import { Refusal } from '../ar-ap-cash/document-posting.js';
import { takeSeriesNumber } from '../ar-ap-cash/document-series.js';
import { Refused, checkControlAccount } from '../ar-ap-cash/parties.js';
import { currenciesNotInUse } from '../masterdata/currencies-in-use.js';
import { usersWithPermission, withdraw } from '../notifications/notify.js';
import { followUpKey } from './follow-ups.js';
import {
  ActivityBody, ActivityCreate, ActivityListOut, ActivityOut, ActivityQuery, ConvertBody, ConvertedOut, CrmRefused, LeadBody, LeadCreate, LeadListOut, LeadOut,
  OpportunityBody, OpportunityCreate, OpportunityDetailOut, OpportunityListOut, OpportunityOut, PeopleOut,
} from './schemas.js';

const READ = 'crm.pipeline.read';
const MANAGE = 'crm.pipeline.manage';
/** The most rows a list gives, newest first. */
const LIST_LIMIT = 1000;

type Row = Record<string, unknown>;
type Queryable = { query: (text: string, params?: unknown[]) => Promise<{ rows: Row[] }> };

const EntityParams = z.object({ entityId: z.string().uuid() });
const IdParams = EntityParams.extend({ id: z.string().uuid() });
const QuotationParams = IdParams.extend({ quotationId: z.string().uuid() });

const userName = (column: string) =>
  `(SELECT COALESCE(NULLIF(trim(concat_ws(' ', u.profile->>'firstName', u.profile->>'lastName')), ''), u.email) FROM "user" u WHERE u.id = ${column})`;
const instant = (column: string) => `to_char(${column} AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')`;
const nextFollowUp = (column: string, row: string) => `(SELECT min(a.day)::text FROM crm_activity a WHERE a.${column} = ${row}.id AND a.done_at IS NULL)`;

const LEAD = `SELECT l.id, l.lead_number AS number, l.name, l.contact_name AS "contactName", l.email, l.phone, l.source, l.note, l.status, l.lost_reason AS "lostReason",
    l.owner_id AS "ownerId", COALESCE(${userName('l.owner_id')}, '') AS "ownerName", l.customer_id AS "customerId", c.code AS "customerCode",
    ${instant('l.created_at')} AS "createdAt", ${nextFollowUp('lead_id', 'l')} AS "nextFollowUp"
  FROM crm_lead l LEFT JOIN customer c ON c.id = l.customer_id`;
const OPPORTUNITY = `SELECT o.id, o.opportunity_number AS number, o.title, o.lead_id AS "leadId", o.customer_id AS "customerId",
    COALESCE(c.code, l.lead_number) AS "partyCode", COALESCE(c.name, l.name) AS "partyName", trim(o.currency) AS currency, o.expected_value::text AS "expectedValue",
    o.expected_close::text AS "expectedClose", o.note, o.stage, o.lost_reason AS "lostReason", o.owner_id AS "ownerId", COALESCE(${userName('o.owner_id')}, '') AS "ownerName",
    ${instant('o.created_at')} AS "createdAt", ${instant('o.closed_at')} AS "closedAt", ${nextFollowUp('opportunity_id', 'o')} AS "nextFollowUp"
  FROM crm_opportunity o LEFT JOIN customer c ON c.id = o.customer_id LEFT JOIN crm_lead l ON l.id = o.lead_id`;
const ACTIVITY = `SELECT a.id, a.kind, a.summary, a.details, a.day::text AS day, a.done_at IS NOT NULL AS done, ${instant('a.done_at')} AS "doneAt",
    a.assigned_to AS "assignedTo", COALESCE(${userName('a.assigned_to')}, '') AS "assignedName", a.created_by AS "createdBy",
    COALESCE(${userName('a.created_by')}, '') AS "createdByName", ${instant('a.created_at')} AS "createdAt",
    CASE WHEN a.lead_id IS NOT NULL THEN json_build_object('type', 'lead', 'id', l.id, 'number', l.lead_number, 'name', l.name)
         WHEN a.opportunity_id IS NOT NULL THEN json_build_object('type', 'opportunity', 'id', o.id, 'number', o.opportunity_number, 'name', o.title)
         ELSE json_build_object('type', 'customer', 'id', c.id, 'number', c.code, 'name', c.name) END AS subject
  FROM crm_activity a LEFT JOIN crm_lead l ON l.id = a.lead_id LEFT JOIN crm_opportunity o ON o.id = a.opportunity_id LEFT JOIN customer c ON c.id = a.customer_id`;

const leadMissing = () => new Refusal(404, refusal('lead_not_found', 'Lead not found'));
const opportunityMissing = () => new Refusal(404, refusal('opportunity_not_found', 'Opportunity not found'));
const activityMissing = () => new Refusal(404, refusal('activity_not_found', 'Activity not found'));
const customerMissing = () => new Refusal(404, refusal('customer_not_found', 'Customer not found'));

const UNIQUE: Record<string, [code: string, words: string]> = {
  crm_lead_number_key: ['lead_number_taken', 'That lead number is already used'],
  crm_opportunity_number_key: ['opportunity_number_taken', 'That opportunity number is already used'],
  customer_legal_entity_id_code_key: ['customer_code_used', 'That customer code is already used'],
};

/** Answers a refusal thrown in `work`, and a number or code that is taken. */
async function refusing(reply: FastifyReply, status: number, work: () => Promise<unknown>) {
  let body: unknown;
  try {
    body = await work();
  } catch (error) {
    if (error instanceof Refusal) return reply.code(error.status).send(error.body);
    if (error instanceof Refused) return reply.code(error.status).send(refusal(error.code ?? 'refused', error.message, error.details));
    const e = error as { code?: string; constraint?: string };
    const taken = e.code === '23505' ? UNIQUE[e.constraint ?? ''] : undefined;
    if (taken) return reply.code(409).send(refusal(...taken));
    throw error;
  }
  return reply.code(status).send(body);
}

export async function crmRoutes(app: FastifyInstance): Promise<void> {
  const fastify = app;
  const pg = fastify.pg as unknown as Queryable;
  fastify.addHook('preHandler', async (request, reply) => {
    await fastify.authenticateToken(request, reply);
    await fastify.requireTenantContext(request, reply);
  });
  const reads = [requireEntityContext, requirePermission(READ)];
  const manages = [requireEntityContext, requirePermission(MANAGE)];
  const inTransaction = <T>(work: (q: Queryable) => Promise<T>): Promise<T> => fastify.pg.transaction(async (client) => work(client as unknown as Queryable));
  const one = async (q: Queryable, sql: string, params: unknown[]): Promise<Row | undefined> => (await q.query(sql, params)).rows[0];

  /** Work is given only to people of the company who can see it. */
  async function checkPerson(tenantId: string, userId: string) {
    if (!(await usersWithPermission(fastify, tenantId, [READ])).includes(userId)) {
      throw new Refusal(400, refusal('crm_person_unknown', 'Choose someone of the company who can open the customer relations screens'));
    }
  }
  const person = async (request: FastifyRequest, asked: string | undefined, current?: string): Promise<string> => {
    const { tenantId, userId } = request.tenantContext!;
    const chosen = asked ?? current ?? userId;
    // Someone already in charge stays, even after leaving the company, until it is given to another.
    if (chosen !== userId && chosen !== current) await checkPerson(tenantId, chosen);
    return chosen;
  };
  const lostReason = (lost: boolean, reason: string | null): string | null => {
    if (lost && !reason) throw new Refusal(400, refusal('crm_lost_reason_needed', 'Say why it was lost'));
    return lost ? reason : null;
  };
  async function checkCurrency(request: FastifyRequest, currency: string | undefined) {
    if (!currency) return;
    const unused = await currenciesNotInUse(fastify.pg, request.tenantContext!.tenantId, [currency]);
    if (unused.length > 0) throw new Refusal(400, refusal('currency_not_used', `Not a currency this company uses: ${currency}`, { currencies: currency }));
  }

  // ---------- People ----------

  fastify.get('/entities/:entityId/crm/people', { schema: { response: { 200: PeopleOut } }, preHandler: reads }, async (request: FastifyRequest) => {
    const ids = await usersWithPermission(fastify, request.tenantContext!.tenantId, [READ]);
    const { rows } = await pg.query(`SELECT x.id, COALESCE(${userName('x.id')}, '') AS name FROM unnest($1::uuid[]) AS x(id) ORDER BY 2`, [ids]);
    return { people: rows as Array<{ id: string; name: string }> };
  });

  // ---------- Leads ----------

  fastify.get('/entities/:entityId/crm/leads', { schema: { response: { 200: LeadListOut } }, preHandler: reads }, async (request: FastifyRequest) => {
    const { entityId } = parseRequest(EntityParams, request.params, 'params');
    return { leads: (await pg.query(`${LEAD} WHERE l.legal_entity_id = $1 ORDER BY l.created_at DESC, l.id LIMIT ${LIST_LIMIT}`, [entityId])).rows } as z.output<typeof LeadListOut>;
  });

  const readLead = async (q: Queryable, entityId: string, id: string) => {
    const row = await one(q, `${LEAD} WHERE l.id = $1 AND l.legal_entity_id = $2`, [id, entityId]);
    if (!row) throw leadMissing();
    return row;
  };
  fastify.get('/entities/:entityId/crm/leads/:id', { schema: { response: { 200: LeadOut, ...CrmRefused } }, preHandler: reads }, async (request: FastifyRequest, reply: FastifyReply) => {
    const { entityId, id } = parseRequest(IdParams, request.params, 'params');
    return refusing(reply, 200, () => readLead(pg, entityId, id));
  });

  fastify.post('/entities/:entityId/crm/leads', { schema: { body: LeadCreate, response: { 201: LeadOut, ...CrmRefused } }, preHandler: manages }, async (request: FastifyRequest, reply: FastifyReply) => {
    const { entityId } = parseRequest(EntityParams, request.params, 'params');
    const body = request.body as z.output<typeof LeadCreate>;
    const { tenantId, userId } = request.tenantContext!;
    return refusing(reply, 201, async () => {
      const owner = await person(request, body.ownerId);
      const lost = lostReason(body.status === 'LOST', body.lostReason);
      return inTransaction(async (q) => {
        const number = body.number || await takeSeriesNumber(q as never, entityId, 'LEAD');
        if (!number) throw new Refusal(400, refusal('lead_number_needed', 'Give the lead a number: the company has no numbering series for leads'));
        const made = await one(q,
          `INSERT INTO crm_lead (tenant_id, legal_entity_id, lead_number, name, contact_name, email, phone, source, note, status, lost_reason, owner_id, created_by)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13) RETURNING id`,
          [tenantId, entityId, number, body.name, body.contactName, body.email, body.phone, body.source, body.note, body.status, lost, owner, userId]);
        return readLead(q, entityId, made!['id'] as string);
      });
    });
  });

  /** The lead, locked; refused once it is a customer. */
  async function openLead(q: Queryable, entityId: string, id: string): Promise<Row> {
    const lead = await one(q, 'SELECT * FROM crm_lead WHERE id = $1 AND legal_entity_id = $2 FOR UPDATE', [id, entityId]);
    if (!lead) throw leadMissing();
    if (lead['status'] === 'CONVERTED') {
      throw new Refusal(409, refusal('lead_converted', `Lead ${lead['lead_number']} is a customer already: change the customer instead`, { number: String(lead['lead_number']) }));
    }
    return lead;
  }

  fastify.put('/entities/:entityId/crm/leads/:id', { schema: { body: LeadBody, response: { 200: LeadOut, ...CrmRefused } }, preHandler: manages }, async (request: FastifyRequest, reply: FastifyReply) => {
    const { entityId, id } = parseRequest(IdParams, request.params, 'params');
    const body = request.body as z.output<typeof LeadBody>;
    return refusing(reply, 200, () => inTransaction(async (q) => {
      const lead = await openLead(q, entityId, id);
      const owner = await person(request, body.ownerId, lead['owner_id'] as string);
      await q.query(
        `UPDATE crm_lead SET name = $2, contact_name = $3, email = $4, phone = $5, source = $6, note = $7, status = $8, lost_reason = $9, owner_id = $10, updated_at = now() WHERE id = $1`,
        [id, body.name, body.contactName, body.email, body.phone, body.source, body.note, body.status, lostReason(body.status === 'LOST', body.lostReason), owner]);
      return readLead(q, entityId, id);
    }));
  });

  // The lead becomes a customer: one that exists, or a new one with the lead's name, email, phone and contact
  // person. Its opportunities go with it.
  fastify.post('/entities/:entityId/crm/leads/:id/convert', {
    schema: { body: ConvertBody, response: { 200: ConvertedOut, ...CrmRefused } },
    preHandler: [...manages, requirePermission('ar.customer.create')],
  }, async (request: FastifyRequest, reply: FastifyReply) => {
    const { entityId, id } = parseRequest(IdParams, request.params, 'params');
    const body = request.body as z.output<typeof ConvertBody>;
    const { tenantId, userId } = request.tenantContext!;
    return refusing(reply, 200, async () => {
      if (!body.customerId) {
        await checkCurrency(request, body.currency);
        if (body.accountId) await checkControlAccount(fastify, 'customer', entityId, body.accountId);
      }
      return inTransaction(async (q) => {
        const lead = await openLead(q, entityId, id);
        let customer: Row | undefined;
        if (body.customerId) {
          customer = await one(q, 'SELECT id, code, name FROM customer WHERE id = $1 AND legal_entity_id = $2', [body.customerId, entityId]);
          if (!customer) throw customerMissing();
        } else {
          const code = body.code || await takeSeriesNumber(q as never, entityId, 'CUSTOMER');
          if (!code) throw new Refusal(400, refusal('customer_code_needed', 'Give the customer a code: the company has no numbering series for customers'));
          customer = (await one(q,
            `INSERT INTO customer (tenant_id, legal_entity_id, code, name, email, phone, currency, payment_term_days, credit_limit, account_id, is_active)
             VALUES ($1,$2,$3,$4,$5,$6,$7,$8,0,$9,true) RETURNING id, code, name`,
            [tenantId, entityId, code, lead['name'], lead['email'], lead['phone'], body.currency ?? null, body.paymentTermDays, body.accountId ?? null]))!;
          if (lead['contact_name']) {
            await q.query(
              `INSERT INTO party_contact (tenant_id, legal_entity_id, customer_id, name, email, phone, is_primary, created_by) VALUES ($1,$2,$3,$4,$5,$6,true,$7)`,
              [tenantId, entityId, customer['id'], lead['contact_name'], lead['email'], lead['phone'], userId]);
          }
        }
        await q.query(`UPDATE crm_lead SET status = 'CONVERTED', lost_reason = NULL, customer_id = $2, converted_at = now(), updated_at = now() WHERE id = $1`, [id, customer['id']]);
        await q.query('UPDATE crm_opportunity SET customer_id = $2, updated_at = now() WHERE lead_id = $1', [id, customer['id']]);
        return { id, customerId: customer['id'], customerCode: customer['code'], customerName: customer['name'] };
      });
    });
  });

  // ---------- Opportunities ----------

  fastify.get('/entities/:entityId/crm/opportunities', { schema: { response: { 200: OpportunityListOut } }, preHandler: reads }, async (request: FastifyRequest) => {
    const { entityId } = parseRequest(EntityParams, request.params, 'params');
    // Those still open come first, so that the limit never hides one behind closed ones.
    const { rows } = await pg.query(`${OPPORTUNITY} WHERE o.legal_entity_id = $1 ORDER BY o.closed_at IS NOT NULL, o.created_at DESC, o.id LIMIT ${LIST_LIMIT}`, [entityId]);
    return { opportunities: rows } as z.output<typeof OpportunityListOut>;
  });

  const readOpportunity = async (q: Queryable, entityId: string, id: string) => {
    const row = await one(q, `${OPPORTUNITY} WHERE o.id = $1 AND o.legal_entity_id = $2`, [id, entityId]);
    if (!row) throw opportunityMissing();
    return row;
  };
  const withQuotations = async (q: Queryable, entityId: string, id: string) => ({
    ...(await readOpportunity(q, entityId, id)),
    quotations: (await q.query(
      `SELECT id, quotation_number AS number, quotation_date::text AS date, trim(currency) AS currency, total_amount::text AS total, status
         FROM sales_quotation WHERE opportunity_id = $1 ORDER BY quotation_date DESC, created_at DESC`, [id])).rows,
  });
  fastify.get('/entities/:entityId/crm/opportunities/:id', { schema: { response: { 200: OpportunityDetailOut, ...CrmRefused } }, preHandler: reads }, async (request: FastifyRequest, reply: FastifyReply) => {
    const { entityId, id } = parseRequest(IdParams, request.params, 'params');
    return refusing(reply, 200, () => withQuotations(pg, entityId, id));
  });

  const closed = (stage: string) => stage === 'WON' || stage === 'LOST';

  fastify.post('/entities/:entityId/crm/opportunities', { schema: { body: OpportunityCreate, response: { 201: OpportunityOut, ...CrmRefused } }, preHandler: manages }, async (request: FastifyRequest, reply: FastifyReply) => {
    const { entityId } = parseRequest(EntityParams, request.params, 'params');
    const body = request.body as z.output<typeof OpportunityCreate>;
    const { tenantId, userId } = request.tenantContext!;
    return refusing(reply, 201, async () => {
      if (Boolean(body.leadId) === Boolean(body.customerId)) throw new Refusal(400, refusal('opportunity_party_needed', 'Choose a lead or a customer'));
      await checkCurrency(request, body.currency);
      const owner = await person(request, body.ownerId);
      const lost = lostReason(body.stage === 'LOST', body.lostReason);
      return inTransaction(async (q) => {
        let customerId = body.customerId ?? null;
        if (body.leadId) {
          // Locked: a lead converted at the same moment hands its customer to this one too.
          const lead = await one(q, 'SELECT customer_id FROM crm_lead WHERE id = $1 AND legal_entity_id = $2 FOR UPDATE', [body.leadId, entityId]);
          if (!lead) throw leadMissing();
          customerId = lead['customer_id'] as string | null;
        } else if (!(await one(q, 'SELECT id FROM customer WHERE id = $1 AND legal_entity_id = $2', [customerId, entityId]))) throw customerMissing();
        const number = body.number || await takeSeriesNumber(q as never, entityId, 'OPPORTUNITY');
        if (!number) throw new Refusal(400, refusal('opportunity_number_needed', 'Give the opportunity a number: the company has no numbering series for opportunities'));
        const made = await one(q,
          `INSERT INTO crm_opportunity (tenant_id, legal_entity_id, opportunity_number, title, lead_id, customer_id, currency, expected_value, expected_close, note, stage, lost_reason, closed_at, owner_id, created_by)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,CASE WHEN $13::boolean THEN now() END,$14,$15) RETURNING id`,
          [tenantId, entityId, number, body.title, body.leadId ?? null, customerId, body.currency, body.expectedValue, body.expectedClose, body.note, body.stage, lost, closed(body.stage), owner, userId]);
        return readOpportunity(q, entityId, made!['id'] as string);
      });
    });
  });

  fastify.put('/entities/:entityId/crm/opportunities/:id', { schema: { body: OpportunityBody, response: { 200: OpportunityOut, ...CrmRefused } }, preHandler: manages }, async (request: FastifyRequest, reply: FastifyReply) => {
    const { entityId, id } = parseRequest(IdParams, request.params, 'params');
    const body = request.body as z.output<typeof OpportunityBody>;
    return refusing(reply, 200, () => inTransaction(async (q) => {
      const now = await one(q, 'SELECT owner_id, currency FROM crm_opportunity WHERE id = $1 AND legal_entity_id = $2 FOR UPDATE', [id, entityId]);
      if (!now) throw opportunityMissing();
      if (String(now['currency']).trim() !== body.currency) await checkCurrency(request, body.currency);
      const owner = await person(request, body.ownerId, now['owner_id'] as string);
      await q.query(
        `UPDATE crm_opportunity SET title = $2, currency = $3, expected_value = $4, expected_close = $5, note = $6, stage = $7, lost_reason = $8,
           closed_at = CASE WHEN $9::boolean THEN COALESCE(closed_at, now()) END, owner_id = $10, updated_at = now() WHERE id = $1`,
        [id, body.title, body.currency, body.expectedValue, body.expectedClose, body.note, body.stage, lostReason(body.stage === 'LOST', body.lostReason), closed(body.stage), owner]);
      return readOpportunity(q, entityId, id);
    }));
  });

  // A quotation made before, put on the opportunity of the same customer (or taken off it).
  const quotationOf = async (q: Queryable, entityId: string, quotationId: string) => {
    const quotation = await one(q, 'SELECT id, customer_id, opportunity_id, quotation_number FROM sales_quotation WHERE id = $1 AND legal_entity_id = $2 FOR UPDATE', [quotationId, entityId]);
    if (!quotation) throw new Refusal(404, refusal('quotation_not_found', 'Quotation not found'));
    return quotation;
  };
  fastify.put('/entities/:entityId/crm/opportunities/:id/quotations/:quotationId', { schema: { response: { 200: OpportunityDetailOut, ...CrmRefused } }, preHandler: manages }, async (request: FastifyRequest, reply: FastifyReply) => {
    const { entityId, id, quotationId } = parseRequest(QuotationParams, request.params, 'params');
    return refusing(reply, 200, () => inTransaction(async (q) => {
      const quotation = await quotationOf(q, entityId, quotationId);
      const problem = await opportunityProblem(q, entityId, id, quotation['customer_id'] as string);
      if (problem) throw problem;
      if (quotation['opportunity_id'] && quotation['opportunity_id'] !== id) {
        throw new Refusal(409, refusal('quotation_on_opportunity', `Quotation ${quotation['quotation_number']} belongs to another opportunity`, { number: String(quotation['quotation_number']) }));
      }
      await q.query('UPDATE sales_quotation SET opportunity_id = $2, updated_at = now() WHERE id = $1', [quotationId, id]);
      return withQuotations(q, entityId, id);
    }));
  });
  fastify.delete('/entities/:entityId/crm/opportunities/:id/quotations/:quotationId', { schema: { response: { 200: OpportunityDetailOut, ...CrmRefused } }, preHandler: manages }, async (request: FastifyRequest, reply: FastifyReply) => {
    const { entityId, id, quotationId } = parseRequest(QuotationParams, request.params, 'params');
    return refusing(reply, 200, () => inTransaction(async (q) => {
      if ((await quotationOf(q, entityId, quotationId))['opportunity_id'] === id) {
        await q.query('UPDATE sales_quotation SET opportunity_id = NULL, updated_at = now() WHERE id = $1', [quotationId]);
      }
      return withQuotations(q, entityId, id);
    }));
  });

  // ---------- Activities and follow-ups ----------

  type Subject = { leadId?: string | undefined; opportunityId?: string | undefined; customerId?: string | undefined };
  /** Refuses anything but one lead, opportunity or customer of the company. */
  async function checkSubject(q: Queryable, entityId: string, s: Subject) {
    if ([s.leadId, s.opportunityId, s.customerId].filter(Boolean).length !== 1) {
      throw new Refusal(400, refusal('activity_subject_needed', 'Say which lead, opportunity or customer it is about'));
    }
    const [table, id, missing] = s.leadId ? ['crm_lead', s.leadId, leadMissing] as const
      : s.opportunityId ? ['crm_opportunity', s.opportunityId, opportunityMissing] as const : ['customer', s.customerId, customerMissing] as const;
    if (!(await one(q, `SELECT id FROM ${table} WHERE id = $1 AND legal_entity_id = $2`, [id, entityId]))) throw missing();
  }

  fastify.get('/entities/:entityId/crm/activities', { schema: { querystring: ActivityQuery, response: { 200: ActivityListOut, ...CrmRefused } }, preHandler: reads }, async (request: FastifyRequest, reply: FastifyReply) => {
    const { entityId } = parseRequest(EntityParams, request.params, 'params');
    const s = request.query as z.output<typeof ActivityQuery>;
    return refusing(reply, 200, async () => {
      await checkSubject(pg, entityId, s);
      // A customer's history holds what was said while it was a lead, and on its opportunities.
      const where = s.leadId ? 'a.lead_id = $2' : s.opportunityId ? 'a.opportunity_id = $2'
        : '(a.customer_id = $2 OR l.customer_id = $2 OR o.customer_id = $2)';
      const { rows } = await pg.query(
        `${ACTIVITY} WHERE a.legal_entity_id = $1 AND ${where} ORDER BY a.done_at IS NOT NULL, CASE WHEN a.done_at IS NULL THEN a.day END, a.day DESC, a.created_at DESC LIMIT ${LIST_LIMIT}`,
        [entityId, s.leadId ?? s.opportunityId ?? s.customerId]);
      return { activities: rows };
    });
  });

  // Everything still to do, the longest overdue first.
  fastify.get('/entities/:entityId/crm/follow-ups', { schema: { response: { 200: ActivityListOut } }, preHandler: reads }, async (request: FastifyRequest) => {
    const { entityId } = parseRequest(EntityParams, request.params, 'params');
    const { rows } = await pg.query(`${ACTIVITY} WHERE a.legal_entity_id = $1 AND a.done_at IS NULL ORDER BY a.day, a.created_at LIMIT ${LIST_LIMIT}`, [entityId]);
    return { activities: rows } as z.output<typeof ActivityListOut>;
  });

  const readActivity = async (q: Queryable, id: string) => (await one(q, `${ACTIVITY} WHERE a.id = $1`, [id]))!;

  fastify.post('/entities/:entityId/crm/activities', { schema: { body: ActivityCreate, response: { 201: ActivityOut, ...CrmRefused } }, preHandler: manages }, async (request: FastifyRequest, reply: FastifyReply) => {
    const { entityId } = parseRequest(EntityParams, request.params, 'params');
    const body = request.body as z.output<typeof ActivityCreate>;
    const { tenantId, userId } = request.tenantContext!;
    return refusing(reply, 201, async () => {
      const assigned = await person(request, body.assignedTo);
      return inTransaction(async (q) => {
        await checkSubject(q, entityId, body);
        const made = await one(q,
          `INSERT INTO crm_activity (tenant_id, legal_entity_id, lead_id, opportunity_id, customer_id, kind, summary, details, day, done_at, assigned_to, created_by)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,CASE WHEN $10::boolean THEN now() END,$11,$12) RETURNING id`,
          [tenantId, entityId, body.leadId ?? null, body.opportunityId ?? null, body.customerId ?? null, body.kind, body.summary, body.details, body.day, body.done, assigned, userId]);
        return readActivity(q, made!['id'] as string);
      });
    });
  });

  fastify.put('/entities/:entityId/crm/activities/:id', { schema: { body: ActivityBody, response: { 200: ActivityOut, ...CrmRefused } }, preHandler: manages }, async (request: FastifyRequest, reply: FastifyReply) => {
    const { entityId, id } = parseRequest(IdParams, request.params, 'params');
    const body = request.body as z.output<typeof ActivityBody>;
    return refusing(reply, 200, () => inTransaction(async (q) => {
      const now = await one(q, 'SELECT assigned_to, day::text AS day FROM crm_activity WHERE id = $1 AND legal_entity_id = $2 FOR UPDATE', [id, entityId]);
      if (!now) throw activityMissing();
      const assigned = await person(request, body.assignedTo, now['assigned_to'] as string);
      await q.query(
        `UPDATE crm_activity SET kind = $2, summary = $3, details = $4, day = $5, done_at = CASE WHEN $6::boolean THEN COALESCE(done_at, now()) END, assigned_to = $7, updated_at = now() WHERE id = $1`,
        [id, body.kind, body.summary, body.details, body.day, body.done, assigned]);
      // Its reminder has done its job once it is done, moved to another day or given to someone else.
      if (body.done || body.day !== now['day'] || assigned !== now['assigned_to']) await withdraw(q as never, followUpKey(id));
      return readActivity(q, id);
    }));
  });

  fastify.delete('/entities/:entityId/crm/activities/:id', { preHandler: manages }, async (request: FastifyRequest, reply: FastifyReply) => {
    const { entityId, id } = parseRequest(IdParams, request.params, 'params');
    return refusing(reply, 204, () => inTransaction(async (q) => {
      if (!(await one(q, 'DELETE FROM crm_activity WHERE id = $1 AND legal_entity_id = $2 RETURNING id', [id, entityId]))) throw activityMissing();
      await withdraw(q as never, followUpKey(id));
    }));
  });
}

/** Why a quotation for the customer cannot be on the opportunity, or null. */
export async function opportunityProblem(q: Queryable, entityId: string, opportunityId: string, customerId: string): Promise<Refusal | null> {
  const row = (await q.query('SELECT customer_id, opportunity_number FROM crm_opportunity WHERE id = $1 AND legal_entity_id = $2 FOR SHARE', [opportunityId, entityId])).rows[0];
  if (!row) return opportunityMissing();
  return row['customer_id'] === customerId ? null
    : new Refusal(400, refusal('opportunity_other_customer', `Opportunity ${row['opportunity_number']} is not for this customer`, { number: String(row['opportunity_number']) }));
}
