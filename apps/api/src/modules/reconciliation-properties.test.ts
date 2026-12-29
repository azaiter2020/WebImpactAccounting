import { randomUUID } from 'node:crypto';
import fc from 'fast-check';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { TestData, call, integrationEnabled, login, startApp, type TestTenant } from '../test/fixtures.js';

/**
 * The subledger reconciliations themselves, over random sequences of real
 * operations (T-022): customer and supplier invoices in USD and EUR at random
 * rates, receipts and payments that settle part, all or more than an invoice
 * (unapplied cash) at other rates, and stock received, issued, adjusted and
 * counted, all through the API into the database. Whatever the sequence,
 * receivables, payables and inventory must agree with the ledger on every
 * date: nothing unexplained, and with no manual entries, no difference at all.
 */
describe.skipIf(!integrationEnabled)('subledgers reconcile to the ledger after any sequence of operations', () => {
  let app: FastifyInstance;
  let data: TestData;
  let T: TestTenant;
  let preparer: string;
  let approver: string;
  const acc: Record<string, string> = {};
  let customerId: string;
  let supplierId: string;
  const banks: Record<string, string> = {};
  let warehouseId: string;

  beforeAll(async () => {
    app = await startApp();
    data = new TestData();
    T = await data.tenant('recprop');
    await data.currencies(T, 'EUR');
    const p = await data.user('recprop-preparer', { tenant: T, role: 'tenant_admin' });
    const a = await data.user('recprop-approver', { tenant: T, role: 'tenant_admin' });
    preparer = (await login(app, p.email)).accessToken;
    approver = (await login(app, a.email)).accessToken;

    const coa = (await data.owner.query(
      `INSERT INTO chart_of_accounts (legal_entity_id, name) VALUES ($1, 'Reconciliation properties') RETURNING id`, [T.entityId]
    )).rows[0].id;
    for (const [key, code, type, normal] of [
      ['bank', '1000', 'ASSET', 'DEBIT'], ['receivable', '1100', 'ASSET', 'DEBIT'], ['inventory', '1300', 'ASSET', 'DEBIT'],
      ['payable', '2100', 'LIABILITY', 'CREDIT'], ['grni', '2150', 'LIABILITY', 'CREDIT'],
      ['revenue', '4000', 'REVENUE', 'CREDIT'], ['cogs', '5000', 'EXPENSE', 'DEBIT'], ['adjustment', '5900', 'EXPENSE', 'DEBIT'],
      ['expense', '6000', 'EXPENSE', 'DEBIT'], ['fxGain', '7900', 'REVENUE', 'CREDIT'], ['fxLoss', '8900', 'EXPENSE', 'DEBIT'],
    ] as const) {
      acc[key] = (await data.owner.query(
        `INSERT INTO account (chart_of_accounts_id, code, name_en, name_ar, account_type, normal_balance, active_from)
         VALUES ($1, $2, $2, $2, $3, $4, '2026-01-01') RETURNING id`, [coa, code, type, normal]
      )).rows[0].id;
    }
    customerId = (await data.owner.query(
      `INSERT INTO customer (tenant_id, legal_entity_id, code, name, account_id) VALUES ($1, $2, 'RP-C', 'Customer', $3) RETURNING id`,
      [T.tenantId, T.entityId, acc.receivable]
    )).rows[0].id;
    supplierId = (await data.owner.query(
      `INSERT INTO supplier (tenant_id, legal_entity_id, code, name, account_id) VALUES ($1, $2, 'RP-S', 'Supplier', $3) RETURNING id`,
      [T.tenantId, T.entityId, acc.payable]
    )).rows[0].id;
    await data.owner.query(
      'INSERT INTO fx_realized_accounts (legal_entity_id, tenant_id, gain_account_id, loss_account_id, updated_by) VALUES ($1, $2, $3, $4, $5)',
      [T.entityId, T.tenantId, acc.fxGain, acc.fxLoss, p.id]
    );
    for (const currency of ['USD', 'EUR']) {
      const res = await call(app, 'POST', `/entities/${T.entityId}/cash-accounts`, {
        token: preparer, body: { code: `${currency}-BANK`, name: currency, accountType: 'BANK', currency, glAccountId: acc.bank },
      });
      expect(res.status).toBe(201);
      banks[currency] = res.body.id;
    }
    const set = await call(app, 'PUT', `/entities/${T.entityId}/inventory-accounts`, {
      token: preparer, body: { grniAccountId: acc.grni, adjustmentAccountId: acc.adjustment },
    });
    expect(set.status).toBe(200);
    const warehouse = await call(app, 'POST', `/entities/${T.entityId}/warehouses`, { token: preparer, body: { code: 'RP-MAIN', name: 'Main' } });
    expect(warehouse.status).toBe(201);
    warehouseId = warehouse.body.id;
  }, 60_000);

  afterAll(async () => {
    await data?.cleanup();
    await app?.close();
  });

  // ── Operations ────────────────────────────────────────────────────────

  type Currency = 'USD' | 'EUR';
  type Op =
    | { op: 'invoice'; kind: 'ar' | 'ap'; day: number; currency: Currency; cents: number; rate: number }
    | { op: 'settle'; kind: 'ar' | 'ap'; day: number; pick: number; share: number; extraCents: number; rate: number }
    | { op: 'credit'; kind: 'ar' | 'ap'; day: number; pick: number; share: number }
    | { op: 'apply'; kind: 'ar' | 'ap'; day: number; pick: number; target: number; share: number }
    | { op: 'refund'; kind: 'ar' | 'ap'; day: number; pick: number; share: number; rate: number }
    | { op: 'stock'; type: 'RECEIPT' | 'ISSUE' | 'ADJUSTMENT' | 'COUNT'; direction: 'INCREASE' | 'DECREASE'; quantity: number; unitCents: number };

  const day = fc.integer({ min: 1, max: 28 });
  /** An EUR rate between 0.5 and 2 with four decimals. */
  const rate = fc.integer({ min: 5_000, max: 20_000 }).map((n) => n / 10_000);
  const kind = fc.constantFrom('ar' as const, 'ap' as const);
  const operation: fc.Arbitrary<Op> = fc.oneof(
    fc.record({ op: fc.constant('invoice' as const), kind, day, currency: fc.constantFrom('USD' as const, 'EUR' as const), cents: fc.integer({ min: 1, max: 5_000_000 }), rate }),
    fc.record({
      op: fc.constant('settle' as const), kind, day, pick: fc.nat(), share: fc.oneof(fc.constant(100), fc.integer({ min: 1, max: 100 })),
      extraCents: fc.oneof(fc.constant(0), fc.integer({ min: 1, max: 100_000 })), rate,
    }),
    fc.record({ op: fc.constant('credit' as const), kind, day, pick: fc.nat(), share: fc.oneof(fc.constant(100), fc.integer({ min: 1, max: 100 })) }),
    // Twice: an application needs a credit and an open invoice already there.
    fc.record({ op: fc.constant('apply' as const), kind, day, pick: fc.nat(), target: fc.nat(), share: fc.oneof(fc.constant(100), fc.integer({ min: 1, max: 100 })) }),
    fc.record({ op: fc.constant('apply' as const), kind, day, pick: fc.nat(), target: fc.nat(), share: fc.oneof(fc.constant(100), fc.integer({ min: 1, max: 100 })) }),
    fc.record({ op: fc.constant('refund' as const), kind, day, pick: fc.nat(), share: fc.oneof(fc.constant(100), fc.integer({ min: 1, max: 100 })), rate }),
    fc.record({
      op: fc.constant('stock' as const), type: fc.constantFrom('RECEIPT' as const, 'ISSUE' as const, 'ADJUSTMENT' as const, 'COUNT' as const),
      direction: fc.constantFrom('INCREASE' as const, 'DECREASE' as const), quantity: fc.integer({ min: 0, max: 30 }), unitCents: fc.integer({ min: 1, max: 100_000 }),
    }),
  );

  /** `creditableCents`: the total less posted credit notes, what a credit note may still take. */
  type Open = { id: string; kind: 'ar' | 'ap'; day: number; currency: Currency; openCents: number; creditableCents: number };
  /** What is left on the account: a receipt's (payment's) unapplied cash or a credit note's excess. */
  type Left = { id: string; type: 'SETTLEMENT' | 'CREDIT_NOTE'; kind: 'ar' | 'ap'; day: number; currency: Currency; cents: number };
  const date = (d: number) => `2026-12-${String(d).padStart(2, '0')}`;
  /** What the runs did, so the test can tell it exercised every kind of operation. */
  const ran: Record<string, number> = {};
  const count = (what: string) => { ran[what] = (ran[what] ?? 0) + 1; };

  async function invoice(o: Extract<Op, { op: 'invoice' }>): Promise<Open> {
    const created = await call(app, 'POST', `/entities/${T.entityId}/${o.kind}-invoices`, {
      token: preparer,
      body: {
        ...(o.kind === 'ar' ? { customerId, arAccountId: acc.receivable } : { supplierId, apAccountId: acc.payable }),
        invoiceNumber: `${o.kind}-${randomUUID().slice(0, 8)}`, invoiceDate: date(o.day), dueDate: '2026-12-31', currency: o.currency,
        ...(o.currency === 'EUR' ? { exchangeRate: o.rate } : {}), idempotencyKey: randomUUID(),
        lines: [{ quantity: 1, unitPrice: o.cents / 100, accountId: o.kind === 'ar' ? acc.revenue : acc.expense }],
      },
    });
    expect(created.status, JSON.stringify(created.body)).toBe(201);
    const posted = await call(app, 'POST', `/entities/${T.entityId}/${o.kind}-invoices/${created.body.id}/post`, { token: approver, body: {} });
    expect(posted.status, JSON.stringify(posted.body)).toBe(200);
    count(`${o.kind} invoice ${o.currency}`);
    return { id: created.body.id, kind: o.kind, day: o.day, currency: o.currency, openCents: o.cents, creditableCents: o.cents };
  }

  /** Settles a share of one open invoice of that kind, plus any unapplied extra, in its currency on or after its date. */
  async function settle(o: Extract<Op, { op: 'settle' }>, open: Open[], left: Left[]) {
    const candidates = open.filter((i) => i.kind === o.kind && i.openCents > 0);
    if (candidates.length === 0) return;
    const target = candidates[o.pick % candidates.length]!;
    const allocated = Math.max(1, Math.floor((target.openCents * o.share) / 100));
    const d = Math.max(o.day, target.day);
    const res = await call(app, 'POST', `/entities/${T.entityId}/${o.kind === 'ar' ? 'ar-receipts' : 'ap-payments'}`, {
      token: preparer,
      body: {
        ...(o.kind === 'ar'
          ? { customerId, receiptNumber: `R-${randomUUID().slice(0, 8)}`, receiptDate: date(d) }
          : { supplierId, paymentNumber: `P-${randomUUID().slice(0, 8)}`, paymentDate: date(d) }),
        currency: target.currency, amount: (allocated + o.extraCents) / 100, ...(target.currency === 'EUR' ? { exchangeRate: o.rate } : {}),
        paymentMethod: 'BANK_TRANSFER', cashAccountId: banks[target.currency], idempotencyKey: randomUUID(),
        allocations: [{ invoiceId: target.id, amount: allocated / 100 }],
      },
    });
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    target.openCents -= allocated;
    count(target.openCents === 0 ? `${o.kind} settled in full` : `${o.kind} settled in part`);
    if (o.extraCents > 0) {
      count(`${o.kind} unapplied`);
      left.push({ id: res.body.id, type: 'SETTLEMENT', kind: o.kind, day: d, currency: target.currency, cents: o.extraCents });
    }
  }

  /**
   * Credits a share of what one invoice of that kind can still be credited, paid or not, with a credit note posted
   * by the approver on or after its date: beyond what is open, the rest is left on the account.
   */
  async function credit(o: Extract<Op, { op: 'credit' }>, open: Open[], left: Left[]) {
    const candidates = open.filter((i) => i.kind === o.kind && i.creditableCents > 0);
    if (candidates.length === 0) return;
    const target = candidates[o.pick % candidates.length]!;
    const credited = Math.max(1, Math.floor((target.creditableCents * o.share) / 100));
    const created = await call(app, 'POST', `/entities/${T.entityId}/${o.kind}-credit-notes`, {
      token: preparer,
      body: {
        invoiceId: target.id, creditNumber: `CN-${randomUUID().slice(0, 8)}`, creditDate: date(Math.max(o.day, target.day)), reason: 'Returned',
        idempotencyKey: randomUUID(), lines: [{ quantity: 1, unitPrice: credited / 100, accountId: o.kind === 'ar' ? acc.revenue : acc.expense }],
      },
    });
    expect(created.status, JSON.stringify(created.body)).toBe(201);
    const posted = await call(app, 'POST', `/entities/${T.entityId}/${o.kind}-credit-notes/${created.body.id}/post`, { token: approver, body: {} });
    expect(posted.status, JSON.stringify(posted.body)).toBe(200);
    const applied = Math.min(credited, target.openCents);
    target.openCents -= applied;
    target.creditableCents -= credited;
    if (credited > applied) left.push({ id: created.body.id, type: 'CREDIT_NOTE', kind: o.kind, day: Math.max(o.day, target.day), currency: target.currency, cents: credited - applied });
    count(applied < credited ? `${o.kind} credit left on account` : target.openCents === 0 ? `${o.kind} credited in full` : `${o.kind} credited in part`);
  }

  /** Uses a share of what one credit has left on another open invoice of the same kind and currency, on or after both. */
  async function apply(o: Extract<Op, { op: 'apply' }>, open: Open[], left: Left[]): Promise<number | null> {
    const credits = left.filter((c) => c.kind === o.kind && c.cents > 0);
    if (credits.length === 0) return null;
    const source = credits[o.pick % credits.length]!;
    const invoices = open.filter((i) => i.kind === o.kind && i.currency === source.currency && i.openCents > 0);
    if (invoices.length === 0) return null;
    const target = invoices[o.target % invoices.length]!;
    const cents = Math.max(1, Math.floor((Math.min(source.cents, target.openCents) * o.share) / 100));
    const d = Math.max(o.day, source.day, target.day);
    const res = await call(app, 'POST', `/entities/${T.entityId}/${o.kind}-applications`, {
      token: preparer,
      body: { sourceType: source.type, sourceId: source.id, invoiceId: target.id, amount: cents / 100, date: date(d), idempotencyKey: randomUUID() },
    });
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    source.cents -= cents;
    target.openCents -= cents;
    count(`${o.kind} applied later`);
    count(`${o.kind} applied later${source.type === 'CREDIT_NOTE' ? ' from a credit note' : ''}${res.body.journalId ? ' with FX' : ''}`);
    return d;
  }

  /** Pays back (takes back) a share of what one credit has left, in cash, on or after its day; EUR at the op's rate. */
  async function refund(o: Extract<Op, { op: 'refund' }>, left: Left[]): Promise<number | null> {
    const credits = left.filter((c) => c.kind === o.kind && c.cents > 0);
    if (credits.length === 0) return null;
    const source = credits[o.pick % credits.length]!;
    const cents = Math.max(1, Math.floor((source.cents * o.share) / 100));
    const d = Math.max(o.day, source.day);
    const res = await call(app, 'POST', `/entities/${T.entityId}/${o.kind}-refunds`, {
      token: preparer,
      body: {
        sourceType: source.type, sourceId: source.id, cashAccountId: banks[source.currency], refundNumber: `RF-${randomUUID().slice(0, 8)}`,
        date: date(d), amount: cents / 100, ...(source.currency === 'EUR' ? { exchangeRate: o.rate } : {}), idempotencyKey: randomUUID(),
      },
    });
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    source.cents -= cents;
    count(`${o.kind} refunded`);
    if (!/^-?0\.0+$/.test(res.body.realizedFx)) count(`${o.kind} refunded with FX`);
    return d;
  }

  /** A stock movement on the run's own item, on the next day; issues and decreases beyond the stock are refused. */
  async function stock(o: Extract<Op, { op: 'stock' }>, itemId: string, d: number) {
    const quantity = o.type === 'COUNT' ? o.quantity : Math.max(1, o.quantity);
    const res = await call(app, 'POST', `/entities/${T.entityId}/inventory-movements`, {
      token: preparer,
      body: {
        movementNumber: `M-${randomUUID().slice(0, 8)}`, idempotencyKey: randomUUID(), warehouseId, itemId,
        movementType: o.type, movementDate: date(d), quantity,
        ...(o.type === 'ADJUSTMENT' ? { direction: o.direction } : {}),
        ...(o.type === 'ISSUE' ? { referenceType: 'internal_use' } : { unitCost: o.unitCents / 100 }),
      },
    });
    if (res.status === 409) {
      expect(res.body.code, JSON.stringify(res.body)).toBe('stock_insufficient');
      count('stock refused');
      return;
    }
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    count(`stock ${o.type}`);
    // Values to the last of four decimals (an average cost that doesn't divide evenly).
    if (/\.\d\d[1-9]|\.\d\d\d[1-9]/.test(String(res.body.value_change))) count('stock at four decimals');
  }

  const reconcile = async (path: string, asOf: string) => {
    const res = await call(app, 'GET', `/entities/${T.entityId}/${path}?asOfDate=${asOf}`, { token: approver });
    expect(res.status).toBe(200);
    return res.body;
  };

  it('leaves receivables, payables and inventory agreeing with the ledger on every date', async () => {
    let run = 0;
    const opening = fc.record({ quantity: fc.integer({ min: 1, max: 40 }), unitCents: fc.integer({ min: 1, max: 100_000 }) });
    await fc.assert(fc.asyncProperty(opening, fc.array(operation, { minLength: 4, maxLength: 16 }), async (start, ops) => {
      run += 1;
      const item = await call(app, 'POST', `/entities/${T.entityId}/items`, {
        token: preparer, body: { code: `RP-${run}-${randomUUID().slice(0, 6)}`, name: 'Part', baseUomCode: 'EA', inventoryAccountId: acc.inventory, cogsAccountId: acc.cogs },
      });
      expect(item.status).toBe(201);
      const open: Open[] = [];
      const left: Left[] = [];
      const days = new Set<number>([31]);
      // Each run's item opens with some stock on the 1st, so issues and decreases have something to take.
      await stock({ op: 'stock', type: 'RECEIPT', direction: 'INCREASE', ...start }, item.body.id, 1);
      let stockDay = 1;
      for (const o of ops) {
        if (o.op === 'invoice') { open.push(await invoice(o)); days.add(o.day); }
        if (o.op === 'settle') { await settle(o, open, left); days.add(o.day); }
        if (o.op === 'credit') { await credit(o, open, left); days.add(o.day); }
        if (o.op === 'apply') { const d = await apply(o, open, left); if (d) days.add(d); }
        if (o.op === 'refund') { const d = await refund(o, left); if (d) days.add(d); }
        // Movements of one item go forward in time: one day each, from the 1st.
        if (o.op === 'stock' && stockDay < 28) { stockDay += 1; await stock(o, item.body.id, stockDay); days.add(stockDay); }
      }
      // And each run ends by using what is left on the account, where it can, on the 28th.
      for (const k of ['ar', 'ap'] as const) {
        for (const pick of left.keys()) {
          const d = await apply({ op: 'apply', kind: k, day: 28, pick, target: pick, share: 100 }, open, left);
          if (d) days.add(d);
        }
        // Then pays back half of whatever still is, on the 28th.
        for (const pick of left.keys()) {
          const d = await refund({ op: 'refund', kind: k, day: 28, pick, share: 50, rate: 1.3579 }, left);
          if (d) days.add(d);
        }
      }
      for (const d of [...days].sort((x, y) => x - y)) {
        const sub = await reconcile('ar-ap-reconciliation', date(d));
        for (const side of [sub.ar, sub.ap]) {
          expect(side.unexplained, `${date(d)} ${JSON.stringify(side)}`).toBe('0.0000');
          expect(side.difference, `${date(d)} ${JSON.stringify(side)}`).toBe('0.0000');
        }
        const inventory = await reconcile('inventory-reconciliation', date(d));
        expect(inventory.unexplained, `${date(d)} ${JSON.stringify(inventory)}`).toBe('0.0000');
        expect(inventory.difference, `${date(d)} ${JSON.stringify(inventory)}`).toBe('0.0000');
        expect(inventory.stockValue).toBe(inventory.ledgerBalance);
      }
    }), { numRuns: 24, seed: Number(process.env.FC_SEED ?? 20261219) });
    // Each kind of operation ran at least once (any one of a group's names will do).
    const groups = [
      ['ar invoice USD'], ['ar invoice EUR'], ['ap invoice EUR'], ['ar settled in part', 'ap settled in part'],
      ['ar credited in part', 'ap credited in part'], ['ar credited in full', 'ap credited in full'], ['ar credit left on account', 'ap credit left on account'],
      ['ar applied later', 'ap applied later'],
      ['ar applied later with FX', 'ap applied later with FX', 'ar applied later from a credit note with FX', 'ap applied later from a credit note with FX'],
      ['ar refunded'], ['ap refunded'], ['ar refunded with FX', 'ap refunded with FX'],
      ['stock RECEIPT'], ['stock ISSUE'], ['stock at four decimals'],
    ];
    for (const group of groups) {
      expect(group.reduce((n, what) => n + (ran[what] ?? 0), 0), `${group.join(' / ')} never ran: ${JSON.stringify(ran)}`).toBeGreaterThan(0);
    }
  }, 300_000);
});
