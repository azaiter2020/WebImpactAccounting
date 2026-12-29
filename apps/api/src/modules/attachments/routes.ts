import { Buffer } from 'node:buffer';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { env } from '../../config/index.js';
import { authenticateToken, requireHeldPermission, requirePermission } from '../../middleware/auth.js';
import { requireEntityContext } from '../../middleware/tenant-context.js';
import { READ as CLAIM_READ } from '../ar-ap-cash/expense-claims.js';
import { parseRequest } from '../../utils/request-validation.js';
import { refusal, RefusalSchema, type Refusal as RefusalBody } from '../../utils/refusal.js';

/** The file check's words (services/file-storage.ts) with their code. */
function fileRefusal(problem: string, fileName: string): RefusalBody {
  if (problem === 'The file is empty') return refusal('file_empty', problem);
  if (problem.startsWith('The file is larger')) return refusal('file_too_large', problem, { megabytes: 10 });
  if (problem.startsWith('Only ')) return refusal('file_type_not_allowed', problem);
  const ext = fileName.includes('.') ? fileName.slice(fileName.lastIndexOf('.') + 1).toUpperCase() : '';
  return refusal('file_content_mismatch', problem, { type: ext });
}
import {
  MAX_ATTACHMENT_BYTES, attachmentType, cleanFileName, contentDisposition, directoryStorage, sha256, type FileStorage,
} from '../../services/file-storage.js';
import { s3Storage } from '../../services/s3-storage.js';

/**
 * Files attached to a journal or document as its evidence: the supplier's invoice, a
 * bank advice, a contract. Any record of the company can take files; a file is removed
 * only while its record is still a draft (a journal also when rejected). Once the record
 * is posted or issued, its files stay with it. A customer's or supplier's files (a contract,
 * a registration certificate) have no such lock: they can be removed at any time.
 * Uploads are the raw file (not a form), at most 10 MB, PDF, PNG, JPEG, CSV, XLSX or DOCX, checked by content as well as name.
 */

/**
 * status: the SQL giving the record's state, when it is not its status column.
 * reference: the SQL naming the record to a person (its number or code), for the file register.
 */
type Owner = { table: string; removableWhile: readonly string[]; reference: string; status?: string };

export const ATTACHMENT_OWNERS: Readonly<Record<string, Owner>> = {
  journal: { table: 'journal_header', removableWhile: ['DRAFT', 'REJECTED'], reference: 'journal_number' },
  ar_invoice: { table: 'ar_invoice', removableWhile: ['DRAFT'], reference: 'invoice_number' },
  ap_invoice: { table: 'ap_invoice', removableWhile: ['DRAFT'], reference: 'invoice_number' },
  ar_receipt: { table: 'ar_receipt', removableWhile: [], reference: 'receipt_number' },
  ap_payment: { table: 'ap_payment', removableWhile: [], reference: 'payment_number' },
  fixed_asset: { table: 'fixed_asset', removableWhile: [], reference: 'asset_number' },
  expense_claim: { table: 'expense_claim', removableWhile: ['DRAFT', 'REJECTED'], reference: 'claim_number' },
  customer: { table: 'customer', removableWhile: ['OPEN'], status: "'OPEN'", reference: "code || ' ' || name" },
  supplier: { table: 'supplier', removableWhile: ['OPEN'], status: "'OPEN'", reference: "code || ' ' || name" },
  sales_order: { table: 'sales_order', removableWhile: ['DRAFT'], reference: 'order_number' },
  purchase_order: { table: 'purchase_order', removableWhile: ['DRAFT'], reference: 'order_number' },
  sales_quotation: { table: 'sales_quotation', removableWhile: ['DRAFT'], reference: 'quotation_number' },
  purchase_requisition: { table: 'purchase_requisition', removableWhile: ['DRAFT', 'REJECTED'], reference: 'requisition_number' },
  ar_credit_note: { table: 'ar_credit_note', removableWhile: ['DRAFT'], reference: 'credit_number' },
  ap_credit_note: { table: 'ap_credit_note', removableWhile: ['DRAFT'], reference: 'credit_number' },
  // A transfer between the company's cash accounts (the bank's advice): posted as made, its files stay.
  cash_transaction: { table: 'cash_transaction', removableWhile: [], reference: 'transaction_number' },
  project: { table: 'project', removableWhile: ['ACTIVE'], reference: "code || ' ' || name" },
  // The bank's own statement: removable, like the statement itself, until one of its lines is matched.
  bank_statement: {
    table: 'bank_statement', removableWhile: ['OPEN'], reference: "to_char(statement_date, 'YYYY-MM-DD')",
    status: `CASE WHEN EXISTS (SELECT 1 FROM bank_statement_line l WHERE l.statement_id = bank_statement.id AND l.status = 'MATCHED')
            THEN 'MATCHED' ELSE 'OPEN' END`,
  },
};

