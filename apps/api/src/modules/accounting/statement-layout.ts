import { Money, type MoneyInput } from '@impact-erp/domain';
import { ZERO, addComparativeColumn, changesInEquityBody, varianceOf, type Query, type Variance } from './statements.js';
import { YEAR_END_CLOSE_SOURCE } from './year-end-close.js';

// A statement layout presents a statement in an entity's own lines
// (docs/phase-0/04_ACCOUNTING_ENGINE_SPEC.md §8.2) instead of the fixed
// IAS 1 structure:
//   HEADING       a caption, no amount;
//   ACCOUNTS      accounts picked by code range and/or by id;
//   TOTAL         a sum of other lines, each added or subtracted;
//   CASH_BALANCE  cash flow only: cash at the start or the end of the window.
// An account picked by id belongs to that line; otherwise it belongs to the
// first ACCOUNTS line, in layout order, with a range that holds its code.
// Account codes are compared as text: 1000-1999 also holds 10000.
//
// What an ACCOUNTS line shows depends on the statement:
//   balance sheet  balances as of the date, on the line's side (DEBIT: debit -
//                  credit; CREDIT: credit - debit), so a contra account under
//                  it shows as negative;
//   P&L            movements of the window, on the line's side, read as the
//                  P&L reads them;
//   cash flow      the cash effect of the window's movements (credit - debit)
//                  of non-cash accounts: the indirect method, so revenue and
//                  expense accounts give net profit and the others the
//                  adjustments and investing and financing flows. Accounts
//                  classified CASH appear only on CASH_BALANCE lines;
//   changes in     a column: the movements (opening to closing) of equity
//   equity         accounts, and of unclosed earnings when the line says so.

export const LAYOUT_STATEMENTS = ['BALANCE_SHEET', 'PROFIT_AND_LOSS', 'CASH_FLOW', 'CHANGES_IN_EQUITY'] as const;
export type LayoutStatementKind = (typeof LAYOUT_STATEMENTS)[number];
export const LAYOUT_LINE_KINDS = ['HEADING', 'ACCOUNTS', 'TOTAL', 'CASH_BALANCE'] as const;

export interface AccountRange { from: string; to: string; }
export interface FormulaTerm { line: string; sign: 1 | -1; }

export interface StatementLayoutLine {
  code: string;
  label: string;
  labelAr?: string | null | undefined;
  kind: (typeof LAYOUT_LINE_KINDS)[number];
  /** Indent for display, 0 to 5. */
  level?: number | undefined;
  /** ACCOUNTS on a balance sheet or P&L: the side a positive amount is on. */
  balance?: 'DEBIT' | 'CREDIT' | undefined;
  accountRanges?: AccountRange[] | undefined;
  accountIds?: string[] | undefined;
  /** ACCOUNTS: list the accounts under the line (default true). */
  showAccounts?: boolean | undefined;
  /** TOTAL: the lines it adds up (sign 1) or takes away (sign -1). */
  formula?: FormulaTerm[] | undefined;
  /** CASH_BALANCE: cash at the start or the end of the window. */
  cash?: 'OPENING' | 'CLOSING' | undefined;
  /** ACCOUNTS on changes in equity: the column also takes the unclosed earnings. */
  unclosedEarnings?: boolean | undefined;
}

// ==================== VALIDATION ====================

/**
 * The problems of a layout for a statement, empty when it is sound: line
 * codes unique, each line complete for its kind and allowed on the
 * statement, totals referring to amount lines without a cycle, ranges in
 * order, and each account picked by id on one line only and belonging to the
 * entity (`knownAccountIds`). A tenant template (`knownAccountIds` null) runs
 * on every entity's chart, so it picks accounts by code range only.
 */
