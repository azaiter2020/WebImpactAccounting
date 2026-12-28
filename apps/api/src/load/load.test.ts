import { randomUUID } from 'node:crypto';
import { performance } from 'node:perf_hooks';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { TestData, integrationEnabled, login, startApp, type TestTenant } from '../test/fixtures.js';
import { summarize, table, type Kind, type Row } from './load-stats.js';

/**
 * Load test against the PD-011 targets (risk PR1-015). Runs only when asked:
 *
 *   LOAD_TEST=1 npx vitest run src/load/load.test.ts      (from apps/api, with the test database)
 *
 * It makes its own tenant in the test database, as the integration tests do, and serves
 * the API on a free local port, so the calls go over real HTTP. Setup: a chart of
 * LOAD_ACCOUNTS accounts and LOAD_JOURNALS journals, each written by one user and
 * approved and posted by another; those four steps are timed there, LOAD_USERS at a time,
 * against the journal posting target. Then
 * LOAD_USERS signed-in users read for LOAD_SECONDS: the user, the chart, the journal
 * list, one journal, and the trial balance, balance sheet and profit and loss. Only reads
 * are made under load. The run fails when a kind of call misses its p95 target or any
 * call fails. Timings depend on the machine: compare runs on the same one.
 */
const RUN = integrationEnabled && process.env['LOAD_TEST'] === '1';
const n = (name: string, fallback: number) => Number(process.env[name] ?? fallback);
const USERS = n('LOAD_USERS', 20);
const SECONDS = n('LOAD_SECONDS', 20);
const JOURNALS = n('LOAD_JOURNALS', 300);
const ACCOUNTS = n('LOAD_ACCOUNTS', 80);

