import { Money, type MoneyInput } from '@impact-erp/domain';
import { addComparativeColumn, varianceOf, type Query } from './statements.js';
import { YEAR_END_CLOSE_SOURCE } from './year-end-close.js';

// A statement layout presents the balance sheet or the P&L in an entity's own
// lines (docs/phase-0/04_ACCOUNTING_ENGINE_SPEC.md §8.2) instead of the fixed
// IAS 1 structure:
//   HEADING   a caption, no amount;
//   ACCOUNTS  the balances of accounts picked by code range and/or by id, on
//             the line's normal side (DEBIT: debit - credit; CREDIT: credit -
//             debit), so a contra account under it shows as negative;
//   TOTAL     a sum of other lines, each added or subtracted.
// An account picked by id belongs to that line; otherwise it belongs to the
// first ACCOUNTS line, in layout order, with a range that holds its code.
// Account codes are compared as text: 1000-1999 also holds 10000.

export const LAYOUT_STATEMENTS = ['BALANCE_SHEET', 'PROFIT_AND_LOSS'] as const;
export type LayoutStatementKind = (typeof LAYOUT_STATEMENTS)[number];

export interface AccountRange { from: string; to: string; }
export interface FormulaTerm { line: string; sign: 1 | -1; }

export interface StatementLayoutLine {
  code: string;
  label: string;
  labelAr?: string | null;
  kind: 'HEADING' | 'ACCOUNTS' | 'TOTAL';
  /** Indent for display, 0 to 5. */
  level?: number;
  /** ACCOUNTS: the side a positive amount is on. */
  balance?: 'DEBIT' | 'CREDIT';
  accountRanges?: AccountRange[];
  accountIds?: string[];
  /** ACCOUNTS: list the accounts under the line (default true). */
  showAccounts?: boolean;
  /** TOTAL: the lines it adds up (sign 1) or takes away (sign -1). */
  formula?: FormulaTerm[];
}

/** An account's net balance (debit - credit) for the report's date or window. */
export interface LayoutAccountBalance {
  accountId: string;
  accountCode: string;
  accountName: string;
  net: MoneyInput;
}

export interface LayoutAccountLine { accountId: string; accountCode: string; accountName: string; amount: Money; }

export interface LayoutStatementLine {
  code: string;
  label: string;
  labelAr: string | null;
  kind: StatementLayoutLine['kind'];
  level: number;
  /** Null on a heading. */
  amount: Money | null;
  /** ACCOUNTS lines that show their accounts. */
  accounts?: LayoutAccountLine[];
}

export interface LayoutStatement {
  lines: LayoutStatementLine[];
  /** Accounts with a balance that no line picks up: the layout misses them. */
  unmappedAccounts: Array<{ accountId: string; accountCode: string; accountName: string; balance: Money }>;
  /** Every account with a balance is on a line. */
  complete: boolean;
}

/**
 * The problems of a layout, empty when it is sound: line codes unique, each
 * line complete for its kind, totals referring to amount lines without a
 * cycle, ranges in order, and each account picked by id on one line only and
 * belonging to the entity (`knownAccountIds`).
 */
