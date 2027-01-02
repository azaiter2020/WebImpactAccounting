import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { requirePermission } from '../../middleware/auth.js';
import { requireEntityContext } from '../../middleware/tenant-context.js';
import { parseRequest, orEmptyBody } from '../../utils/request-validation.js';
import { currenciesNotInUse } from '../masterdata/currencies-in-use.js';
import { refusal, type RefusalDetails } from '../../utils/refusal.js';
import { takeSeriesNumber } from './document-series.js';
import { partyImportRoutes } from './party-import-routes.js';
import { ibanProblem, isValidSwift, normalizeIban, normalizeSwift } from '@impact-erp/domain/bank-account';
import { AMOUNT_LIMIT } from '../../utils/decimal.js';
import { AssignedOut, PARTY_LIST_OUT, PARTY_OUT, PartyCreatedOut, PartyRefused, partyRow } from './party-schemas.js';
import { fieldRefusal, type FieldChange } from '../../services/field-access.js';

/**
 * Customers and suppliers: create, list, edit. Registered inside arApCashRoutes
 * (its authentication hook applies).
 *
 * The receivable/payable (control) account must be an active account of the
 * entity: an asset for a customer, a liability for a supplier. Once the party
 * has posted documents its balance sits on that account, so the account stays:
 * moving it would leave the balance behind and settle against the new one.
 */

type Kind = 'customer' | 'supplier';

const SHAPE = {
  customer: {
    table: 'customer', path: 'customers', create: 'ar.customer.create', read: 'ar.customer.read', update: 'ar.customer.update',
    accountType: 'ASSET', account: 'receivable', invoice: 'ar_invoice', settlement: 'ar_receipt', extra: 'credit_limit',
  },
  supplier: {
    table: 'supplier', path: 'suppliers', create: 'ap.supplier.create', read: 'ap.supplier.read', update: 'ap.supplier.update',
    accountType: 'LIABILITY', account: 'payable', invoice: 'ap_invoice', settlement: 'ap_payment', extra: 'withholding_tax_rate',
  },
} as const;

const optionalText = (max: number) => z.string().trim().max(max).optional();
const nullableText = (max: number) => z.string().trim().max(max).nullable().optional();

const CreateBase = z.object({
  /** Empty: the next code of the company's customer or supplier series. */
  code: z.string().trim().max(50).default(''),
  name: z.string().trim().min(1).max(255),
  nameAr: optionalText(255),
  taxId: optionalText(100),
  email: z.string().trim().email().optional(),
  phone: optionalText(50),
  currency: z.string().length(3).toUpperCase().optional(),
  paymentTermDays: z.number().int().min(0).max(3650).default(0),
  accountId: z.string().uuid().optional(),
});
const CreateSchema = {
  customer: CreateBase.extend({ creditLimit: z.number().min(0).lt(AMOUNT_LIMIT).default(0) }),
  supplier: CreateBase.extend({
    withholdingTaxRate: z.number().min(0).max(100).default(0),
    bankName: optionalText(255), bankAccountName: optionalText(255), bankAccountNumber: optionalText(50),
    iban: optionalText(42), swiftBic: optionalText(14),
  }),
};

/** Put on payment hold (with why), or lift the hold. */
/** The hold each kind of party can be put on. */
const HOLD = {
  customer: { column: 'sales_hold', path: 'sales-hold', permission: 'ar.customer.hold', words: 'sales hold' },
  supplier: { column: 'payment_hold', path: 'payment-hold', permission: 'ap.supplier.hold', words: 'payment hold' },
} as const;
const HoldSchema = z.object({ hold: z.boolean(), reason: z.string().trim().max(500).optional() });

/** A field left out is unchanged; null clears an optional one. The code does not change. */
const UpdateBase = z.object({
  name: z.string().trim().min(1).max(255).optional(),
  nameAr: nullableText(255),
  taxId: nullableText(100),
  email: z.string().trim().email().nullable().optional(),
  phone: nullableText(50),
  currency: z.string().length(3).toUpperCase().nullable().optional(),
  paymentTermDays: z.number().int().min(0).max(3650).optional(),
  accountId: z.string().uuid().optional(),
  isActive: z.boolean().optional(),
});
const UpdateSchema = {
  customer: UpdateBase.extend({ creditLimit: z.number().min(0).lt(AMOUNT_LIMIT).optional() }),
  supplier: UpdateBase.extend({
    withholdingTaxRate: z.number().min(0).max(100).optional(),
    bankName: nullableText(255), bankAccountName: nullableText(255), bankAccountNumber: nullableText(50),
    iban: nullableText(42), swiftBic: nullableText(14),
  }),
};

