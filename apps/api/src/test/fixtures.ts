import { randomUUID } from 'node:crypto';
import { Buffer } from 'node:buffer';
import pg from 'pg';
import argon2 from 'argon2';
import type { FastifyInstance } from 'fastify';

/**
 * Integration-test support. Suites run against a real, migrated database and
 * Redis and are skipped when DATABASE_URL / DATABASE_APP_URL aren't configured.
 * All data is created with unique names and removed in cleanup().
 */
export const integrationEnabled = Boolean(process.env['DATABASE_URL'] && process.env['DATABASE_APP_URL']);

export const PASSWORD = 'Correct-Horse-12345';

/** Builds the app in-process. Imported lazily: config validation exits when env is missing. */
export async function startApp(): Promise<FastifyInstance> {
  const { buildApp } = await import('../app.js');
  const app = await buildApp({ logger: false });
  await app.ready();
  return app;
}

export interface Response {
  status: number;
  body: any;
  headers: Record<string, unknown>;
}

export async function call(
  app: FastifyInstance,
  method: 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE',
  url: string,
  options: { token?: string; body?: unknown } = {}
): Promise<Response> {
  const res = await app.inject({
    method,
    url: url.startsWith('/') && !url.startsWith('/api') && !url.startsWith('/health') ? `/api/v1${url}` : url,
    headers: options.token ? { authorization: `Bearer ${options.token}` } : {},
    ...(options.body !== undefined ? { payload: options.body as object } : {}),
  });
  let body: unknown = null;
  try {
    body = res.json();
  } catch {
    body = res.body;
  }
  return { status: res.statusCode, body, headers: res.headers };
}

export async function login(app: FastifyInstance, email: string, extra: Record<string, unknown> = {}) {
  const res = await call(app, 'POST', '/login', { body: { email, password: PASSWORD, ...extra } });
  if (res.status !== 200) throw new Error(`login failed for ${email}: ${res.status} ${JSON.stringify(res.body)}`);
  return res.body as { accessToken: string; refreshToken: string; user: { id: string; tenantId: string; roles: string[] } };
}

export function decodeJwt(token: string): Record<string, unknown> {
  return JSON.parse(Buffer.from(token.split('.')[1]!, 'base64url').toString());
}

/**
 * POST /journals/:id/<action> (submit, approve, reject, cancel, post) with the
 * journal's current version as expectedVersion, as a client that has just
 * loaded it would. Extra body fields (e.g. a reason) are merged in.
 */
export async function journalAction(
  app: FastifyInstance,
  data: TestData,
  id: string,
  action: 'submit' | 'approve' | 'reject' | 'cancel' | 'post',
  token: string,
  body: Record<string, unknown> = {}
): Promise<Response> {
  const found = await data.owner.query('SELECT version FROM journal_header WHERE id = $1', [id]);
  const expectedVersion = (found.rows[0]?.version as number | undefined) ?? 1;
  return call(app, 'POST', `/journals/${id}/${action}`, { token, body: { expectedVersion, ...body } });
}

export interface TestTenant {
  tenantId: string;
  entityId: string;
  periodId: string;
}

/**
 * Delivers a test tenant's waiting emails and says which went out. A running
 * API (the dev server) shares the database and its mail worker may send some
 * first, so this reads the outcome from email_message rather than from the
 * transport: the addresses sent to, and how many were cancelled.
 */