export function validateLayout(lines: StatementLayoutLine[], knownAccountIds: Set<string>): string[] {
  const errors: string[] = [];
  const byCode = new Map<string, StatementLayoutLine>();
  for (const line of lines) {
    if (byCode.has(line.code)) errors.push(`Line code ${line.code} is used twice`);
    byCode.set(line.code, line);
  }

  const pickedBy = new Map<string, string>();
  for (const line of lines) {
    const has = { accounts: !!(line.accountRanges?.length || line.accountIds?.length), formula: !!line.formula?.length };
    if (line.kind === 'HEADING') {
      if (has.accounts || has.formula || line.balance) errors.push(`Heading ${line.code} cannot have accounts, a balance side or a formula`);
    } else if (line.kind === 'ACCOUNTS') {
      if (!line.balance) errors.push(`Line ${line.code} needs a balance side (DEBIT or CREDIT)`);
      if (!has.accounts) errors.push(`Line ${line.code} needs accountRanges or accountIds`);
      if (has.formula) errors.push(`Line ${line.code} takes accounts, so it cannot have a formula`);
      for (const r of line.accountRanges ?? []) {
        if (r.from > r.to) errors.push(`Line ${line.code}: range ${r.from} to ${r.to} ends before it starts`);
      }
      for (const id of line.accountIds ?? []) {
        if (!knownAccountIds.has(id)) errors.push(`Line ${line.code}: account ${id} is not in this entity's chart of accounts`);
        else if (pickedBy.has(id) && pickedBy.get(id) !== line.code) errors.push(`Account ${id} is on lines ${pickedBy.get(id)} and ${line.code}`);
        pickedBy.set(id, line.code);
      }
    } else {
      if (!has.formula) errors.push(`Total ${line.code} needs a formula`);
      if (has.accounts || line.balance) errors.push(`Total ${line.code} cannot take accounts or a balance side`);
      for (const t of line.formula ?? []) {
        const target = byCode.get(t.line);
        if (!target) errors.push(`Total ${line.code} refers to ${t.line}, which is not a line of this layout`);
        else if (target.kind === 'HEADING') errors.push(`Total ${line.code} refers to heading ${t.line}, which has no amount`);
      }
    }
  }

  // Cycles among totals (only when every reference resolves).
  if (errors.length === 0) {
    const state = new Map<string, 'visiting' | 'done'>();
    const visit = (code: string, path: string[]): boolean => {
      if (state.get(code) === 'done') return true;
      if (state.get(code) === 'visiting') {
        errors.push(`Totals refer to each other in a loop: ${[...path.slice(path.indexOf(code)), code].join(' -> ')}`);
        return false;
      }
      state.set(code, 'visiting');
      for (const t of byCode.get(code)!.formula ?? []) if (!visit(t.line, [...path, code])) return false;
      state.set(code, 'done');
      return true;
    };
    for (const line of lines) if (line.kind === 'TOTAL' && !visit(line.code, [])) break;
  }
  return errors;
}

/** Lays account balances out on a (validated) layout's lines. */
export function buildLayoutStatement(layout: StatementLayoutLine[], balances: LayoutAccountBalance[]): LayoutStatement {
  const byId = new Map<string, StatementLayoutLine>();
  for (const line of layout) for (const id of line.accountIds ?? []) byId.set(id, line);
  const lineOf = (b: LayoutAccountBalance) =>
    byId.get(b.accountId) ??
    layout.find((l) => l.kind === 'ACCOUNTS' && (l.accountRanges ?? []).some((r) => b.accountCode >= r.from && b.accountCode <= r.to));

  const accountsOn = new Map<string, LayoutAccountLine[]>();
  const unmappedAccounts: LayoutStatement['unmappedAccounts'] = [];
  for (const b of [...balances].sort((x, y) => (x.accountCode < y.accountCode ? -1 : x.accountCode > y.accountCode ? 1 : 0))) {
    const net = Money.of(b.net);
    if (Money.isZero(net)) continue;
    const line = lineOf(b);
    if (!line) {
      unmappedAccounts.push({ accountId: b.accountId, accountCode: b.accountCode, accountName: b.accountName, balance: net });
      continue;
    }
    const amount = line.balance === 'CREDIT' ? Money.neg(net) : net;
    const list = accountsOn.get(line.code) ?? [];
    list.push({ accountId: b.accountId, accountCode: b.accountCode, accountName: b.accountName, amount });
    accountsOn.set(line.code, list);
  }

  const byCode = new Map(layout.map((l) => [l.code, l]));
  const amounts = new Map<string, Money>();
  const amountOf = (code: string): Money => {
    const known = amounts.get(code);
    if (known) return known;
    const line = byCode.get(code)!;
    const amount = line.kind === 'ACCOUNTS'
      ? Money.sum((accountsOn.get(code) ?? []).map((a) => a.amount))
      : Money.sum((line.formula ?? []).map((t) => (t.sign === -1 ? Money.neg(amountOf(t.line)) : amountOf(t.line))));
    amounts.set(code, amount);
    return amount;
  };

  const lines = layout.map((l): LayoutStatementLine => ({
    code: l.code,
    label: l.label,
    labelAr: l.labelAr ?? null,
    kind: l.kind,
    level: l.level ?? 0,
    amount: l.kind === 'HEADING' ? null : amountOf(l.code),
    ...(l.kind === 'ACCOUNTS' && l.showAccounts !== false ? { accounts: accountsOn.get(l.code) ?? [] } : {}),
  }));
  return { lines, unmappedAccounts, complete: unmappedAccounts.length === 0 };
}

