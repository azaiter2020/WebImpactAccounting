/**
 * Customers and suppliers from CSV (party-import.ts reads the file):
 * - GET  /entities/:entityId/{customers|suppliers}/export: the company's list as CSV, in the import's columns
 * - GET  /entities/:entityId/{customers|suppliers}/import/sample: a sample file
 * - POST /entities/:entityId/{customers|suppliers}/import: check a file (dryRun) or add its parties,
 *   all or none. Each needs a new code, a currency the company uses, and a receivable (asset) or
 *   payable (liability) account of the company that is active and takes postings: the row's
 *   `account` code, else the account chosen for the whole file.
 */
import type { FastifyInstance } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { RefusalSchema, refusal } from '../../utils/refusal.js';
import { requirePermission } from '../../middleware/auth.js';
import { requireEntityContext } from '../../middleware/tenant-context.js';
import { lockIdempotencyKey } from '../../services/idempotency.js';
import { currenciesNotInUse } from '../masterdata/currencies-in-use.js';
import { toCsv } from '../../utils/csv-table.js';
import { PARTY_CSV_COLUMNS, partiesFromCsv, samplePartyCsv, type PartyKind, type PartyProblem, type PartyRow } from './party-import.js';
import { SEES_BANK, SEES_CREDIT, fieldRefusal } from '../../services/field-access.js';

const SHAPE = {
  customer: { table: 'customer', path: 'customers', create: 'ar.customer.create', read: 'ar.customer.read', accountType: 'ASSET', importType: 'CUSTOMERS' },
  supplier: { table: 'supplier', path: 'suppliers', create: 'ap.supplier.create', read: 'ap.supplier.read', accountType: 'LIABILITY', importType: 'SUPPLIERS' },
} as const;

const EntityParams = z.object({ entityId: z.guid() });
const ProblemSchema = z.object({
  line: z.number().int(), party: z.string(), code: z.string(), message: z.string(),
  details: z.record(z.string(), z.union([z.string(), z.number()])).optional(),
});
const PreviewSchema = z.object({
  code: z.string(), name: z.string(), nameAr: z.string().nullable(), currency: z.string().nullable(), paymentTermDays: z.number().int(),
  account: z.string().nullable(), id: z.guid().optional(),
});
const ResultSchema = z.object({
  dryRun: z.boolean(), importId: z.guid().nullable(), fileName: z.string(), parties: z.array(PreviewSchema), problems: z.array(ProblemSchema), existed: z.boolean(),
});
const ImportBody = z.object({
  fileName: z.string().trim().min(1).max(255),
  csv: z.string().min(1).max(4_000_000),
  /** The control account of rows that name none. */
  accountId: z.guid().optional(),
  dryRun: z.boolean().default(false),
  idempotencyKey: z.guid(),
});

type Preview = z.infer<typeof PreviewSchema>;
type Account = { id: string; code: string; account_type: string; is_active: boolean; blocked_for_posting: boolean };