describe.skipIf(!RUN)('load (PD-011)', () => {
  let app: FastifyInstance;
  let data: TestData;
  let T: TestTenant;
  let base: string;
  let preparers: string[];
  let approvers: string[];
  const accounts: string[] = [];
  const journalIds: string[] = [];
  const samples = new Map<string, { kind: Kind; times: number[]; errors: number }>();

  const timed = async (name: string, kind: Kind, method: string, path: string, token: string, body?: unknown) => {
    const started = performance.now();
    let ok = false;
    let json: { id: string; version: number } | null = null;
    try {
      const res = await fetch(`${base}${path}`, {
        method,
        headers: { authorization: `Bearer ${token}`, ...(body === undefined ? {} : { 'content-type': 'application/json' }) },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      });
      json = (await res.json().catch(() => null)) as typeof json;
      ok = res.ok;
    } finally {
      const entry = samples.get(name) ?? { kind, times: [], errors: 0 };
      if (ok) entry.times.push(performance.now() - started);
      else entry.errors += 1;
      samples.set(name, entry);
    }
    return { ok, json };
  };

  /** Runs the tasks `width` at a time. */
  const inParallel = async <T>(items: readonly T[], width: number, work: (item: T, worker: number) => Promise<void>) => {
    let next = 0;
    await Promise.all(Array.from({ length: Math.min(width, items.length) }, async (_, worker) => {
      while (next < items.length) await work(items[next++]!, worker);
    }));
  };

  beforeAll(async () => {
    app = await startApp();
    data = new TestData();
    T = await data.tenant('load');
    const signIn = async (label: string) => (await login(app, (await data.user(label, { tenant: T, role: 'tenant_admin' })).email)).accessToken;
    preparers = await Promise.all(Array.from({ length: 4 }, (_, i) => signIn(`load-prep-${i}`)));
    approvers = await Promise.all(Array.from({ length: 4 }, (_, i) => signIn(`load-appr-${i}`)));

    const coa = (await data.owner.query(
      `INSERT INTO chart_of_accounts (legal_entity_id, name) VALUES ($1, 'Load test') RETURNING id`, [T.entityId]
    )).rows[0].id;
    for (let i = 0; i < ACCOUNTS; i += 1) {
      const [type, normal, first] = i % 4 === 0 ? ['REVENUE', 'CREDIT', '4'] : i % 4 === 1 ? ['EXPENSE', 'DEBIT', '6'] : i % 4 === 2 ? ['ASSET', 'DEBIT', '1'] : ['LIABILITY', 'CREDIT', '2'];
      accounts.push((await data.owner.query(
        `INSERT INTO account (chart_of_accounts_id, code, name_en, name_ar, account_type, normal_balance, active_from)
         VALUES ($1, $2, $2, $2, $3, $4, '2026-01-01') RETURNING id`,
        [coa, `${first}${String(i).padStart(4, '0')}`, type, normal]
      )).rows[0].id);
    }

    await app.listen({ port: 0, host: '127.0.0.1' });
    const address = app.server.address();
    base = `http://127.0.0.1:${typeof address === 'object' && address ? address.port : 0}/api/v1`;

    // Journals of four lines each, written, submitted, approved and posted over HTTP.
    await inParallel(Array.from({ length: JOURNALS }, (_, i) => i), USERS, async (i, worker) => {
      const preparer = preparers[worker % preparers.length]!;
      const approver = approvers[worker % approvers.length]!;
      const pick = (k: number) => accounts[(i * 7 + k * 13) % accounts.length]!;
      const amount = 100 + (i % 50) * 10;
      const line = (accountId: string, debit: number, credit: number) =>
        ({ accountId, debitFunc: debit, creditFunc: credit, currency: 'USD', exchangeRate: 1, description: 'load' });
      const created = await timed('journal: create', 'posting', 'POST', `/entities/${T.entityId}/journals`, preparer, {
        accountingDate: '2026-12-07', transactionCurrency: 'USD', exchangeRate: 1, description: `load ${i}`, idempotencyKey: randomUUID(),
        lines: [line(pick(0), amount, 0), line(pick(1), amount / 2, 0), line(pick(2), 0, amount), line(pick(3), 0, amount / 2)],
      });
      if (!created.ok) return;
      const id = created.json!.id;
      const submitted = await timed('journal: submit', 'posting', 'POST', `/journals/${id}/submit`, preparer, { expectedVersion: created.json!.version });
      if (!submitted.ok) return;
      const approved = await timed('journal: approve', 'posting', 'POST', `/journals/${id}/approve`, approver, { expectedVersion: submitted.json!.version });
      if (!approved.ok) return;
      const posted = await timed('journal: post', 'posting', 'POST', `/journals/${id}/post`, approver, { expectedVersion: approved.json!.version });
      if (posted.ok) journalIds.push(id);
    });
  }, 600_000);

  afterAll(async () => {
    await data?.cleanup();
    await app?.close();
  });

  it(`meets the PD-011 targets with ${USERS} users reading for ${SECONDS} s`, async () => {
    expect(journalIds.length).toBe(JOURNALS);
    const e = `/entities/${T.entityId}`;
    const reads: Array<[name: string, kind: Kind, path: () => string]> = [
      ['me', 'api', () => '/me'],
      ['accounts', 'api', () => `${e}/accounts`],
      ['journals (50)', 'api', () => `${e}/journals?limit=50`],
      ['journal', 'api', () => `/journals/${journalIds[Math.floor(Math.random() * journalIds.length)]}`],
      ['trial balance', 'report', () => `${e}/reports/trial-balance?periodId=${T.periodId}`],
      ['balance sheet', 'report', () => `${e}/reports/balance-sheet?accountingDate=2026-12-31`],
      ['profit and loss', 'report', () => `${e}/reports/profit-and-loss?periodId=${T.periodId}`],
    ];
    const tokens = [...preparers, ...approvers];
    const until = performance.now() + SECONDS * 1000;
    await Promise.all(Array.from({ length: USERS }, async (_, user) => {
      for (let step = user; performance.now() < until; step += 1) {
        const [name, kind, path] = reads[step % reads.length]!;
        await timed(name, kind, 'GET', path(), tokens[user % tokens.length]!);
      }
    }));

    const rows: Row[] = [...samples].map(([name, s]) => summarize(name, s.kind, s.times, s.errors));
    console.info(`\nLoad: ${USERS} users, ${SECONDS} s of reads, ${ACCOUNTS} accounts, ${journalIds.length} posted journals\n${table(rows)}\n`);
    expect(rows.filter((r) => !r.ok).map((r) => `${r.name}: p95 ${Math.round(r.p95)} ms (target < ${r.target}), ${r.errors} errors`)).toEqual([]);
  }, 600_000);
});