export async function deliverTenantEmails(app: FastifyInstance, owner: pg.Pool, tenantId: string): Promise<{ sentTo: string[]; cancelled: number }> {
  const { deliverPendingEmails } = await import('../services/email.js');
  await deliverPendingEmails(app, { name: 'test', send: async () => {} }, { tenantId });
  // A message another worker claimed stays PENDING until it is through.
  for (let i = 0; i < 50; i++) {
    const waiting = (await owner.query("SELECT count(*)::int AS n FROM email_message WHERE tenant_id = $1 AND status = 'PENDING' AND next_attempt_at > now()", [tenantId])).rows[0].n;
    if (!waiting) break;
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
  const rows = (await owner.query("SELECT to_address, status FROM email_message WHERE tenant_id = $1 AND status IN ('SENT', 'CANCELLED')", [tenantId])).rows;
  return { sentTo: rows.filter((r) => r.status === 'SENT').map((r) => r.to_address), cancelled: rows.filter((r) => r.status === 'CANCELLED').length };
}

export class TestData {
  readonly owner: pg.Pool;
  private readonly stamp = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  private readonly tenants: string[] = [];
  private readonly users: string[] = [];
  private passwordHash?: Promise<string>;

  constructor() {
    this.owner = new pg.Pool({ connectionString: process.env['DATABASE_URL'], max: 3 });
  }

  email(label: string): string {
    return `${label}-${this.stamp}@test.invalid`;
  }

  /** A tenant with one legal entity, a 2026 fiscal calendar and an open December period. */
  async tenant(label: string): Promise<TestTenant> {
    const tenantId = (await this.owner.query(`INSERT INTO tenant (name) VALUES ($1) RETURNING id`, [`test-${label}-${this.stamp}`])).rows[0].id;
    this.tenants.push(tenantId);
    const entityId = (await this.owner.query(
      `INSERT INTO legal_entity (tenant_id, name, legal_name, base_currency) VALUES ($1, $2, $2, 'USD') RETURNING id`,
      [tenantId, `Entity ${label}`]
    )).rows[0].id;
    const calendarId = (await this.owner.query(
      `INSERT INTO fiscal_calendar (legal_entity_id, name, year, start_date, end_date) VALUES ($1, 'FY2026', 2026, '2026-01-01', '2026-12-31') RETURNING id`,
      [entityId]
    )).rows[0].id;
    const periodId = (await this.owner.query(
      `INSERT INTO period (fiscal_calendar_id, period_number, start_date, end_date, state) VALUES ($1, 12, '2026-12-01', '2026-12-31', 'OPEN') RETURNING id`,
      [calendarId]
    )).rows[0].id;
    return { tenantId, entityId, periodId };
  }

  /** Lets the tenant use these catalogue currencies (beyond its entity's base currency, USD). */
  async currencies(tenant: TestTenant, ...codes: string[]): Promise<void> {
    await this.owner.query(
      `INSERT INTO tenant_currency (tenant_id, currency_code) SELECT $1, unnest($2::text[]) ON CONFLICT DO NOTHING`,
      [tenant.tenantId, codes]
    );
  }

  /**
   * An active user with PASSWORD, optionally a member of a tenant with a system role.
   * `id` fixes the user's id, e.g. one that is not an RFC 9562 UUID, like the seeded users'.
   */
  async user(label: string, options: { tenant?: TestTenant; role?: string; profile?: object; id?: string } = {}): Promise<{ id: string; email: string }> {
    this.passwordHash ??= argon2.hash(PASSWORD);
    const email = this.email(label);
    const id = (await this.owner.query(
      `INSERT INTO "user" (id, email, password_hash, status, profile) VALUES (COALESCE($4::uuid, gen_random_uuid()), $1, $2, 'ACTIVE', $3) RETURNING id`,
      [email, await this.passwordHash, JSON.stringify(options.profile ?? {}), options.id ?? null]
    )).rows[0].id;
    this.users.push(id);
    if (options.tenant) {
      await this.owner.query(`INSERT INTO membership (user_id, tenant_id, status) VALUES ($1, $2, 'ACTIVE')`, [id, options.tenant.tenantId]);
      if (options.role) {
        await this.owner.query(
          `INSERT INTO role_assignment (user_id, tenant_id, role_id, scope_type, granted_by)
           SELECT $1, $2, id, 'TENANT', $1 FROM role WHERE name = $3 AND tenant_id IS NULL`,
          [id, options.tenant.tenantId, options.role]
        );
      }
    }
    return { id, email };
  }

  /**
   * Run one statement with a database guard switched off, to fake data that the guard now
   * refuses (for example a posted invoice that disagrees with its journal, as data from
   * before the guard might). The switch is inside one transaction: no other session ever
   * sees the guard off.
   */
  async withoutGuard(table: string, trigger: string, sql: string, params: unknown[] = []): Promise<void> {
    const client = await this.owner.connect();
    try {
      await client.query('BEGIN');
      await client.query(`ALTER TABLE ${table} DISABLE TRIGGER ${trigger}`);
      await client.query(sql, params);
      await client.query(`ALTER TABLE ${table} ENABLE TRIGGER ${trigger}`);
      await client.query('COMMIT');
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }
  }

  /**
   * Run statements in one transaction, as the owner. Lines of a posted journal must be
   * written together: the database checks at commit that a posted journal balances.
   */
  async transaction<T>(fn: (client: pg.PoolClient) => Promise<T>): Promise<T> {
    const client = await this.owner.connect();
    try {
      await client.query('BEGIN');
      const result = await fn(client);
      await client.query('COMMIT');
      return result;
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }
  }

  /** A journal header (no lines) in the tenant's open period. */
  async journal(tenant: TestTenant, createdBy: string, status: string): Promise<string> {
    const number = `JE-T-${Math.random().toString(36).slice(2, 10)}`;
    return (await this.owner.query(
      `INSERT INTO journal_header (tenant_id, legal_entity_id, journal_number, source, accounting_date, document_date, period_id,
         transaction_currency, exchange_rate, functional_currency, idempotency_key, created_by, status, description)
       VALUES ($1, $2, $3, 'MANUAL', '2026-12-07', '2026-12-07', $4, 'USD', 1, 'USD', $3, $5, $6, 'test journal')
       RETURNING id`,
      [tenant.tenantId, tenant.entityId, number, tenant.periodId, createdBy, status]
    )).rows[0].id;
  }

  async journalStatus(id: string): Promise<string> {
    return (await this.owner.query('SELECT status FROM journal_header WHERE id = $1', [id])).rows[0].status;
  }

  /** Track users created through the API so cleanup removes them. */
  trackUser(id: string): void {
    this.users.push(id);
  }

  /** A tenant made through the API: cleaned up with the others. */
  adoptTenant(tenantId: string): void {
    this.tenants.push(tenantId);
  }

  /**
   * Credit notes name items and exchange journals, which the tenant's cascade may reach first,
   * and a posted one is never deleted while its company exists: remove them with the triggers
   * off, for this transaction only (needs the superuser the tests connect as).
   */
  private async purgeCreditNotes(): Promise<void> {
    const client = await this.owner.connect();
    try {
      await client.query('BEGIN');
      await client.query('SET LOCAL session_replication_role = replica');
      for (const side of ['ar', 'ap']) {
        const notes = `(SELECT id FROM ${side}_credit_note WHERE tenant_id = ANY($1::uuid[]))`;
        // No cascade either with the triggers off: whatever names a credit note goes first.
        await client.query(`DELETE FROM party_refund WHERE ${side}_credit_note_id IN ${notes}`, [this.tenants]);
        await client.query(`DELETE FROM ${side}_credit_note_allocation WHERE credit_note_id IN ${notes}`, [this.tenants]);
        await client.query(`DELETE FROM ${side}_credit_note_line WHERE credit_note_id IN ${notes}`, [this.tenants]);
        await client.query(`DELETE FROM ${side}_credit_note WHERE tenant_id = ANY($1::uuid[])`, [this.tenants]);
      }
      await client.query('COMMIT');
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }
  }

  /** A posted journal (account, debit, credit, employee) and the posted reversal that made it REVERSED: together they change nothing. */
  async reversedPair(tenant: TestTenant, date: string, lines: Array<[accountId: string, debit: number, credit: number, employeeId?: string]>): Promise<void> {
    const post = async (entries: typeof lines, reverses: string | null) => {
      const number = `RV-${randomUUID().slice(0, 8)}`;
      const id = (await this.owner.query(
        `INSERT INTO journal_header (tenant_id, legal_entity_id, journal_number, source, accounting_date, document_date, period_id,
           transaction_currency, exchange_rate, functional_currency, idempotency_key, created_by, status, posted_at, reverses_journal_id)
         VALUES ($1, $2, $3, 'MANUAL', $4, $4, $5, 'USD', 1, 'USD', $3, $6, 'POSTED', NOW(), $7) RETURNING id`,
        [tenant.tenantId, tenant.entityId, number, date, tenant.periodId, randomUUID(), reverses]
      )).rows[0].id as string;
      await this.transaction(async (db) => {
        for (const [n, [accountId, debit, credit, employeeId]] of entries.entries()) {
          await db.query(
            `INSERT INTO journal_line (journal_id, line_number, account_id, debit_txn, credit_txn, debit_func, credit_func, currency, exchange_rate, employee_id)
             VALUES ($1, $2, $3, $4, $5, $4, $5, 'USD', 1, $6)`, [id, n + 1, accountId, debit, credit, employeeId ?? null]
          );
        }
      });
      return id;
    };
    const original = await post(lines, null);
    await post(lines.map(([a, debit, credit, e]) => [a, credit, debit, e]), original);
    await this.owner.query(`UPDATE journal_header SET status = 'REVERSED' WHERE id = $1`, [original]);
  }

  /** audit_event is append-only; only the owner with app.audit_purge = 'on' may delete. */
  private async purgeAudit(): Promise<void> {
    const client = await this.owner.connect();
    try {
      await client.query('BEGIN');
      await client.query("SELECT set_config('app.audit_purge', 'on', true)");
      await client.query('DELETE FROM audit_event WHERE tenant_id = ANY($1::uuid[])', [this.tenants]);
      await client.query('COMMIT');
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }
  }

  async cleanup(): Promise<void> {
    try {
      // Tenant deletes cascade to entities, memberships, role assignments, journals, etc.
      if (this.tenants.length) {
        // depreciation_line -> fixed_asset does not cascade: clear the runs (and their lines) first.
        await this.owner.query('DELETE FROM depreciation_run WHERE tenant_id = ANY($1::uuid[])', [this.tenants]);
        // Allocations -> invoices don't cascade either: clear receipts and payments (and their allocations) first.
        await this.owner.query('DELETE FROM bank_statement WHERE tenant_id = ANY($1::uuid[])', [this.tenants]);
        await this.owner.query('DELETE FROM ar_statement_email WHERE tenant_id = ANY($1::uuid[])', [this.tenants]);
        await this.owner.query('DELETE FROM ar_payment_reminder WHERE tenant_id = ANY($1::uuid[])', [this.tenants]);
        await this.owner.query('DELETE FROM ar_receipt WHERE tenant_id = ANY($1::uuid[])', [this.tenants]);
        await this.owner.query('DELETE FROM ap_payment_run WHERE tenant_id = ANY($1::uuid[])', [this.tenants]);
        await this.owner.query('DELETE FROM ap_payment WHERE tenant_id = ANY($1::uuid[])', [this.tenants]);
        // Expense claims name the cash movement that paid them: clear them (and their lines) first.
        await this.owner.query('DELETE FROM expense_claim WHERE tenant_id = ANY($1::uuid[])', [this.tenants]);
        // Payroll runs recovering advances name them: clear those recoveries first.
        await this.owner.query('DELETE FROM payroll_advance_recovery WHERE tenant_id = ANY($1::uuid[])', [this.tenants]);
        await this.owner.query('DELETE FROM employee_advance WHERE tenant_id = ANY($1::uuid[])', [this.tenants]);
        await this.owner.query('DELETE FROM employee_leave WHERE tenant_id = ANY($1::uuid[])', [this.tenants]);
        await this.owner.query('DELETE FROM project_time WHERE tenant_id = ANY($1::uuid[])', [this.tenants]);
        await this.owner.query('DELETE FROM cash_transaction WHERE tenant_id = ANY($1::uuid[])', [this.tenants]);
        // payroll_line -> payroll_employee does not cascade: clear the runs (and their lines) first.
        await this.owner.query('DELETE FROM payroll_run WHERE tenant_id = ANY($1::uuid[])', [this.tenants]);
        // Invoice lines billing order lines do not cascade either: unlink them first.
        await this.owner.query(`UPDATE ar_invoice_line SET sales_order_line_id = NULL WHERE sales_order_line_id IN (
          SELECT l.id FROM sales_order_line l JOIN sales_order o ON o.id = l.order_id WHERE o.tenant_id = ANY($1::uuid[]))`, [this.tenants]);
        // Quotations name sales orders and items: clear them (and their lines) before both.
        await this.owner.query('DELETE FROM sales_quotation WHERE tenant_id = ANY($1::uuid[])', [this.tenants]);
        // Customer relations name customers and each other: activities, then opportunities, then leads.
        for (const table of ['crm_activity', 'crm_opportunity', 'crm_lead']) await this.owner.query(`DELETE FROM ${table} WHERE tenant_id = ANY($1::uuid[])`, [this.tenants]);
        await this.owner.query('DELETE FROM purchase_requisition WHERE tenant_id = ANY($1::uuid[])', [this.tenants]);
        // Price lists name items, and customers name price lists: unlink the customers, then clear the lists (and their prices).
        await this.owner.query('UPDATE customer SET price_list_id = NULL WHERE tenant_id = ANY($1::uuid[]) AND price_list_id IS NOT NULL', [this.tenants]);
        await this.owner.query('DELETE FROM price_list WHERE tenant_id = ANY($1::uuid[])', [this.tenants]);
        // Order lines -> items do not cascade: clear the orders (and their lines) first.
        await this.owner.query('DELETE FROM sales_order WHERE tenant_id = ANY($1::uuid[])', [this.tenants]);
        await this.owner.query('DELETE FROM purchase_order WHERE tenant_id = ANY($1::uuid[])', [this.tenants]);
        await this.purgeCreditNotes();
        await this.owner.query('DELETE FROM tenant WHERE id = ANY($1::uuid[])', [this.tenants]);
        await this.purgeAudit();
      }
      await this.owner.query(`DELETE FROM "user" WHERE id = ANY($1::uuid[]) OR email LIKE $2`, [this.users, `%-${this.stamp}@test.invalid`]);
    } finally {
      await this.owner.end();
    }
  }
}

/**
 * A reply with its exact decimal amounts ("1250.0000", gap G-14) read back as
 * numbers, for tests of report logic written with small amounts. Only strings
 * with a decimal point are read, so dates, codes and ids stay text. Tests of
 * the exact strings themselves use call().
 */
export function asNumbers(value: unknown): unknown {
  if (typeof value === 'string') return /^-?\d+\.\d+$/.test(value) ? Number(value) : value;
  if (Array.isArray(value)) return value.map(asNumbers);
  if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, asNumbers(v)]));
  return value;
}

/** call(), with the reply's amounts read as numbers (asNumbers). */
export async function callReadingAmounts(...args: Parameters<typeof call>): Promise<Response> {
  const res = await call(...args);
  return { ...res, body: asNumbers(res.body) };
}