/** Files one record can hold. */
export const MAX_FILES_PER_RECORD = 50;

/**
 * The permissions that open each kind of record, any one being enough: the same as its own routes ask for.
 * A file is evidence for its record, so a person who cannot open the record sees none of its files.
 */
const OPENS: Readonly<Record<string, readonly string[]>> = {
  journal: ['accounting.journal.read'],
  ar_invoice: ['ar.invoice.read'],
  ap_invoice: ['ap.invoice.read'],
  ar_receipt: ['ar.invoice.read'],
  ap_payment: ['ap.invoice.read'],
  fixed_asset: ['assets.asset.read'],
  expense_claim: CLAIM_READ,
  customer: ['ar.customer.read'],
  supplier: ['ap.supplier.read'],
  sales_order: ['sales.order.read'],
  purchase_order: ['purchase.order.read'],
  sales_quotation: ['sales.quotation.read'],
  purchase_requisition: ['purchase.requisition.read'],
  ar_credit_note: ['ar.invoice.read'],
  ap_credit_note: ['ap.invoice.read'],
  // A cash entry is opened on the cash screens or as its journal.
  cash_transaction: ['cash.transfer.create', 'cash.account.manage', 'accounting.reconcile', 'accounting.journal.read'],
  project: ['projects.project.read'],
  bank_statement: ['accounting.reconcile', 'cash.statement.read'],
};
/** The kinds of record these permissions open. */
export const openableKinds = (permissions: readonly string[]): string[] =>
  Object.keys(ATTACHMENT_OWNERS).filter((kind) => (OPENS[kind] ?? []).some((p) => permissions.includes(p)));

const OwnerType = z.enum(Object.keys(ATTACHMENT_OWNERS) as [string, ...string[]]);
/** The file register: the files of the records the person can open, newest first, by kind of record or by file name. */
const RegisterQuery = z.object({
  ownerType: OwnerType.optional(),
  q: z.string().trim().max(200).optional(),
  limit: z.coerce.number().int().min(1).max(200).default(100),
  before: z.string().uuid().optional(),
});
/** The record a file belongs to, as a person would name it (null when the record is gone). */
const REFERENCE_SQL = `CASE a.owner_type ${Object.entries(ATTACHMENT_OWNERS)
  .map(([type, owner]) => `WHEN '${type}' THEN (SELECT ${owner.reference} FROM ${owner.table} o WHERE o.id = a.owner_id)`).join(' ')} END`;
const OwnerQuery = z.object({ ownerType: OwnerType, ownerId: z.string().uuid() });
const UploadQuery = OwnerQuery.extend({ fileName: z.string().min(1).max(1000) });
const AttachmentParams = z.object({ entityId: z.string().uuid(), attachmentId: z.string().uuid() });

type Queryable = { query: (text: string, params?: unknown[]) => Promise<{ rows: Array<Record<string, unknown>> }> };
type Row = {
  id: string; owner_type: string; owner_id: string; file_name: string; file_size: string | number; mime_type: string;
  checksum: string; uploaded_by: string; uploaded_by_email: string | null; uploaded_at: Date; storage_key?: string;
};

const userOf = (request: FastifyRequest) => (request as unknown as { tenantContext: { tenantId: string; userId: string } }).tenantContext;

const SELECT = `SELECT a.id, a.owner_type, a.owner_id, a.file_name, a.file_size, a.mime_type, a.checksum, a.storage_key,
                       a.uploaded_by, a.uploaded_at, u.email AS uploaded_by_email
                FROM attachment a LEFT JOIN "user" u ON u.id = a.uploaded_by`;

/**
 * For the file register: a cash entry has no screen of its own, so its
 * journal is where a person opens it (null for every other record).
 */
const CASH_JOURNAL_SQL = `CASE WHEN a.owner_type = 'cash_transaction'
  THEN (SELECT t.journal_id FROM cash_transaction t WHERE t.id = a.owner_id AND t.legal_entity_id = a.legal_entity_id) END`;

