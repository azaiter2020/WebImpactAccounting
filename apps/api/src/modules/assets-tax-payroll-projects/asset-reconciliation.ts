import { Money } from '@impact-erp/domain';

/**
 * The fixed asset register reconciled to the general ledger, as of a date, in
 * the company's currency, on two sides (an asset disposed of on or before the
 * date is out of both: its disposal journal took its cost and depreciation off):
 *
 *   cost          each category's asset account: the cost of the assets
 *                 acquired (or loaded as an opening balance) on or before the date
 *   accumulated   each category's accumulated depreciation account: the
 *                 depreciation charged by runs dated on or before the date, and
 *                 what an asset loaded as an opening balance brought with it
 *
 * Ledger: the posted lines on those accounts up to the date (cost as a debit
 * balance, accumulated depreciation as a credit balance, both shown positive).
 * Two things explain a difference, both listed: entries on those accounts that
 * no acquisition or depreciation run made (a supplier invoice coded to the
 * asset account, a manual journal), and assets registered without an
 * acquisition journal (their cost reached the ledger another way, or not at
 * all). Usually the two match: an asset bought on a supplier invoice is in
 * both. What they leave (`unexplained`) should be zero: otherwise an
 * acquisition or depreciation journal and the register disagree.
 */

type Queryable = { query: (text: string, params?: unknown[]) => Promise<{ rows: unknown[] }> };

export type AssetReconciliationSide = {
  /** The register's balance. */
  register: string;
  ledgerBalance: string;
  /** Ledger less register. */
  difference: string;
  accounts: Array<{ accountId: string; code: string; name: string; register: string; ledger: string; difference: string }>;
  /** Register amounts of categories with no account on this side: not on the ledger. */
  unassigned: string;
  otherEntries: Array<{
    journalId: string; journalNumber: string; accountingDate: string; source: string; description: string | null;
    accountCode: string; amount: string;
  }>;
  otherEntriesTotal: string;
  /** Assets in the register with no acquisition journal (cost side only). */
  unpostedAssets: Array<{ assetId: string; assetNumber: string; name: string; acquisitionDate: string; accountCode: string | null; amount: string }>;
  unpostedTotal: string;
  /** Difference less the other entries, plus the assets without a journal: zero when the register and its journals agree. */
  unexplained: string;
};

export type AssetReconciliation = {
  asOfDate: string;
  currency: string;
  assetCount: number;
  cost: AssetReconciliationSide;
  accumulated: AssetReconciliationSide;
  /** Cost less accumulated depreciation, by the register and by the ledger. */
  netBookValue: { register: string; ledger: string };
};

const SIDES = {
  cost: {
    column: 'asset_account_id',
    // What the register says sits on each account.
    register: `SELECT c.asset_account_id AS account_id, SUM(f.acquisition_cost)::text AS amount
               FROM fixed_asset f JOIN asset_category c ON c.id = f.category_id
               WHERE f.legal_entity_id = $1 AND COALESCE(f.opening_date, f.acquisition_date) <= $2::date
                 AND (f.disposal_date IS NULL OR f.disposal_date > $2::date)
               GROUP BY c.asset_account_id`,
    sources: ['ASSET_ACQUISITION', 'ASSET_DISPOSAL', 'OPENING_BALANCE'],
    sign: 1,
  },
  accumulated: {
    column: 'accumulated_depreciation_account_id',
    // Charged by runs and impairments, less what disposals took off.
    register: `SELECT account_id, SUM(amount)::text AS amount FROM (
                 SELECT c.accumulated_depreciation_account_id AS account_id, l.amount
                 FROM depreciation_line l JOIN depreciation_run r ON r.id = l.run_id
                 JOIN fixed_asset f ON f.id = l.asset_id JOIN asset_category c ON c.id = f.category_id
                 WHERE r.legal_entity_id = $1 AND r.status = 'POSTED' AND r.run_date <= $2::date
                 UNION ALL
                 SELECT c.accumulated_depreciation_account_id, CASE WHEN i.kind = 'REVERSAL' THEN -i.amount ELSE i.amount END
                 FROM asset_impairment i JOIN fixed_asset f ON f.id = i.asset_id JOIN asset_category c ON c.id = f.category_id
                 WHERE i.legal_entity_id = $1 AND i.impairment_date <= $2::date
                 UNION ALL
                 SELECT c.accumulated_depreciation_account_id, f.opening_accumulated_depreciation
                 FROM fixed_asset f JOIN asset_category c ON c.id = f.category_id
                 WHERE f.legal_entity_id = $1 AND f.opening_date <= $2::date AND f.opening_accumulated_depreciation <> 0
                 UNION ALL
                 SELECT c.accumulated_depreciation_account_id, -(f.disposal_accumulated_depreciation + COALESCE(f.disposal_accumulated_impairment, 0))
                 FROM fixed_asset f JOIN asset_category c ON c.id = f.category_id
                 WHERE f.legal_entity_id = $1 AND f.disposal_date <= $2::date
               ) charged GROUP BY account_id`,
    sources: ['DEPRECIATION', 'ASSET_IMPAIRMENT', 'ASSET_IMPAIRMENT_REVERSAL', 'ASSET_DISPOSAL', 'OPENING_BALANCE'],
    sign: -1,
  },
} as const;

