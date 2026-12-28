import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import fc from 'fast-check';
import { TestData, call, integrationEnabled, login, startApp, type TestTenant } from '../../test/fixtures.js';

// Money is exact decimal arithmetic, rounded half-up to NUMERIC(19,4) before a
// value is checked or stored. Each case below was accepted, or stored
// inconsistently, while the API summed amounts as binary floats.
describe.skipIf(!integrationEnabled)('money arithmetic', () => {
  let app: FastifyInstance;
  let data: TestData;
  let T: TestTenant;
  let alice: string;
  let bob: string;
  let cash: string;
  let revenue: string;
  let receivable: string;
  let taxPayable: string;
  let customerId: string;

  const token = async (label: string) => {
    const user = await data.user(label, { tenant: T, role: 'tenant_admin' });
    return (await login(app, user.email)).accessToken;
  };

  beforeAll(async () => {
    app = await startApp();
    data = new TestData();
    T = await data.tenant('money');
    alice = await token('money-alice');
    bob = await token('money-bob');

    const coa = (await data.owner.query(
      `INSERT INTO chart_of_accounts (legal_entity_id, name) VALUES ($1, 'Money test') RETURNING id`,
      [T.entityId]
    )).rows[0].id;
    const account = async (code: string, type: string, normal: string) => (await data.owner.query(
      `INSERT INTO account (chart_of_accounts_id, code, name_en, name_ar, account_type, normal_balance, active_from)
       VALUES ($1, $2, $2, $2, $3, $4, '2026-01-01') RETURNING id`,
      [coa, code, type, normal]
    )).rows[0].id as string;
    cash = await account('1000', 'ASSET', 'DEBIT');
    receivable = await account('1100', 'ASSET', 'DEBIT');
    taxPayable = await account('2100', 'LIABILITY', 'CREDIT');
    revenue = await account('4000', 'REVENUE', 'CREDIT');
    customerId = (await data.owner.query(
      `INSERT INTO customer (tenant_id, legal_entity_id, code, name, account_id)
       VALUES ($1, $2, 'MONEY-C', 'Money Customer', $3) RETURNING id`,
      [T.tenantId, T.entityId, receivable]
    )).rows[0].id;
  });

  afterAll(async () => {
    await data?.cleanup();
    await app?.close();
  });

  const journal = (lines: Array<[account: string, debit: number, credit: number]>) =>
    call(app, 'POST', `/entities/${T.entityId}/journals`, {
      token: alice,
      body: {
        accountingDate: '2026-12-07',
        transactionCurrency: 'USD',
        exchangeRate: 1,
        description: 'money test',
        idempotencyKey: randomUUID(),
        lines: lines.map(([accountId, debitFunc, creditFunc]) => ({
          accountId, debitFunc, creditFunc, currency: 'USD', exchangeRate: 1, description: 'line',
        })),
      },
    });

  const storedLines = async (journalId: string) => (await data.owner.query(
    'SELECT debit_func::text AS debit, credit_func::text AS credit FROM journal_line WHERE journal_id = $1 ORDER BY line_number',
    [journalId]
  )).rows;

  const storedTotals = async (journalId: string) => (await data.owner.query(
    'SELECT SUM(debit_func)::text AS debit, SUM(credit_func)::text AS credit FROM journal_line WHERE journal_id = $1',
    [journalId]
  )).rows[0];

  describe('journal balance check', () => {
    it('accepts lines that balance exactly in decimal but not in floats', async () => {
      // 0.1 + 0.2 is 0.30000000000000004 as floats.
      const res = await journal([[cash, 0.1, 0], [cash, 0.2, 0], [revenue, 0, 0.3]]);
      expect(res.status).toBe(201);
      expect(await storedTotals(res.body.id)).toEqual({ debit: '0.3000', credit: '0.3000' });
    });

    it('accepts ten lines of 0.1 against 1', async () => {
      // Summing 0.1 ten times as floats gives 0.9999999999999999.
      const res = await journal([...Array.from({ length: 10 }, () => [cash, 0.1, 0] as [string, number, number]), [revenue, 0, 1]]);
      expect(res.status).toBe(201);
      expect(await storedTotals(res.body.id)).toEqual({ debit: '1.0000', credit: '1.0000' });
    });

    it('rejects a one-unit (0.0001) imbalance that the old tolerance let through', async () => {
      const res = await journal([[cash, 100.0001, 0], [revenue, 0, 100]]);
      expect(res.status).toBe(400);
      expect(res.body).toEqual({
        error: 'Journal unbalanced: DR 100.0001 ≠ CR 100.0000', code: 'journal_unbalanced', details: { debit: '100.0001', credit: '100.0000' },
      });
    });

    it('checks the rounded amounts it stores, not the unrounded input', async () => {
      // As input these balance (0.00005 + 0.00005 = 0.0001), but each debit is
      // stored as 0.0001, so the ledger would hold DR 0.0002 / CR 0.0001.
      const res = await journal([[cash, 0.00005, 0], [cash, 0.00005, 0], [revenue, 0, 0.0001]]);
      expect(res.status).toBe(400);
      expect(res.body.error).toBe('Journal unbalanced: DR 0.0002 ≠ CR 0.0001');
    });

    it('rounds half-up and stores exactly what it checked', async () => {
      const res = await journal([[cash, 1.00005, 0], [revenue, 0, 1.0001]]);
      expect(res.status).toBe(201);
      expect(await storedLines(res.body.id)).toEqual([
        { debit: '1.0001', credit: '0.0000' },
        { debit: '0.0000', credit: '1.0001' },
      ]);
    });

    it('sums large amounts without losing cents', async () => {
      // As floats, 98765432109.8765 + 0.0001 + 0.0001 is 98765432109.87671.
      const res = await journal([[cash, 98765432109.8765, 0], [cash, 0.0001, 0], [cash, 0.0001, 0], [revenue, 0, 98765432109.8767]]);
      expect(res.status).toBe(201);
      expect(await storedTotals(res.body.id)).toEqual({ debit: '98765432109.8767', credit: '98765432109.8767' });
    });
  });

  describe('invoices', () => {
    const createInvoice = (lines: Array<{ quantity: number; unitPrice: number; taxAmount?: number }>) => {
      const number = `MONEY-${randomUUID().slice(0, 8)}`;
      return call(app, 'POST', `/entities/${T.entityId}/ar-invoices`, {
        token: alice,
        body: {
          customerId,
          invoiceNumber: number,
          invoiceDate: '2026-12-07',
          dueDate: '2027-01-06',
          currency: 'USD',
          arAccountId: receivable,
          taxAccountId: taxPayable,
          idempotencyKey: number,
          lines: lines.map((line) => ({ ...line, accountId: revenue })),
        },
      });
    };

    const header = async (id: string) => (await data.owner.query(
      `SELECT i.subtotal::text, i.tax_amount::text, i.total_amount::text,
              (SELECT SUM(line_total)::text FROM ar_invoice_line WHERE invoice_id = i.id) AS lines_total
       FROM ar_invoice i WHERE i.id = $1`,
      [id]
    )).rows[0];

    it('makes the header total equal the sum of the stored line totals', async () => {
      // Each line's net amount is 0.5 x 0.0001 = 0.00005, stored as 0.0001.
      // Summed as floats first, the header said 0.0001 while the lines held 0.0002.
      const res = await createInvoice([{ quantity: 0.5, unitPrice: 0.0001 }, { quantity: 0.5, unitPrice: 0.0001 }]);
      expect(res.status).toBe(201);
      expect(await header(res.body.id)).toEqual({
        subtotal: '0.0002', tax_amount: '0.0000', total_amount: '0.0002', lines_total: '0.0002',
      });
    });

    it('computes quantity x price exactly and posts a balanced journal', async () => {
      // 3 x 0.1 = 0.30000000000000004 and 0.7 x 3 = 2.0999999999999996 as floats.
      const res = await createInvoice([
        { quantity: 3, unitPrice: 0.1, taxAmount: 0.03 },
        { quantity: 0.7, unitPrice: 3, taxAmount: 0.21 },
      ]);
      expect(res.status).toBe(201);
      expect(await header(res.body.id)).toEqual({
        subtotal: '2.4000', tax_amount: '0.2400', total_amount: '2.6400', lines_total: '2.6400',
      });

      // Someone other than the creator approves and posts it.
      const posted = await call(app, 'POST', `/entities/${T.entityId}/ar-invoices/${res.body.id}/post`, { token: bob });
      expect(posted.status).toBe(200);
      expect(await storedTotals(posted.body.journalId)).toEqual({ debit: '2.6400', credit: '2.6400' });
    });
  });

  // Invariants J2 and J10 (04_ACCOUNTING_ENGINE_SPEC.md 3.4): a line has exactly one side
  // above zero, as stored (rounded half-up to four places), and no negative amount. A
  // balanced two-line journal with random sides must be accepted or refused as a simple
  // model of those rules says.
  it('accepts a line only with exactly one side above zero as stored (J2, J10)', async () => {
    const amount = fc.constantFrom(0, 0.00004, 0.00005, 0.0001, 12.5, -1);
    const stored = (value: number) => Math.round(value * 10_000) / 10_000;
    await fc.assert(fc.asyncProperty(amount, amount, async (debit, credit) => {
      const res = await journal([[cash, debit, credit], [revenue, credit, debit]]);
      const expected = debit < 0 || credit < 0 ? 'negative'
        : stored(debit) > 0 && stored(credit) > 0 ? 'line_both_sides'
          : stored(debit) === 0 && stored(credit) === 0 ? 'line_no_amount'
            : 'created';
      const seen = res.status === 201 ? 'created'
        : res.status === 400 && (res.body as { code?: string }).code === 'line_both_sides' ? 'line_both_sides'
          : res.status === 400 && (res.body as { code?: string }).code === 'line_no_amount' ? 'line_no_amount'
            : res.status === 400 && /negative/i.test(JSON.stringify(res.body)) ? 'negative'
              : `${res.status} ${JSON.stringify(res.body)}`;
      expect(seen).toBe(expected);
    }), { numRuns: 36 });
  });

  // Idempotency (T-005, J5 in the test strategy): over random waves of saves, each wave sent
  // at once and naming keys from a small pool, every key makes exactly one journal; the
  // first wave naming a key gets one 201 for it and every other save of it a 200 with the
  // same journal.
  it('makes exactly one journal per idempotency key over random waves of saves (J5)', async () => {
    const waves = fc.array(fc.array(fc.integer({ min: 0, max: 2 }), { minLength: 1, maxLength: 4 }), { minLength: 1, maxLength: 4 });
    await fc.assert(fc.asyncProperty(waves, async (plan) => {
      const keys = [randomUUID(), randomUUID(), randomUUID()];
      const ids = new Map<string, Set<string>>();
      const created = new Map<string, number>();
      for (const wave of plan) {
        const answers = await Promise.all(wave.map((k) => call(app, 'POST', `/entities/${T.entityId}/journals`, {
          token: alice,
          body: {
            accountingDate: '2026-12-07', transactionCurrency: 'USD', exchangeRate: 1, description: 'idempotency property', idempotencyKey: keys[k],
            lines: [[cash, 3, 0], [revenue, 0, 3]].map(([accountId, debitFunc, creditFunc]) => ({
              accountId, debitFunc, creditFunc, currency: 'USD', exchangeRate: 1, description: 'line',
            })),
          },
        }).then((res) => ({ key: keys[k]!, res }))));
        for (const { key, res } of answers) {
          expect([200, 201]).toContain(res.status);
          if (res.status === 201) created.set(key, (created.get(key) ?? 0) + 1);
          ids.set(key, (ids.get(key) ?? new Set()).add(String((res.body as { id: string }).id)));
        }
      }
      for (const key of ids.keys()) {
        expect(created.get(key)).toBe(1);
        expect(ids.get(key)!.size).toBe(1);
        expect((await data.owner.query(
          'SELECT count(*)::int AS n FROM journal_header WHERE legal_entity_id = $1 AND idempotency_key = $2', [T.entityId, key])).rows[0].n).toBe(1);
      }
    }), { numRuns: 15 });
  }, 120_000);
});