/** What the list, register and upload answer. Loose: extra fields pass through. */
const AttachmentOut = z.object({
  id: z.string(), ownerType: z.string(), ownerId: z.string(), fileName: z.string(), fileSize: z.number(), mimeType: z.string(), checksum: z.string(),
  uploadedBy: z.string().nullable(), uploadedByEmail: z.string().nullable(), uploadedAt: z.string(),
}).loose();
const AttachmentListOut = z.object({ attachments: z.array(AttachmentOut) });
const RegisterOut = z.object({
  attachments: z.array(AttachmentOut.extend({ reference: z.string().nullable(), journalId: z.string().nullable() }).loose()), more: z.boolean(),
});

function view(row: Row) {
  return {
    id: row.id, ownerType: row.owner_type, ownerId: row.owner_id, fileName: row.file_name,
    fileSize: Number(row.file_size), mimeType: row.mime_type, checksum: row.checksum,
    uploadedBy: row.uploaded_by, uploadedByEmail: row.uploaded_by_email, uploadedAt: row.uploaded_at,
  };
}

async function ownerStatus(db: Queryable, entityId: string, ownerType: string, ownerId: string, lock = false) {
  const owner = ATTACHMENT_OWNERS[ownerType]!;
  const row = (await db.query(
    `SELECT ${owner.status ?? 'status'} AS status FROM ${owner.table} WHERE id = $1 AND legal_entity_id = $2${lock ? ' FOR UPDATE' : ''}`, [ownerId, entityId]
  )).rows[0] as { status: string } | undefined;
  return row?.status ?? null;
}

/** The folder attached files are kept in: ATTACHMENT_DIR, or storage/attachments at the repo root. */
export function attachmentDirectory() {
  if (env.ATTACHMENT_DIR) return env.ATTACHMENT_DIR;
  // src/modules/attachments or dist/modules/attachments → the repo root.
  return import.meta.url
    ? fileURLToPath(new URL('../../../../../storage/attachments', import.meta.url))
    : path.resolve('storage', 'attachments');
}

let shared: FileStorage | null = null;
/** The store the API keeps attached files in. */
export function attachmentStorage(): FileStorage {
  shared ??= env.ATTACHMENT_STORAGE === 's3'
    ? s3Storage({
      endpoint: env.S3_ENDPOINT ?? `https://s3.${env.S3_REGION}.amazonaws.com`,
      region: env.S3_REGION,
      bucket: env.S3_BUCKET!,
      accessKeyId: env.S3_ACCESS_KEY_ID!,
      secretAccessKey: env.S3_SECRET_ACCESS_KEY!,
      // A custom endpoint is usually MinIO or similar: path style unless told otherwise.
      pathStyle: env.S3_FORCE_PATH_STYLE ? env.S3_FORCE_PATH_STYLE === 'true' : !!env.S3_ENDPOINT,
      prefix: env.S3_PREFIX,
    })
    : directoryStorage(attachmentDirectory());
  return shared;
}

/**
 * Removes a record's files as the record itself is deleted (a draft invoice): their rows in
 * the caller's transaction; returns a function that removes the bytes, to call after commit.
 */
export async function dropAttachments(db: Queryable, ownerType: string, ownerId: string): Promise<() => Promise<void>> {
  const keys = (await db.query('DELETE FROM attachment WHERE owner_type = $1 AND owner_id = $2 RETURNING storage_key', [ownerType, ownerId]))
    .rows.map((r) => r['storage_key'] as string);
  return async () => {
    for (const key of keys) await attachmentStorage().delete(key).catch(() => undefined);
  };
}

