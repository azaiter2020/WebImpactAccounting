/**
 * Journal import from CSV (journal-import.ts reads the file):
 * - GET  /entities/:entityId/journal-imports: the company's imports, newest first
 * - GET  /entities/:entityId/journal-imports/sample: a sample file
 * - POST /entities/:entityId/journal-imports: check a file (dryRun) or save its journals as DRAFTs,
 *   all or none. Each journal passes the journal form's checks (accounts open for posting,
 *   balance, open period, currencies); the person importing is its preparer, so someone else
 *   approves it. Foreign-currency journals carry their rate in the file: none is looked up.
 */
import type { FastifyInstance } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { Money } from '@impact-erp/domain';
import { RefusalSchema, refusal } from '../../utils/refusal.js';
import { requirePermission } from '../../middleware/auth.js';
import { requireEntityContext } from '../../middleware/tenant-context.js';
import { lockIdempotencyKey } from '../../services/idempotency.js';
import { checkJournalDraft, insertManualJournal, type JournalDraft, type Pg } from './journal-drafts.js';
import { functionalAmount } from './journal-currency.js';
import { derivedKey, journalsFromCsv, sampleCsv, type ImportJournal, type ImportProblem } from './journal-import.js';

const IMPORT_TYPE = 'JOURNALS';
const EntityParams = z.object({ entityId: z.guid() });

const ProblemSchema = z.object({
  line: z.number().int(), journal: z.string(), code: z.string(), message: z.string(),
  details: z.record(z.string(), z.union([z.string(), z.number()])).optional(),
});
const PreviewSchema = z.object({
  reference: z.string(), date: z.string(), description: z.string(), currency: z.string(), lines: z.number().int(),
  /** Total debit in the company's currency. */
  amount: z.string(),
  /** Once saved. */
  journal: z.object({ id: z.guid(), number: z.string() }).optional(),
});
const ResultSchema = z.object({
  dryRun: z.boolean(),
  importId: z.guid().nullable(),
  fileName: z.string(),
  journals: z.array(PreviewSchema),
  problems: z.array(ProblemSchema),
  /** The same import (idempotency key) was saved before: this is what it saved. */
  existed: z.boolean(),
});
const ImportBody = z.object({
  fileName: z.string().trim().min(1).max(255),
  csv: z.string().min(1).max(4_000_000),
  dryRun: z.boolean().default(false),
  idempotencyKey: z.guid(),
});
const HistorySchema = z.object({
  id: z.guid(), fileName: z.string(), status: z.string(), journals: z.number().int(), lines: z.number().int(),
  createdBy: z.object({ id: z.guid(), name: z.string() }), createdAt: z.string(),
});

type Preview = z.infer<typeof PreviewSchema>;
type Lookup = Map<string, string>;

async function lookups(pg: Pg, entityId: string) {
  const map = async (sql: string): Promise<Lookup> => new Map((await pg.query(sql, [entityId])).rows.map((r) => [String(r.key).toLowerCase(), r.id as string]));
  return {
    base: (await pg.query('SELECT base_currency FROM legal_entity WHERE id = $1', [entityId])).rows[0]?.base_currency as string,
    accounts: await map(`SELECT a.id, a.code AS key FROM account a JOIN chart_of_accounts coa ON coa.id = a.chart_of_accounts_id
                         WHERE coa.legal_entity_id = $1 AND coa.is_active`),
    branches: await map('SELECT id, name AS key FROM branch WHERE legal_entity_id = $1'),
    departments: await map('SELECT id, code AS key FROM department WHERE legal_entity_id = $1'),
    costCenters: await map('SELECT id, code AS key FROM cost_center WHERE legal_entity_id = $1'),
    profitCenters: await map('SELECT id, code AS key FROM profit_center WHERE legal_entity_id = $1'),
    projects: await map('SELECT id, code AS key FROM project WHERE legal_entity_id = $1'),
  };
}
type Lookups = Awaited<ReturnType<typeof lookups>>;