/** Refuses a credit limit or bank details from someone who may not change them. */
function mayChange(request: FastifyRequest, field: FieldChange) {
  const hidden = fieldRefusal(request, field);
  if (hidden) throw new Refused(403, hidden.error, hidden.code, hidden.details);
}

/** A supplier's bank details: column and request field. */
const BANK_FIELDS = [
  ['bank_name', 'bankName'], ['bank_account_name', 'bankAccountName'], ['bank_account_number', 'bankAccountNumber'],
  ['iban', 'iban'], ['swift_bic', 'swiftBic'],
] as const;

/**
 * The bank details given in a request, checked and stored as they are compared
 * (IBAN and SWIFT upper case without spaces); undefined when left out, null when cleared.
 */
function bankDetails(body: Record<string, unknown>): Partial<Record<(typeof BANK_FIELDS)[number][0], string | null>> {
  const out: Partial<Record<(typeof BANK_FIELDS)[number][0], string | null>> = {};
  for (const [column, field] of BANK_FIELDS) {
    const value = body[field];
    if (value === undefined) continue;
    if (value === null || value === '') { out[column] = null; continue; }
    out[column] = String(value);
  }
  if (out.iban) {
    const iban = normalizeIban(out.iban);
    const problem = ibanProblem(iban);
    if (problem) {
      const words = { format: 'must start with a country code and two check digits, then letters and digits only', length: 'has the wrong length for its country', checksum: 'is mistyped: its check digits do not match' }[problem];
      throw new Refused(400, `The IBAN ${iban} ${words}`, `iban_${problem}`, { iban });
    }
    out.iban = iban;
  }
  if (out.swift_bic) {
    const swift = normalizeSwift(out.swift_bic);
    if (!isValidSwift(swift)) throw new Refused(400, `The SWIFT/BIC code ${swift} must be 8 or 11 characters: bank, country, location and an optional branch`, 'swift_invalid', { swift });
    out.swift_bic = swift;
  }
  return out;
}

const PartyParams = z.object({ entityId: z.string().uuid(), partyId: z.string().uuid() });

/** Sets the control account on parties that have none: all of the entity's, or those listed. */
const AssignAccountSchema = z.object({
  accountId: z.string().uuid(),
  partyIds: z.array(z.string().uuid()).min(1).max(1000).optional(),
});

export class Refused extends Error {
  constructor(readonly status: number, message: string, readonly code?: string, readonly details?: RefusalDetails) { super(message); }
}

/** A customer's or a supplier's fields (each route parses its own kind's schema). */
type CreateBody = z.infer<typeof CreateSchema.customer> & z.infer<typeof CreateSchema.supplier>;
type UpdateBody = z.infer<typeof UpdateSchema.customer> & z.infer<typeof UpdateSchema.supplier>;
type EntityRoute = { Params: { entityId: string } };

/** Refuses an account that is not the entity's active control account of the right type. */
export async function checkControlAccount(fastify: FastifyInstance, kind: Kind, entityId: string, accountId: string) {
  const found = await fastify.pg.query(
    `SELECT a.code, a.account_type, a.is_active FROM account a JOIN chart_of_accounts c ON c.id = a.chart_of_accounts_id
     WHERE a.id = $1 AND c.legal_entity_id = $2`,
    [accountId, entityId]
  );
  const account = found.rows[0];
  const s = SHAPE[kind];
  if (!account) throw new Refused(400, `The ${s.account} account is not an account of this entity`, 'control_account_other', { controlKind: s.account });
  if (!account.is_active) throw new Refused(400, `The ${s.account} account ${account.code} is not active`, 'control_account_inactive', { controlKind: s.account, account: account.code });
  if (account.account_type !== s.accountType) {
    throw new Refused(400, `The ${s.account} account ${account.code} must be ${s.accountType === 'ASSET' ? 'an asset' : 'a liability'} account`,
      s.accountType === 'ASSET' ? 'control_account_not_asset' : 'control_account_not_liability', { controlKind: s.account, account: account.code });
  }
}