export async function attachmentRoutes(fastify: FastifyInstance, options: { storage?: FileStorage } = {}) {
  const storage = options.storage ?? attachmentStorage();
  const pg = fastify.pg as unknown as Queryable;

  fastify.addHook('preHandler', async (request, reply) => {
    await fastify.authenticateToken(request, reply);
    await fastify.requireTenantContext(request, reply);
  });

  // Uploads are the file itself, whatever its declared type; only these routes see this parser.
  fastify.removeAllContentTypeParsers();
  fastify.addContentTypeParser('*', { parseAs: 'buffer', bodyLimit: MAX_ATTACHMENT_BYTES }, (_request, body, done) => done(null, body));

  fastify.get<{ Params: { entityId: string }; Querystring: Record<string, string> }>(
    '/entities/:entityId/attachments',
    { schema: { querystring: OwnerQuery, response: { 200: AttachmentListOut } }, preHandler: [requireEntityContext, requirePermission('document.attachment.read')] },
    async (request, reply) => {
      const { ownerType, ownerId } = parseRequest(OwnerQuery, request.query);
      await requireHeldPermission(request, reply, OPENS[ownerType]!);
      const rows = (await pg.query(
        `${SELECT} WHERE a.legal_entity_id = $1 AND a.owner_type = $2 AND a.owner_id = $3 ORDER BY a.uploaded_at, a.file_name`,
        [request.params.entityId, ownerType, ownerId]
      )).rows as Row[];
      return { attachments: rows.map(view) };
    }
  );

  fastify.get<{ Params: { entityId: string }; Querystring: Record<string, string> }>(
    '/entities/:entityId/attachments/register',
    { schema: { querystring: RegisterQuery, response: { 200: RegisterOut } }, preHandler: [requireEntityContext, requirePermission('document.attachment.read')] },
    async (request, reply) => {
      const query = parseRequest(RegisterQuery, request.query ?? {});
      const { permissions } = await authenticateToken(request, reply);
      const where = ['a.legal_entity_id = $1', 'a.owner_type = ANY($2::text[])'];
      const params: unknown[] = [request.params.entityId, openableKinds(permissions)];
      if (query.ownerType) { params.push(query.ownerType); where.push(`a.owner_type = $${params.length}`); }
      if (query.q) { params.push(`%${query.q.replace(/[\\%_]/g, (c) => `\\${c}`)}%`); where.push(`a.file_name ILIKE $${params.length}`); }
      if (query.before) {
        params.push(query.before);
        where.push(`(a.uploaded_at, a.id) < (SELECT uploaded_at, id FROM attachment WHERE id = $${params.length} AND legal_entity_id = $1)`);
      }
      params.push(query.limit + 1);
      const rows = (await pg.query(
        `${SELECT.replace('SELECT a.id', `SELECT (${REFERENCE_SQL}) AS reference, (${CASH_JOURNAL_SQL}) AS journal_id, a.id`)}
         WHERE ${where.join(' AND ')} ORDER BY a.uploaded_at DESC, a.id DESC LIMIT $${params.length}`,
        params
      )).rows as Array<Row & { reference: string | null; journal_id: string | null }>;
      const more = rows.length > query.limit;
      return { attachments: rows.slice(0, query.limit).map((row) => ({ ...view(row), reference: row.reference, journalId: row.journal_id })), more };
    }
  );

  fastify.post<{ Params: { entityId: string }; Querystring: Record<string, string> }>(
    '/entities/:entityId/attachments',
    { schema: { querystring: UploadQuery, response: { 201: AttachmentOut, 400: RefusalSchema, 404: RefusalSchema, 409: RefusalSchema, 413: RefusalSchema } }, preHandler: [requireEntityContext, requirePermission('document.attachment.create')] },
    async (request, reply) => {
      const query = parseRequest(UploadQuery, request.query);
      await requireHeldPermission(request, reply, OPENS[query.ownerType]!);
      const { entityId } = request.params;
      const { tenantId, userId } = userOf(request);
      const content = Buffer.isBuffer(request.body) ? request.body : Buffer.alloc(0);
      const fileName = cleanFileName(query.fileName);
      if (!fileName) return reply.code(400).send(refusal('file_name_needed', 'The file needs a name'));
      const type = attachmentType(fileName, content);
      if ('problem' in type) return reply.code(content.length > MAX_ATTACHMENT_BYTES ? 413 : 400).send(fileRefusal(type.problem, fileName));

      const status = await ownerStatus(pg, entityId, query.ownerType, query.ownerId);
      if (status === null) return reply.code(404).send(refusal('attachment_owner_other', "The record is not one of this company's"));
      const held = ((await pg.query(
        'SELECT count(*)::int AS n FROM attachment WHERE owner_type = $1 AND owner_id = $2', [query.ownerType, query.ownerId]
      )).rows[0] as { n: number }).n;
      if (held >= MAX_FILES_PER_RECORD) return reply.code(409).send(refusal('attachment_limit', `A record holds at most ${MAX_FILES_PER_RECORD} files`, { limit: MAX_FILES_PER_RECORD }));

      const key = await storage.put(tenantId, content);
      try {
        const id = ((await pg.query(
          `INSERT INTO attachment (tenant_id, legal_entity_id, owner_type, owner_id, file_name, file_size, mime_type, storage_key, checksum, uploaded_by)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10) RETURNING id`,
          [tenantId, entityId, query.ownerType, query.ownerId, fileName, content.length, type.mime, key, sha256(content), userId]
        )).rows[0] as { id: string }).id;
        const row = (await pg.query(`${SELECT} WHERE a.id = $1`, [id])).rows[0] as Row;
        return reply.code(201).send(view(row));
      } catch (error) {
        await storage.delete(key).catch(() => undefined);
        throw error;
      }
    }
  );

  fastify.get<{ Params: { entityId: string; attachmentId: string } }>(
    '/entities/:entityId/attachments/:attachmentId',
    { preHandler: [requireEntityContext, requirePermission('document.attachment.read')] },
    async (request, reply) => {
      const { entityId, attachmentId } = parseRequest(AttachmentParams, request.params);
      const row = (await pg.query(`${SELECT} WHERE a.id = $1 AND a.legal_entity_id = $2`, [attachmentId, entityId])).rows[0] as Row | undefined;
      if (!row) return reply.code(404).send(refusal('attachment_not_found', 'Attachment not found'));
      await requireHeldPermission(request, reply, OPENS[row.owner_type] ?? []);
      const content = await storage.get(row.storage_key!);
      if (!content) {
        request.log.error({ attachmentId }, 'Attached file missing from storage');
        return reply.code(500).send(refusal('attachment_missing_in_storage', 'The file is missing from storage'));
      }
      if (sha256(content) !== row.checksum) {
        request.log.error({ attachmentId }, 'Attached file does not match its checksum');
        return reply.code(500).send(refusal('attachment_damaged', 'The stored file does not match what was uploaded'));
      }
      return reply
        .header('Content-Type', row.mime_type)
        .header('Content-Length', content.length)
        .header('Content-Disposition', contentDisposition(row.file_name))
        .header('X-Content-Type-Options', 'nosniff')
        .header('Cache-Control', 'private, no-store')
        .header('Content-Security-Policy', "default-src 'none'; sandbox")
        .send(content);
    }
  );

  fastify.delete<{ Params: { entityId: string; attachmentId: string } }>(
    '/entities/:entityId/attachments/:attachmentId',
    { preHandler: [requireEntityContext, requirePermission('document.attachment.delete')] },
    async (request, reply) => {
      const { entityId, attachmentId } = parseRequest(AttachmentParams, request.params);
      const kind = (await pg.query('SELECT owner_type FROM attachment WHERE id = $1 AND legal_entity_id = $2', [attachmentId, entityId])).rows[0]?.['owner_type'];
      if (kind) await requireHeldPermission(request, reply, OPENS[kind as string] ?? []);
      const outcome: { code: number; refused: RefusalBody } | { key: string } = await fastify.pg.transaction(async (client: Queryable) => {
        const row = (await client.query(
          'SELECT owner_type, owner_id, storage_key FROM attachment WHERE id = $1 AND legal_entity_id = $2 FOR UPDATE', [attachmentId, entityId]
        )).rows[0] as { owner_type: string; owner_id: string; storage_key: string } | undefined;
        if (!row) return { code: 404, refused: refusal('attachment_not_found', 'Attachment not found') };
        const status = await ownerStatus(client, entityId, row.owner_type, row.owner_id, true);
        const removable = ATTACHMENT_OWNERS[row.owner_type]!.removableWhile;
        if (status !== null && !removable.includes(status)) {
          return {
            code: 409,
            refused: removable.length === 0
              ? refusal('attachment_fixed_kind', 'Files on this kind of record stay with it')
              : refusal('attachment_fixed_status', `The record is ${status}; its files stay with it`, { documentStatus: status }),
          };
        }
        await client.query('DELETE FROM attachment WHERE id = $1', [attachmentId]);
        return { key: row.storage_key };
      });
      if ('refused' in outcome) return reply.code(outcome.code).send(outcome.refused);
      await storage.delete(outcome.key).catch((error: unknown) => request.log.warn({ error, attachmentId }, 'Attached file not removed from storage'));
      return reply.code(204).send();
    }
  );
}