/** The journal as the journal form would send it, or the problems that stop it. */
function toDraft(j: ImportJournal, found: Lookups): { draft: JournalDraft } | { problems: ImportProblem[] } {
  const problems: ImportProblem[] = [];
  const fail = (line: number, code: string, message: string, details: Record<string, string | number>) =>
    problems.push({ line, journal: j.reference, code, message, details });
  const currency = j.currency ?? found.base;
  const foreign = currency !== found.base;
  if (foreign && !j.rate) fail(j.line, 'journal_import_rate_needed', `A ${currency} journal needs its rate to ${found.base} in the rate column`, { currency, base: found.base });
  if (!foreign && j.rate && Number(j.rate) !== 1) fail(j.line, 'journal_import_rate_base', `A ${currency} journal has rate 1`, { currency });
  const rate = foreign ? j.rate ?? '1' : '1';

  const lines: JournalDraft['lines'] = [];
  for (const l of j.lines) {
    const accountId = found.accounts.get(l.account.toLowerCase());
    if (!accountId) { fail(l.line, 'journal_import_account', `No account ${l.account} in this company's chart`, { account: l.account }); continue; }
    // record: the kind as the rec.* labels name it (the screen shows it in the reader's language).
    const record = (value: string, map: Lookup, kind: 'branch' | 'department' | 'cost_center' | 'profit_center' | 'project'): string | undefined | null => {
      if (!value) return undefined;
      const id = map.get(value.toLowerCase());
      if (!id) { fail(l.line, 'journal_import_record', `No ${kind.replace('_', ' ')} ${value} in this company`, { record: kind, value }); return null; }
      return id;
    };
    const branchId = record(l.branch, found.branches, 'branch');
    const departmentId = record(l.department, found.departments, 'department');
    const costCenterId = record(l.costCenter, found.costCenters, 'cost_center');
    const profitCenterId = record(l.profitCenter, found.profitCenters, 'profit_center');
    const projectId = record(l.project, found.projects, 'project');
    if ([branchId, departmentId, costCenterId, profitCenterId, projectId].includes(null)) continue;
    const debit = Number(l.debit) > 0;
    const amount = debit ? l.debit : l.credit;
    const func = foreign ? functionalAmount(amount, rate) : amount;
    lines.push({
      accountId, currency, exchangeRate: rate,
      ...(debit ? { debitFunc: func, ...(foreign ? { debitTxn: amount } : {}) } : { creditFunc: func, ...(foreign ? { creditTxn: amount } : {}) }),
      description: l.description || j.description || j.reference,
      ...(branchId ? { branchId } : {}), ...(departmentId ? { departmentId } : {}),
      ...(costCenterId ? { costCenterId } : {}), ...(profitCenterId ? { profitCenterId } : {}),
      ...(projectId ? { projectId } : {}),
      sourceLineReference: `${j.reference}:${l.line}`,
    });
  }
  if (problems.length > 0) return { problems };
  return {
    draft: {
      accountingDate: j.date, transactionCurrency: currency, exchangeRate: rate,
      description: (j.description || j.reference).slice(0, 500), lines,
    },
  };
}

const preview = (j: ImportJournal, draft: JournalDraft | null, base: string): Preview => ({
  reference: j.reference, date: j.date, description: j.description, currency: j.currency ?? base, lines: j.lines.length,
  amount: draft ? Money.toString(Money.sum(draft.lines.map((l) => Money.round(l.debitFunc ?? 0)))) : '0.0000',
});