async function side(db: Queryable, entityId: string, asOf: string, kind: keyof typeof SIDES): Promise<AssetReconciliationSide> {
  const s = SIDES[kind];
  const accounts = (await db.query(
    `SELECT a.id, a.code, a.name_en FROM account a
     WHERE a.id IN (SELECT ${s.column} FROM asset_category WHERE legal_entity_id = $1 AND ${s.column} IS NOT NULL)
     ORDER BY a.code`,
    [entityId]
  )).rows as Array<{ id: string; code: string; name_en: string }>;
  const ids = accounts.map((a) => a.id);
  const register = (await db.query(s.register, [entityId, asOf])).rows as Array<{ account_id: string | null; amount: string }>;
  const ledger = (await db.query(
    `SELECT l.account_id, SUM(l.debit_func - l.credit_func)::text AS amount
     FROM journal_line l JOIN journal_header h ON h.id = l.journal_id
     WHERE h.legal_entity_id = $1 AND h.posted_at IS NOT NULL AND h.accounting_date <= $2::date AND l.account_id = ANY($3::uuid[])
     GROUP BY l.account_id`,
    [entityId, asOf, ids]
  )).rows as Array<{ account_id: string; amount: string }>;
  const others = (await db.query(
    `SELECT h.id, h.journal_number, h.accounting_date::text AS accounting_date, h.source, h.description, a.code,
            SUM(l.debit_func - l.credit_func)::text AS amount
     FROM journal_line l JOIN journal_header h ON h.id = l.journal_id JOIN account a ON a.id = l.account_id
     WHERE h.legal_entity_id = $1 AND h.posted_at IS NOT NULL AND h.accounting_date <= $2::date AND l.account_id = ANY($3::uuid[])
       AND h.source <> ALL($4::text[])
     GROUP BY h.id, a.code
     ORDER BY h.accounting_date, h.journal_number, a.code`,
    [entityId, asOf, ids, s.sources]
  )).rows as Array<{ id: string; journal_number: string; accounting_date: string; source: string; description: string | null; code: string; amount: string }>;

  const money = (m: Parameters<typeof Money.toString>[0]) => Money.toString(m);
  // The ledger in the side's direction: cost a debit balance, accumulated depreciation a credit one.
  const natural = (amount: string | undefined) => Money.mul(amount ?? '0', s.sign);
  const unposted = kind === 'cost' ? (await db.query(
    `SELECT f.id, f.asset_number, f.name, f.acquisition_date::text AS acquisition_date, a.code, f.acquisition_cost::text AS amount
     FROM fixed_asset f JOIN asset_category c ON c.id = f.category_id LEFT JOIN account a ON a.id = c.asset_account_id
     WHERE f.legal_entity_id = $1 AND f.acquisition_date <= $2::date AND f.journal_id IS NULL AND f.acquisition_cost <> 0
     ORDER BY f.acquisition_date, f.asset_number`,
    [entityId, asOf]
  )).rows as Array<{ id: string; asset_number: string; name: string; acquisition_date: string; code: string | null; amount: string }> : [];
  const registerOf = new Map(register.map((r) => [r.account_id, r.amount]));
  const ledgerOf = new Map(ledger.map((l) => [l.account_id, l.amount]));
  const accountRows = accounts.map((a) => {
    const reg = Money.orZero(registerOf.get(a.id));
    const led = natural(ledgerOf.get(a.id));
    return { accountId: a.id, code: a.code, name: a.name_en, register: money(reg), ledger: money(led), difference: money(Money.sub(led, reg)) };
  });
  const registerTotal = Money.sum(register.map((r) => r.amount));
  const ledgerBalance = Money.sum(accountRows.map((a) => a.ledger));
  const difference = Money.sub(ledgerBalance, registerTotal);
  const otherEntries = others.map((o) => ({
    journalId: o.id, journalNumber: o.journal_number, accountingDate: o.accounting_date, source: o.source,
    description: o.description, accountCode: o.code, amount: money(natural(o.amount)),
  }));
  const otherEntriesTotal = Money.sum(otherEntries.map((o) => o.amount));
  const unpostedAssets = unposted.map((u) => ({
    assetId: u.id, assetNumber: u.asset_number, name: u.name, acquisitionDate: u.acquisition_date, accountCode: u.code, amount: money(u.amount),
  }));
  const unpostedTotal = Money.sum(unpostedAssets.map((u) => u.amount));
  return {
    register: money(registerTotal),
    ledgerBalance: money(ledgerBalance),
    difference: money(difference),
    accounts: accountRows,
    unassigned: money(Money.orZero(registerOf.get(null))),
    otherEntries,
    otherEntriesTotal: money(otherEntriesTotal),
    unpostedAssets,
    unpostedTotal: money(unpostedTotal),
    unexplained: money(Money.add(Money.sub(difference, otherEntriesTotal), unpostedTotal)),
  };
}

export async function reconcileAssets(db: Queryable, entityId: string, asOf: string): Promise<AssetReconciliation> {
  const entity = (await db.query('SELECT base_currency FROM legal_entity WHERE id = $1', [entityId])).rows[0] as { base_currency: string } | undefined;
  const count = (await db.query(
    `SELECT count(*)::int AS n FROM fixed_asset WHERE legal_entity_id = $1 AND COALESCE(opening_date, acquisition_date) <= $2::date
     AND (disposal_date IS NULL OR disposal_date > $2::date)`, [entityId, asOf]
  )).rows[0] as { n: number };
  const cost = await side(db, entityId, asOf, 'cost');
  const accumulated = await side(db, entityId, asOf, 'accumulated');
  return {
    asOfDate: asOf,
    currency: String(entity?.base_currency ?? '').trim(),
    assetCount: count.n,
    cost,
    accumulated,
    netBookValue: {
      register: Money.toString(Money.sub(cost.register, accumulated.register)),
      ledger: Money.toString(Money.sub(cost.ledgerBalance, accumulated.ledgerBalance)),
    },
  };
}