export async function partyImportRoutes(app: FastifyInstance) {
  const fastify = app.withTypeProvider<ZodTypeProvider>();

  for (const kind of ['customer', 'supplier'] as PartyKind[]) {
    const s = SHAPE[kind];
    const accountName = kind === 'customer' ? 'receivable' : 'payable';

    fastify.get(`/entities/:entityId/${s.path}/export`, {
      schema: { params: EntityParams, response: { 200: z.object({ csv: z.string(), count: z.number().int() }) }, tags: ['Receivables & payables'], security: [{ bearerAuth: [] }] },
      preHandler: [requireEntityContext, requirePermission(s.read)],
    }, async (request) => {
      // Credit limits and bank details are left blank for someone who may not see them.
      const sees = request.user!.permissions.includes(kind === 'customer' ? SEES_CREDIT : SEES_BANK);
      const extra = kind === 'customer' ? 'credit_limit' : 'withholding_tax_rate';
      const rows = (await fastify.pg.query(
        `SELECT p.code, p.name, p.name_ar, p.tax_id, p.email, p.phone, trim(p.currency) AS currency, p.payment_term_days,
                a.code AS account, p.${extra}::text AS extra${kind === 'supplier' ? ', p.bank_name, p.bank_account_name, p.bank_account_number, p.iban, p.swift_bic' : ''}
         FROM ${s.table} p LEFT JOIN account a ON a.id = p.account_id
         WHERE p.legal_entity_id = $1 ORDER BY p.code`,
        [request.params.entityId]
      )).rows;
      // Amounts without trailing zeros: 5000.0000 is written 5000.
      const plain = (v: string | null) => (v === null ? '' : v.includes('.') ? v.replace(/\.?0+$/, '') : v);
      return {
        csv: toCsv(PARTY_CSV_COLUMNS[kind], rows.map((r) => [
          r.code, r.name, r.name_ar, r.tax_id, r.email, r.phone, r.currency, r.payment_term_days, r.account, kind === 'customer' && !sees ? '' : plain(r.extra),
          ...(kind === 'supplier' && !sees ? ['', '', '', '', ''] : kind === 'supplier' ? [r.bank_name, r.bank_account_name, r.bank_account_number, r.iban, r.swift_bic] : []),
        ])),
        count: rows.length,
      };
    });

    fastify.get(`/entities/:entityId/${s.path}/import/sample`, {
      schema: { params: EntityParams, response: { 200: z.object({ csv: z.string() }) }, tags: ['Receivables & payables'], security: [{ bearerAuth: [] }] },
      preHandler: [requireEntityContext, requirePermission(s.read)],
    }, async () => ({ csv: samplePartyCsv(kind) }));

    fastify.post(`/entities/:entityId/${s.path}/import`, {
      schema: {
        params: EntityParams, body: ImportBody,
        response: { 200: ResultSchema, 201: ResultSchema, 400: RefusalSchema.extend({ problems: z.array(ProblemSchema).optional() }) },
        tags: ['Receivables & payables'], security: [{ bearerAuth: [] }],
      },
      preHandler: [requireEntityContext, requirePermission(s.create)],
    }, async (request, reply) => {
      const { entityId } = request.params;
      const { fileName, csv, accountId, dryRun, idempotencyKey } = request.body;
      const { tenantId, userId } = request.tenantContext!;

      const earlier = async (client: { query: typeof fastify.pg.query }) => {
        const found = await client.query(
          'SELECT id, summary FROM data_import WHERE tenant_id = $1 AND idempotency_key = $2 AND import_type = $3 AND legal_entity_id = $4',
          [tenantId, idempotencyKey, s.importType, entityId]
        );
        const row = found.rows[0];
        return row ? { dryRun: false, importId: row.id as string, fileName: String(row.summary.fileName), parties: row.summary.parties as Preview[], problems: [], existed: true } : null;
      };
      if (!dryRun) {
        const again = await earlier(fastify.pg);
        if (again) return reply.code(200).send(again);
      }

      const parsed = partiesFromCsv(kind, csv);
      const problems: PartyProblem[] = [...parsed.problems];
      const fail = (row: PartyRow, code: string, message: string, details: Record<string, string | number>) =>
        problems.push({ line: row.line, party: row.code, code, message, details });

      // The company's accounts by code, and the one chosen for the whole file.
      const accounts = (await fastify.pg.query(
        `SELECT a.id, a.code, a.account_type, a.is_active, a.blocked_for_posting FROM account a
         JOIN chart_of_accounts c ON c.id = a.chart_of_accounts_id WHERE c.legal_entity_id = $1 AND c.is_active`,
        [entityId]
      )).rows as Account[];
      const byCode = new Map(accounts.map((a) => [a.code.toLowerCase(), a]));
      const fallback = accountId ? accounts.find((a) => a.id === accountId) : undefined;
      if (accountId && !fallback) {
        return reply.code(400).send(refusal('control_account_other', `The ${accountName} account is not an account of this entity`, { controlKind: accountName }));
      }
      const accountProblem = (a: Account): [string, string, Record<string, string | number>] | null => {
        if (!a.is_active) return ['control_account_inactive', `The ${accountName} account ${a.code} is not active`, { controlKind: accountName, account: a.code }];
        if (a.blocked_for_posting) return ['account_blocked', `Account ${a.code} is blocked for posting`, { account: a.code }];
        if (a.account_type !== s.accountType) {
          return [s.accountType === 'ASSET' ? 'control_account_not_asset' : 'control_account_not_liability',
            `The ${accountName} account ${a.code} must be ${s.accountType === 'ASSET' ? 'an asset' : 'a liability'} account`, { controlKind: accountName, account: a.code }];
        }
        return null;
      };
      if (fallback) {
        const wrong = accountProblem(fallback);
        if (wrong) return reply.code(400).send(refusal(wrong[0], wrong[1], wrong[2]));
      }

      const taken = new Set((await fastify.pg.query(`SELECT lower(code) AS code FROM ${s.table} WHERE legal_entity_id = $1`, [entityId])).rows.map((r) => r.code as string));
      const currencies = [...new Set(parsed.rows.map((r) => r.currency).filter((c): c is string => c !== null))];
      const notInUse = currencies.length > 0 ? await currenciesNotInUse(fastify.pg, tenantId, currencies) : [];

      const ready: Array<{ row: PartyRow; account: Account }> = [];
      const hidden = fieldRefusal(request, kind === 'customer' ? 'credit' : 'bank');
      for (const row of parsed.rows) {
        if (hidden && (row.bank !== null || Number(row.creditLimit) > 0)) { fail(row, hidden.code!, hidden.error, hidden.details!); continue; }
        if (taken.has(row.code.toLowerCase())) { fail(row, `${kind}_code_used`, `That ${kind} code is already used`, { code: row.code }); continue; }
        if (row.currency && notInUse.includes(row.currency)) { fail(row, 'currency_not_used', `Not a currency this company uses: ${row.currency}`, { currencies: row.currency }); continue; }
        const account = row.account ? byCode.get(row.account.toLowerCase()) : fallback;
        if (!account) {
          if (row.account) fail(row, 'party_import_account', `No account ${row.account} in this company's chart`, { account: row.account });
          else fail(row, 'party_import_no_account', `Give the ${accountName} account in the account column, or choose one for the whole file`, { controlKind: accountName });
          continue;
        }
        const wrong = accountProblem(account);
        if (wrong) { fail(row, ...wrong); continue; }
        ready.push({ row, account });
      }
      problems.sort((a, b) => a.line - b.line);
      const preview = (row: PartyRow, account?: Account): Preview => ({
        code: row.code, name: row.name, nameAr: row.nameAr, currency: row.currency, paymentTermDays: row.paymentTermDays, account: account?.code ?? row.account,
      });
      const parties = parsed.rows.map((row) => preview(row, ready.find((r) => r.row === row)?.account));

      if (dryRun) return { dryRun: true, importId: null, fileName, parties, problems, existed: false };
      if (problems.length > 0) {
        return reply.code(400).send({
          ...refusal('party_import_problems', `${problems.length} problem${problems.length === 1 ? '' : 's'}: nothing was added`, { count: problems.length }),
          problems,
        });
      }

      const saved = await fastify.pg.transaction(async (client) => {
        await lockIdempotencyKey(client, `${kind}_import`, entityId, idempotencyKey);
        const again = await earlier(client);
        if (again) return again;
        const added: Preview[] = [];
        for (const { row, account } of ready) {
          const inserted = await client.query(
            `INSERT INTO ${s.table} (tenant_id, legal_entity_id, code, name, name_ar, tax_id, email, phone, currency, payment_term_days,
               ${kind === 'customer' ? 'credit_limit' : 'withholding_tax_rate'}, account_id, is_active)
             VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, true) RETURNING id`,
            [tenantId, entityId, row.code, row.name, row.nameAr, row.taxId, row.email, row.phone, row.currency, row.paymentTermDays,
              kind === 'customer' ? row.creditLimit : row.withholdingTaxRate, account.id]
          );
          if (row.bank) {
            // Bank details from a file count as changed by the person importing it: someone else releases payments to them.
            await client.query(
              `UPDATE supplier SET bank_name = $2, bank_account_name = $3, bank_account_number = $4, iban = $5, swift_bic = $6,
                 bank_details_changed_by = $7, bank_details_changed_at = now() WHERE id = $1`,
              [inserted.rows[0].id, row.bank.bankName, row.bank.bankAccountName, row.bank.bankAccountNumber, row.bank.iban, row.bank.swiftBic, userId]
            );
          }
          added.push({ ...preview(row, account), id: inserted.rows[0].id });
        }
        const importRow = await client.query(
          `INSERT INTO data_import (tenant_id, legal_entity_id, import_type, source_format, status, summary, idempotency_key, created_by)
           VALUES ($1, $2, $3, 'CSV', 'COMPLETED', $4, $5, $6) RETURNING id`,
          [tenantId, entityId, s.importType, JSON.stringify({ fileName, parties: added }), idempotencyKey, userId]
        );
        return { dryRun: false, importId: importRow.rows[0].id as string, fileName, parties: added, problems: [], existed: false };
      }).catch((error: unknown) => {
        // Added by someone else since the check.
        if ((error as { code?: string })?.code === '23505') return null;
        throw error;
      });
      if (!saved) return reply.code(400).send(refusal(`${kind}_code_used`, `That ${kind} code is already used`));
      return reply.code(saved.existed ? 200 : 201).send(saved);
    });
  }
}