export async function partyRoutes(fastify: FastifyInstance) {
  const checkAccount = (kind: Kind, entityId: string, accountId: string) => checkControlAccount(fastify, kind, entityId, accountId);

  async function checkCurrency(request: FastifyRequest, currency: string | null | undefined) {
    if (!currency) return;
    const notInUse = await currenciesNotInUse(fastify.pg, request.tenantContext!.tenantId, [currency]);
    if (notInUse.length > 0) throw new Refused(400, `Not a currency this company uses: ${notInUse.join(', ')}`, 'currency_not_used', { currencies: notInUse.join(', ') });
  }

  async function refusing(reply: FastifyReply, kind: Kind, work: () => Promise<unknown>) {
    try {
      return await work();
    } catch (error) {
      if (error instanceof Refused) return reply.code(error.status as 400).send(error.code ? refusal(error.code, error.message, error.details) : { error: error.message });
      if ((error as { code?: string } | null)?.code === '23505') return reply.code(409).send(refusal(`${kind}_code_used`, `That ${kind} code is already used`));
      throw error;
    }
  }

  /** Whether the party has posted documents (then its control account stays). */
  const LOCKED_SQL = (kind: Kind, party: string) => {
    const s = SHAPE[kind];
    const column = kind === 'customer' ? 'customer_id' : 'supplier_id';
    return `(EXISTS (SELECT 1 FROM ${s.invoice} WHERE ${column} = ${party} AND journal_id IS NOT NULL)
      OR EXISTS (SELECT 1 FROM ${s.settlement} WHERE ${column} = ${party}))`;
  };
  const listSelect = (kind: Kind) => `
    SELECT p.id, p.code, p.name, p.name_ar, p.tax_id, p.email, p.phone, trim(p.currency) AS currency, p.payment_term_days,
           p.${SHAPE[kind].extra}, p.account_id, p.is_active, ${LOCKED_SQL(kind, 'p.id')} AS account_locked${kind === 'customer' ? ', p.price_list_id' : ''}${kind === 'supplier' ? `,
           p.bank_name, p.bank_account_name, p.bank_account_number, p.iban, p.swift_bic, p.bank_details_changed_at,
           (SELECT COALESCE(NULLIF(trim(concat_ws(' ', u.profile->>'firstName', u.profile->>'lastName')), ''), u.email)
            FROM "user" u WHERE u.id = p.bank_details_changed_by) AS bank_details_changed_by_name` : ''},
           p.${HOLD[kind].column}, p.${HOLD[kind].column}_reason, p.${HOLD[kind].column}_at,
           (SELECT COALESCE(NULLIF(trim(concat_ws(' ', u.profile->>'firstName', u.profile->>'lastName')), ''), u.email)
            FROM "user" u WHERE u.id = p.${HOLD[kind].column}_by) AS ${HOLD[kind].column}_by_name
    FROM ${SHAPE[kind].table} p`;

  for (const kind of ['customer', 'supplier'] as Kind[]) {
    const s = SHAPE[kind];

    const partyCreateBody = CreateSchema[kind];
    fastify.post<EntityRoute>(
      `/entities/:entityId/${s.path}`,
      { schema: { body: partyCreateBody, response: { 201: PartyCreatedOut, ...PartyRefused } }, preHandler: [requireEntityContext, requirePermission(s.create)] },
      async (request, reply) => {
        const body = (request.body as z.output<typeof partyCreateBody>) as CreateBody;
        return refusing(reply, kind, async () => {
          await checkCurrency(request, body.currency);
          if (body.accountId) await checkAccount(kind, request.params.entityId, body.accountId);
          const bank = kind === 'supplier' ? Object.entries(bankDetails(body)).filter(([, v]) => v !== null) : [];
          if (bank.length > 0) mayChange(request, 'bank');
          if (kind === 'customer' && body.creditLimit > 0) mayChange(request, 'credit');
          // The reply is sent after the transaction: a reply sent inside it would hold the commit.
          const made = await fastify.pg.transaction(async () => {
            const code = body.code || await takeSeriesNumber(fastify.pg as never, request.params.entityId, kind === 'customer' ? 'CUSTOMER' : 'SUPPLIER') || '';
            if (!code) throw new Refused(400, `Give the ${kind} a code: the company has no numbering series for ${kind}s`, `${kind}_code_needed`);
            const result = await fastify.pg.query(
              `INSERT INTO ${s.table} (
                tenant_id, legal_entity_id, code, name, name_ar, tax_id, email, phone,
                currency, payment_term_days, ${s.extra}, account_id, is_active
              ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,true)
              RETURNING id, code, name, is_active, created_at`,
              [
                request.tenantContext!.tenantId, request.params.entityId, code, body.name,
                body.nameAr || null, body.taxId || null, body.email || null, body.phone || null,
                body.currency || null, body.paymentTermDays, kind === 'customer' ? body.creditLimit : body.withholdingTaxRate,
                body.accountId || null,
              ]
            );
            if (bank.length > 0) {
              // Entered with the supplier: the person who entered them counts as having changed them.
              await fastify.pg.query(
                `UPDATE supplier SET ${bank.map(([column], i) => `${column} = $${i + 3}`).join(', ')}, bank_details_changed_by = $2, bank_details_changed_at = now()
                 WHERE id = $1`,
                [result.rows[0].id, request.tenantContext!.userId, ...bank.map(([, v]) => v)]
              );
            }
            return result.rows[0];
          });
          reply.code(201).send(partyRow(made));
        });
      }
    );

    fastify.get<EntityRoute>(
      `/entities/:entityId/${s.path}`,
      { schema: { response: { 200: PARTY_LIST_OUT[kind] } }, preHandler: [requireEntityContext, requirePermission(s.read)] },
      async (request) => {
        const result = await fastify.pg.query(`${listSelect(kind)} WHERE p.legal_entity_id = $1 ORDER BY p.name`, [request.params.entityId]);
        return { [s.path]: result.rows.map(partyRow) };
      }
    );

    // Backfill: parties created before a control account was required have none,
    // and can't take documents. The user chooses the account; it is set only
    // where none is (an account already set is never replaced here).
    fastify.post<EntityRoute>(
      `/entities/:entityId/${s.path}/assign-account`,
      { schema: { body: AssignAccountSchema, response: { 200: AssignedOut, ...PartyRefused } }, preHandler: [requireEntityContext, requirePermission(s.update)] },
      async (request, reply) => {
        const body = (request.body as z.output<typeof AssignAccountSchema>);
        const entityId = request.params.entityId;
        return refusing(reply, kind, async () => {
          await checkAccount(kind, entityId, body.accountId);
          const updated = await fastify.pg.query(
            `UPDATE ${s.table} SET account_id = $2, updated_at = NOW()
             WHERE legal_entity_id = $1 AND account_id IS NULL ${body.partyIds ? 'AND id = ANY($3::uuid[])' : ''}
             RETURNING code`,
            [entityId, body.accountId, ...(body.partyIds ? [body.partyIds] : [])]
          );
          const remaining = (await fastify.pg.query(
            `SELECT count(*)::int AS n FROM ${s.table} WHERE legal_entity_id = $1 AND account_id IS NULL`, [entityId]
          )).rows[0].n;
          return { updated: updated.rows.length, codes: updated.rows.map((r: { code: string }) => r.code).sort(), remaining };
        });
      }
    );

    const partyUpdateBody = UpdateSchema[kind];
    fastify.patch(
      `/entities/:entityId/${s.path}/:partyId`,
      { schema: { body: orEmptyBody(partyUpdateBody), response: { 200: PARTY_OUT[kind], ...PartyRefused } }, preHandler: [requireEntityContext, requirePermission(s.update)] },
      async (request, reply) => {
        const { entityId, partyId } = parseRequest(PartyParams, request.params);
        const body = (request.body as z.output<typeof partyUpdateBody>) as UpdateBody;
        return refusing(reply, kind, async () => {
          const current = (await fastify.pg.query(`${listSelect(kind)} WHERE p.id = $1 AND p.legal_entity_id = $2`, [partyId, entityId])).rows[0];
          if (!current) throw new Refused(404, `${kind === 'customer' ? 'Customer' : 'Supplier'} not found`, `${kind}_not_found`);

          if (kind === 'customer' && body.creditLimit !== undefined) mayChange(request, 'credit');
          if (kind === 'supplier' && BANK_FIELDS.some(([, field]) => body[field] !== undefined)) mayChange(request, 'bank');
          const fields: Array<[string, unknown]> = [];
          const set = (column: string, value: unknown) => { if (value !== undefined) fields.push([column, value === '' ? null : value]); };
          set('name', body.name);
          set('name_ar', body.nameAr);
          set('tax_id', body.taxId);
          set('email', body.email);
          set('phone', body.phone);
          set('payment_term_days', body.paymentTermDays);
          set(s.extra, kind === 'customer' ? body.creditLimit : body.withholdingTaxRate);
          set('is_active', body.isActive);
          if (kind === 'supplier') {
            const bank = Object.entries(bankDetails(body)).filter(([column, value]) => (current[column] ?? null) !== value);
            for (const [column, value] of bank) set(column, value);
            if (bank.length > 0) {
              set('bank_details_changed_by', request.tenantContext!.userId);
              set('bank_details_changed_at', new Date());
            }
          }
          if (body.currency !== undefined) {
            await checkCurrency(request, body.currency);
            set('currency', body.currency);
          }
          if (body.accountId !== undefined && body.accountId !== current.account_id) {
            if (current.account_locked) {
              throw new Refused(409, `${current.name} has posted documents: their balance is on the ${s.account} account, which stays`,
                'party_has_postings', { name: current.name, controlKind: s.account });
            }
            await checkAccount(kind, entityId, body.accountId);
            set('account_id', body.accountId);
          }
          if (fields.length > 0) {
            await fastify.pg.query(
              `UPDATE ${s.table} SET ${fields.map(([column], i) => `${column} = $${i + 2}`).join(', ')}, updated_at = NOW() WHERE id = $1`,
              [partyId, ...fields.map(([, value]) => value)]
            );
          }
          return partyRow((await fastify.pg.query(`${listSelect(kind)} WHERE p.id = $1`, [partyId])).rows[0]);
        });
      }
    );
  }

  // A supplier on payment hold is paid nothing (no payment, no payment run); a customer on sales hold
  // gets no sales order and no posted invoice. Until the hold is lifted.
  for (const kind of ['customer', 'supplier'] as Kind[]) {
    const h = HOLD[kind];
    fastify.post(
      `/entities/:entityId/${SHAPE[kind].path}/:partyId/${h.path}`,
      { schema: { body: orEmptyBody(HoldSchema), response: { 200: PARTY_OUT[kind], ...PartyRefused } }, preHandler: [requireEntityContext, requirePermission(h.permission)] },
      async (request, reply) => {
        const { entityId, partyId } = parseRequest(PartyParams, request.params);
        const body = (request.body as z.output<typeof HoldSchema>);
        return refusing(reply, kind, async () => {
          const current = (await fastify.pg.query(`SELECT id FROM ${kind} WHERE id = $1 AND legal_entity_id = $2 FOR UPDATE`, [partyId, entityId])).rows[0];
          if (!current) throw new Refused(404, `${kind === 'customer' ? 'Customer' : 'Supplier'} not found`, `${kind}_not_found`);
          if (body.hold && !body.reason) throw new Refused(400, `Say why the ${kind} is on ${h.words}`, `${h.column}_reason_needed`);
          const c = h.column;
          await fastify.pg.query(
            body.hold
              ? `UPDATE ${kind} SET ${c} = true, ${c}_reason = $2, ${c}_by = $3, ${c}_at = now(), updated_at = now() WHERE id = $1`
              : `UPDATE ${kind} SET ${c} = false, ${c}_reason = NULL, ${c}_by = NULL, ${c}_at = NULL, updated_at = now() WHERE id = $1`,
            body.hold ? [partyId, body.reason, request.tenantContext!.userId] : [partyId]
          );
          return partyRow((await fastify.pg.query(`${listSelect(kind)} WHERE p.id = $1`, [partyId])).rows[0]);
        });
      }
    );
  }
  await partyImportRoutes(fastify);
}