export async function journalImportRoutes(app: FastifyInstance) {
  const fastify = app.withTypeProvider<ZodTypeProvider>();
  const pg = () => fastify.pg as unknown as Pg;

  fastify.get('/entities/:entityId/journal-imports', {
    schema: {
      params: EntityParams,
      response: { 200: z.object({ imports: z.array(HistorySchema) }) },
      tags: ['Journals'], security: [{ bearerAuth: [] }],
    },
    preHandler: [requireEntityContext, requirePermission('accounting.journal.read')],
  }, async (request) => {
    const rows = await pg().query(
      `SELECT d.id, d.status, d.summary, d.created_at, d.created_by,
              COALESCE(NULLIF(trim(concat_ws(' ', u.profile->>'firstName', u.profile->>'lastName')), ''), u.email) AS created_by_name
       FROM data_import d JOIN "user" u ON u.id = d.created_by
       WHERE d.legal_entity_id = $1 AND d.import_type = $2
       ORDER BY d.created_at DESC LIMIT 50`,
      [request.params.entityId, IMPORT_TYPE]
    );
    return {
      imports: rows.rows.map((r) => ({
        id: r.id, fileName: String(r.summary?.fileName ?? ''), status: r.status,
        journals: Array.isArray(r.summary?.journals) ? r.summary.journals.length : 0, lines: Number(r.summary?.lines ?? 0),
        createdBy: { id: r.created_by, name: r.created_by_name }, createdAt: new Date(r.created_at).toISOString(),
      })),
    };
  });

  fastify.get('/entities/:entityId/journal-imports/sample', {
    schema: {
      params: EntityParams,
      response: { 200: z.object({ csv: z.string() }) },
      tags: ['Journals'], security: [{ bearerAuth: [] }],
    },
    preHandler: [requireEntityContext, requirePermission('accounting.journal.read')],
  }, async () => ({ csv: sampleCsv() }));

  fastify.post('/entities/:entityId/journal-imports', {
    schema: {
      params: EntityParams,
      body: ImportBody,
      response: {
        200: ResultSchema, 201: ResultSchema,
        400: RefusalSchema.extend({ problems: z.array(ProblemSchema).optional() }),
        404: RefusalSchema,
      },
      tags: ['Journals'], security: [{ bearerAuth: [] }],
    },
    preHandler: [requireEntityContext, requirePermission('accounting.journal.create')],
  }, async (request, reply) => {
    const { entityId } = request.params;
    const { fileName, csv, dryRun, idempotencyKey } = request.body;
    const { tenantId, userId } = request.tenantContext!;

    // The same import sent again: what it saved.
    const earlier = async (client: { query: Pg['query'] }) => {
      const found = await client.query(
        `SELECT id, summary FROM data_import WHERE tenant_id = $1 AND idempotency_key = $2 AND import_type = $3 AND legal_entity_id = $4`,
        [tenantId, idempotencyKey, IMPORT_TYPE, entityId]
      );
      const row = found.rows[0];
      return row ? { dryRun: false, importId: row.id as string, fileName: String(row.summary.fileName), journals: row.summary.journals as Preview[], problems: [], existed: true } : null;
    };
    if (!dryRun) {
      const again = await earlier(pg());
      if (again) return reply.code(200).send(again);
    }

    const parsed = journalsFromCsv(csv);
    const problems = [...parsed.problems];
    const found = await lookups(pg(), entityId);
    if (!found.base) return reply.code(404).send(refusal('entity_not_found', 'Legal entity not found'));
    const ready: Array<{ journal: ImportJournal; draft: JournalDraft; checked: Exclude<Awaited<ReturnType<typeof checkJournalDraft>>, { error: string }> }> = [];
    const previews: Preview[] = [];
    for (const j of parsed.journals) {
      if (problems.some((p) => p.journal === j.reference)) { previews.push(preview(j, null, found.base)); continue; }
      const made = toDraft(j, found);
      if ('problems' in made) { problems.push(...made.problems); previews.push(preview(j, null, found.base)); continue; }
      previews.push(preview(j, made.draft, found.base));
      const checked = await checkJournalDraft(pg(), entityId, made.draft);
      if ('error' in checked) {
        const details = Object.fromEntries(Object.entries(checked.details ?? {}).filter(([, v]) => typeof v === 'string' || typeof v === 'number')) as Record<string, string | number>;
        problems.push({ line: j.line, journal: j.reference, code: checked.code ?? 'journal_import_refused', message: checked.error, details });
        continue;
      }
      ready.push({ journal: j, draft: made.draft, checked });
    }
    problems.sort((a, b) => a.line - b.line);

    if (dryRun) return { dryRun: true, importId: null, fileName, journals: previews, problems, existed: false };
    if (problems.length > 0) {
      return reply.code(400).send({
        ...refusal('journal_import_problems', `${problems.length} problem${problems.length === 1 ? '' : 's'}: no journal was saved`, { count: problems.length }),
        problems,
      });
    }

    const saved = await pg().transaction(async (client) => {
      await lockIdempotencyKey(client, 'journal_import', entityId, idempotencyKey);
      const again = await earlier(client);
      if (again) return again;
      const importRow = await client.query(
        `INSERT INTO data_import (tenant_id, legal_entity_id, import_type, source_format, status, summary, idempotency_key, created_by)
         VALUES ($1, $2, $3, 'CSV', 'COMPLETED', '{}', $4, $5) RETURNING id`,
        [tenantId, entityId, IMPORT_TYPE, idempotencyKey, userId]
      );
      const importId = importRow.rows[0].id as string;
      const journals: Preview[] = [];
      for (const r of ready) {
        const journal = await insertManualJournal(client, {
          tenantId, entityId, userId, draft: r.draft, functionalCurrency: found.base,
          idempotencyKey: derivedKey(`journal-import:${entityId}:${idempotencyKey}:${r.journal.reference}`),
          amounts: r.checked.amounts, periodId: r.checked.periodId,
          documentReference: { type: 'JOURNAL_IMPORT', importId, reference: r.journal.reference, fileName },
        });
        journals.push({ ...previews.find((p) => p.reference === r.journal.reference)!, journal: { id: journal.id, number: journal.journal_number } });
      }
      const lines = ready.reduce((n, r) => n + r.journal.lines.length, 0);
      await client.query(`UPDATE data_import SET summary = $2, updated_at = NOW() WHERE id = $1`,
        [importId, JSON.stringify({ fileName, journals, lines })]);
      return { dryRun: false, importId, fileName, journals, problems: [], existed: false };
    });
    return reply.code(saved.existed ? 200 : 201).send(saved);
  });
}