export function validateLayout(lines: StatementLayoutLine[], knownAccountIds: Set<string> | null, statement: LayoutStatementKind): string[] {
  const errors: string[] = [];
  const byCode = new Map<string, StatementLayoutLine>();
  for (const line of lines) {
    if (byCode.has(line.code)) errors.push(`Line code ${line.code} is used twice`);
    byCode.set(line.code, line);
  }

  const sided = statement === 'BALANCE_SHEET' || statement === 'PROFIT_AND_LOSS';
  const pickedBy = new Map<string, string>();
  const earningsColumns: string[] = [];
  for (const line of lines) {
    const has = { accounts: !!(line.accountRanges?.length || line.accountIds?.length), formula: !!line.formula?.length };
    if (line.cash && line.kind !== 'CASH_BALANCE') errors.push(`Line ${line.code}: only a CASH_BALANCE line takes cash`);
    if (line.unclosedEarnings && !(statement === 'CHANGES_IN_EQUITY' && line.kind === 'ACCOUNTS')) {
      errors.push(`Line ${line.code}: only a changes in equity column of accounts takes unclosedEarnings`);
    }
    if (line.kind === 'HEADING') {
      if (statement === 'CHANGES_IN_EQUITY') errors.push(`Changes in equity lines are columns, so heading ${line.code} has no place`);
      if (has.accounts || has.formula || line.balance) errors.push(`Heading ${line.code} cannot have accounts, a balance side or a formula`);
    } else if (line.kind === 'CASH_BALANCE') {
      if (statement !== 'CASH_FLOW') errors.push(`Line ${line.code}: CASH_BALANCE lines belong on a cash flow layout`);
      if (!line.cash) errors.push(`Line ${line.code} needs cash (OPENING or CLOSING)`);
      if (has.accounts || has.formula || line.balance) errors.push(`Line ${line.code} shows cash, so it cannot have accounts, a balance side or a formula`);
    } else if (line.kind === 'ACCOUNTS') {
      if (sided && !line.balance) errors.push(`Line ${line.code} needs a balance side (DEBIT or CREDIT)`);
      if (!sided && line.balance) {
        errors.push(statement === 'CASH_FLOW'
          ? `Line ${line.code} shows the cash effect of its accounts (credit - debit); leave balance out`
          : `Column ${line.code} shows equity movements (credit - debit); leave balance out`);
      }
      if (!has.accounts && !line.unclosedEarnings) errors.push(`Line ${line.code} needs accountRanges or accountIds`);
      if (has.formula) errors.push(`Line ${line.code} takes accounts, so it cannot have a formula`);
      if (line.unclosedEarnings) earningsColumns.push(line.code);
      for (const r of line.accountRanges ?? []) {
        if (r.from > r.to) errors.push(`Line ${line.code}: range ${r.from} to ${r.to} ends before it starts`);
      }
      if (knownAccountIds === null && line.accountIds?.length) {
        errors.push(`Line ${line.code}: a template applies to every entity, so it picks accounts by code range, not by id`);
      }
      for (const id of knownAccountIds ? line.accountIds ?? [] : []) {
        if (!knownAccountIds!.has(id)) errors.push(`Line ${line.code}: account ${id} is not in this entity's chart of accounts`);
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
  if (earningsColumns.length > 1) errors.push(`Unclosed earnings can go in one column only, not ${earningsColumns.join(' and ')}`);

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

/** The line an account belongs to: picked by id, else the first ACCOUNTS line whose range holds its code. */
function lineFinder(layout: StatementLayoutLine[]) {
  const byId = new Map<string, StatementLayoutLine>();
  for (const line of layout) for (const id of line.accountIds ?? []) byId.set(id, line);
  return (accountId: string, accountCode: string) =>
    byId.get(accountId) ??
    layout.find((l) => l.kind === 'ACCOUNTS' && (l.accountRanges ?? []).some((r) => accountCode >= r.from && accountCode <= r.to));
}

const byCode = <T extends { accountCode: string | null }>(x: T, y: T) =>
  (x.accountCode ?? '') < (y.accountCode ?? '') ? -1 : (x.accountCode ?? '') > (y.accountCode ?? '') ? 1 : 0;

// ==================== BALANCE SHEET, P&L, CASH FLOW ====================

/** An account's net (debit - credit) for the report's date or window. */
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
  /** ACCOUNTS and CASH_BALANCE lines that show their accounts. */
  accounts?: LayoutAccountLine[];
}

export interface LayoutStatement {
  lines: LayoutStatementLine[];
  /** Accounts with an amount that no line picks up: the layout misses them. */
  unmappedAccounts: Array<{ accountId: string; accountCode: string; accountName: string; balance: Money }>;
  /** Every account with an amount is on a line. */
  complete: boolean;
}

/** Cash accounts' balances (debit - credit) at the start and the end of a cash flow window. */
export interface CashBalances {
  accounts: Array<{ accountId: string; accountCode: string; accountName: string; opening: MoneyInput; closing: MoneyInput }>;
}

/**
 * Lays account amounts out on a (validated) layout's lines. A line with no
 * balance side (cash flow) takes credit - debit. `cash` feeds CASH_BALANCE lines.
 */
export function buildLayoutStatement(layout: StatementLayoutLine[], balances: LayoutAccountBalance[], cash?: CashBalances): LayoutStatement {
  const lineOf = lineFinder(layout);
  const accountsOn = new Map<string, LayoutAccountLine[]>();
  const unmappedAccounts: LayoutStatement['unmappedAccounts'] = [];
  for (const b of [...balances].sort(byCode)) {
    const net = Money.of(b.net);
    if (Money.isZero(net)) continue;
    const line = lineOf(b.accountId, b.accountCode);
    if (!line) {
      unmappedAccounts.push({ accountId: b.accountId, accountCode: b.accountCode, accountName: b.accountName, balance: net });
      continue;
    }
    const amount = line.balance === 'DEBIT' ? net : Money.neg(net);
    const list = accountsOn.get(line.code) ?? [];
    list.push({ accountId: b.accountId, accountCode: b.accountCode, accountName: b.accountName, amount });
    accountsOn.set(line.code, list);
  }

  const cashAccounts = (at: 'OPENING' | 'CLOSING'): LayoutAccountLine[] =>
    [...(cash?.accounts ?? [])].sort(byCode)
      .map((a) => ({ accountId: a.accountId, accountCode: a.accountCode, accountName: a.accountName, amount: Money.of(at === 'OPENING' ? a.opening : a.closing) }))
      .filter((a) => !Money.isZero(a.amount));

  const lines = new Map(layout.map((l) => [l.code, l]));
  const amounts = new Map<string, Money>();
  const amountOf = (code: string): Money => {
    const known = amounts.get(code);
    if (known) return known;
    const line = lines.get(code)!;
    const amount =
      line.kind === 'ACCOUNTS' ? Money.sum((accountsOn.get(code) ?? []).map((a) => a.amount))
      : line.kind === 'CASH_BALANCE' ? Money.sum(cashAccounts(line.cash!).map((a) => a.amount))
      : Money.sum((line.formula ?? []).map((t) => (t.sign === -1 ? Money.neg(amountOf(t.line)) : amountOf(t.line))));
    amounts.set(code, amount);
    return amount;
  };

  const out = layout.map((l): LayoutStatementLine => ({
    code: l.code,
    label: l.label,
    labelAr: l.labelAr ?? null,
    kind: l.kind,
    level: l.level ?? 0,
    amount: l.kind === 'HEADING' ? null : amountOf(l.code),
    ...(l.kind === 'ACCOUNTS' && l.showAccounts !== false ? { accounts: accountsOn.get(l.code) ?? [] } : {}),
    ...(l.kind === 'CASH_BALANCE' && l.showAccounts !== false ? { accounts: cashAccounts(l.cash!) } : {}),
  }));
  return { lines: out, unmappedAccounts, complete: unmappedAccounts.length === 0 };
}

/**
 * The cash check of a cash flow: the cash effect of every non-cash account
 * (on a line or not) against the change in the cash accounts.
 */
export function cashReconciliation(balances: LayoutAccountBalance[], cash: CashBalances) {
  const opening = Money.sum(cash.accounts.map((a) => a.opening));
  const closing = Money.sum(cash.accounts.map((a) => a.closing));
  const netChange = Money.neg(Money.sum(balances.map((b) => b.net)));
  const difference = Money.sub(Money.add(opening, netChange), closing);
  return { opening, netChange, closing, difference, balanced: Money.isZero(difference) };
}

/**
 * Each account's net (debit - credit) for a layout: as of a date for the
 * balance sheet (every account; revenue and expenses not yet closed add up to
 * the unclosed earnings); the window's movements for the P&L (revenue,
 * expenses and OCI reserves, as the P&L reads them: closing journals left
 * out, an OCI reserve's movements only from journals that touch something
 * outside equity); and for the cash flow the window's movements of non-cash
 * accounts (closing journals left out, as they move no cash) with the cash
 * accounts' balances at the start and the end.
 */
export async function layoutBalances(
  q: Query, entityId: string, statement: LayoutStatementKind, window: { fromDate?: string; toDate: string }
): Promise<{ balances: LayoutAccountBalance[]; cash?: CashBalances }> {
  const rows = (r: { rows: Array<{ account_id: string; account_code: string; account_name: string; net: string }> }) =>
    r.rows.map((x) => ({ accountId: x.account_id, accountCode: x.account_code, accountName: x.account_name, net: x.net }));

  // Posted journals (posted_at stays set on a REVERSED one; its reversal offsets it).
  if (statement === 'BALANCE_SHEET') {
    return {
      balances: rows(await q(
        `SELECT a.id AS account_id, a.code AS account_code, a.name_en AS account_name, SUM(jl.debit_func - jl.credit_func)::text AS net
         FROM journal_line jl
         JOIN journal_header jh ON jh.id = jl.journal_id
         JOIN account a ON a.id = jl.account_id
         WHERE jh.legal_entity_id = $1 AND jh.posted_at IS NOT NULL AND jh.accounting_date <= $2::date
         GROUP BY a.id, a.code, a.name_en`,
        [entityId, window.toDate])),
    };
  }
  if (statement === 'PROFIT_AND_LOSS') {
    return {
      balances: rows(await q(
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
        [entityId, window.fromDate, window.toDate])),
    };
  }
  // CASH_FLOW
  const result = await q(
    `SELECT a.id AS account_id, a.code AS account_code, a.name_en AS account_name,
            a.cash_flow_classification IS NOT DISTINCT FROM 'CASH' AS is_cash,
            COALESCE(SUM(jl.debit_func - jl.credit_func) FILTER (WHERE jh.accounting_date < $2::date), 0)::text AS before_net,
            COALESCE(SUM(jl.debit_func - jl.credit_func) FILTER (WHERE jh.accounting_date >= $2::date), 0)::text AS net
     FROM journal_line jl
     JOIN journal_header jh ON jh.id = jl.journal_id
     JOIN account a ON a.id = jl.account_id
     WHERE jh.legal_entity_id = $1 AND jh.posted_at IS NOT NULL AND jh.accounting_date <= $3::date
       AND jh.source <> '${YEAR_END_CLOSE_SOURCE}'
     GROUP BY a.id, a.code, a.name_en, a.cash_flow_classification`,
    [entityId, window.fromDate, window.toDate]
  );
  return {
    balances: rows({ rows: result.rows.filter((r) => !r.is_cash) }),
    cash: {
      accounts: result.rows.filter((r) => r.is_cash).map((r) => ({
        accountId: r.account_id, accountCode: r.account_code, accountName: r.account_name,
        opening: r.before_net, closing: Money.add(r.before_net, r.net),
      })),
    },
  };
}

const n = (m: Parameters<typeof Money.toString>[0]) => Money.toString(m);

/** A layout statement with amounts as exact decimal strings: a response body. */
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

/** The cash check as exact decimal strings: a response body part. */
export function cashReconciliationBody(r: ReturnType<typeof cashReconciliation>) {
  return { opening: n(r.opening), netChange: n(r.netChange), closing: n(r.closing), difference: n(r.difference), balanced: r.balanced };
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
      const comparativeAmount = prev?.amount ?? ZERO;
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

// ==================== CHANGES IN EQUITY ====================

export const EQUITY_MOVEMENTS = [
  'opening', 'profit', 'otherComprehensiveIncome', 'comprehensiveIncome', 'contributions', 'distributions', 'transfers', 'closing',
] as const;
export type EquityMovement = (typeof EQUITY_MOVEMENTS)[number];
export type Movements = Record<EquityMovement, string>;

/** A component of the statement of changes in equity: an equity account, or unclosed earnings (no account). */
export type EquityComponentBody = { accountId: string | null; accountCode: string | null; name: string } & Movements;

export interface EquityColumn extends Movements {
  code: string;
  label: string;
  labelAr: string | null;
  kind: 'ACCOUNTS' | 'TOTAL';
  level: number;
  /** ACCOUNTS columns that show their components. */
  components?: EquityComponentBody[];
}

const movementsOf = (c: Movements): Movements => Object.fromEntries(EQUITY_MOVEMENTS.map((k) => [k, c[k]])) as Movements;
const sumMovements = (list: Array<{ sign: 1 | -1; m: Movements }>): Movements =>
  Object.fromEntries(EQUITY_MOVEMENTS.map((k) => [
    k, n(Money.sum(list.map(({ sign, m }) => (sign === -1 ? Money.neg(m[k]) : Money.of(m[k]))))),
  ])) as Movements;
const isNil = (m: Movements) => EQUITY_MOVEMENTS.every((k) => Money.isZero(m[k]));

/**
 * Groups the components of the statement of changes in equity into a
 * (validated) layout's columns: each equity account by id or range, unclosed
 * earnings into the column that says so. Components with movements that no
 * column takes are listed in unmappedComponents.
 */
export function buildEquityLayout(layout: StatementLayoutLine[], components: EquityComponentBody[]) {
  const lineOf = lineFinder(layout);
  const earnings = layout.find((l) => l.unclosedEarnings);
  const on = new Map<string, EquityComponentBody[]>();
  const unmappedComponents: EquityComponentBody[] = [];
  for (const c of [...components].sort(byCode)) {
    if (isNil(c)) continue;
    const line = c.accountId === null ? earnings : lineOf(c.accountId, c.accountCode ?? '');
    if (!line) {
      unmappedComponents.push(c);
      continue;
    }
    on.set(line.code, [...(on.get(line.code) ?? []), c]);
  }

  const lines = new Map(layout.map((l) => [l.code, l]));
  const totals = new Map<string, Movements>();
  const movementsOfLine = (code: string): Movements => {
    const known = totals.get(code);
    if (known) return known;
    const line = lines.get(code)!;
    const m = line.kind === 'ACCOUNTS'
      ? sumMovements((on.get(code) ?? []).map((c) => ({ sign: 1 as const, m: c })))
      : sumMovements((line.formula ?? []).map((t) => ({ sign: t.sign, m: movementsOfLine(t.line) })));
    totals.set(code, m);
    return m;
  };

  const columns = layout.map((l): EquityColumn => ({
    code: l.code,
    label: l.label,
    labelAr: l.labelAr ?? null,
    kind: l.kind as EquityColumn['kind'],
    level: l.level ?? 0,
    ...movementsOfLine(l.code),
    ...(l.kind === 'ACCOUNTS' && l.showAccounts !== false ? { components: on.get(l.code) ?? [] } : {}),
  }));
  return { columns, unmappedComponents, complete: unmappedComponents.length === 0 };
}

/** The statement of changes in equity on a layout, for a window. */
export async function equityLayoutBody(q: Query, entityId: string, layout: StatementLayoutLine[], fromDate: string, toDate: string) {
  const soce = await changesInEquityBody(q, entityId, fromDate, toDate);
  return { fromDate, toDate, ...buildEquityLayout(layout, soce.components), total: soce.total };
}

type EquityBody = ReturnType<typeof buildEquityLayout>;

/**
 * Adds the comparison to an equity layout: each column gets comparative (its
 * movements in the comparison) and variance (one per movement), and its
 * components get theirs as on the statement of changes in equity.
 */
export function addEquityLayoutComparison<T extends EquityBody>(current: T, comparative: EquityBody) {
  const before = new Map(comparative.columns.map((c) => [c.code, c]));
  const zero = Object.fromEntries(EQUITY_MOVEMENTS.map((k) => [k, ZERO])) as Movements;
  return {
    ...current,
    columns: current.columns.map((c) => {
      const prev = before.get(c.code);
      const then = prev ? movementsOf(prev) : zero;
      const variance = Object.fromEntries(EQUITY_MOVEMENTS.map((k) => [k, varianceOf(c[k], then[k])])) as Record<EquityMovement, Variance>;
      return {
        ...c,
        comparative: then,
        variance,
        ...(c.components ? { components: addComparativeColumn({ components: c.components }, { components: prev?.components ?? [] }).components } : {}),
      };
    }),
  };
}