/**
 * Each account's net balance for a layout: as of a date for the balance
 * sheet (every account; revenue and expenses not yet closed add up to the
 * unclosed earnings), or the movements of a window for the P&L (revenue,
 * expenses and OCI reserves, as the P&L reads them: closing journals left
 * out, and an OCI reserve's movements only from journals that touch
 * something outside equity).
 */
export async function layoutBalances(
  q: Query, entityId: string, statement: LayoutStatementKind, window: { fromDate?: string; toDate: string }
): Promise<LayoutAccountBalance[]> {
  // Posted journals (posted_at stays set on a REVERSED one; its reversal offsets it).
  const result = statement === 'BALANCE_SHEET'
    ? await q(
      `SELECT a.id AS account_id, a.code AS account_code, a.name_en AS account_name, SUM(jl.debit_func - jl.credit_func)::text AS net
       FROM journal_line jl
       JOIN journal_header jh ON jh.id = jl.journal_id
       JOIN account a ON a.id = jl.account_id
       WHERE jh.legal_entity_id = $1 AND jh.posted_at IS NOT NULL AND jh.accounting_date <= $2::date
       GROUP BY a.id, a.code, a.name_en`,
      [entityId, window.toDate])
    : await q(
      `SELECT a.id AS account_id, a.code AS account_code, a.name_en AS account_name, SUM(jl.debit_func - jl.credit_func)::text AS net
       FROM journal_line jl
       JOIN journal_header jh ON jh.id = jl.journal_id
       JOIN account a ON a.id = jl.account_id
       WHERE jh.legal_entity_id = $1 AND jh.posted_at IS NOT NULL
         AND jh.accounting_date BETWEEN $2::date AND $3::date
         AND jh.source <> '${YEAR_END_CLOSE_SOURCE}'
         AND (
           a.account_type IN ('REVENUE', 'EXPENSE')
           OR (a.oci_classification IS NOT NULL AND EXISTS (
             SELECT 1 FROM journal_line ol JOIN account oa ON oa.id = ol.account_id
             WHERE ol.journal_id = jh.id AND oa.account_type <> 'EQUITY'))
         )
       GROUP BY a.id, a.code, a.name_en`,
      [entityId, window.fromDate, window.toDate]);
  return result.rows.map((r) => ({ accountId: r.account_id, accountCode: r.account_code, accountName: r.account_name, net: r.net }));
}

const n = Money.toNumber;

/** A layout statement with amounts as numbers: a response body. */
export function layoutStatementBody(s: LayoutStatement) {
  return {
    lines: s.lines.map((l) => ({
      ...l,
      amount: l.amount === null ? null : n(l.amount),
      ...(l.accounts ? { accounts: l.accounts.map((a) => ({ ...a, amount: n(a.amount) })) } : {}),
    })),
    unmappedAccounts: s.unmappedAccounts.map((u) => ({ ...u, balance: n(u.balance) })),
    complete: s.complete,
  };
}

type LayoutBody = ReturnType<typeof layoutStatementBody>;

/**
 * Adds the comparison and variance columns to a layout statement: every line
 * with an amount gets comparativeAmount, variance and variancePercent, and so
 * does each account under it (accounts found in only one of the two listed in
 * both). Both bodies come from the same layout, so lines match by code.
 */
export function addLayoutComparison<T extends LayoutBody>(current: T, comparative: LayoutBody) {
  const before = new Map(comparative.lines.map((l) => [l.code, l]));
  return {
    ...current,
    lines: current.lines.map((l) => {
      const prev = before.get(l.code);
      if (l.amount === null) return l;
      const comparativeAmount = prev?.amount ?? 0;
      const v = varianceOf(l.amount, comparativeAmount);
      return {
        ...l,
        comparativeAmount,
        variance: v.amount,
        variancePercent: v.percent,
        ...(l.accounts ? { accounts: addComparativeColumn(l.accounts, prev?.accounts ?? []) } : {}),
      };
    }),
  };
}
