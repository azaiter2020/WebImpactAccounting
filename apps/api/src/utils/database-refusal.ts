import { refusal, type Refusal, type RefusalDetails } from './refusal.js';

/**
 * Refusals the database raises itself (trigger SQLSTATEs SOD01, SOD02, JST01, JPC01, JDI01,
 * JEI01, JAP01, JLC01, JIM01, JIM02, JIM03, JIM04, JBL01), as a code and the values in the message, so the web app can
 * say them in the user's language. The triggers word their messages in a fixed way
 * (see the migrations named beside each pattern); a message that matches none of
 * these is passed on as it is, with no code.
 */

/** Record and dimension names as the triggers write them, as one word (the web app labels them rec.<name>). */
const RECORD = (name: string) => name.replace(/centre/, 'center').replace(/ /g, '_');

const PATTERNS: Array<{ sqlState: string; pattern: RegExp; code: string | ((m: RegExpExecArray) => string); details?: (m: RegExpExecArray) => RefusalDetails }> = [
  // 20261214210000_post_only_to_postable_accounts (journal_line_account_problem)
  { sqlState: 'JAP01', pattern: /^Journal line (\d+): account (.+) is inactive$/, code: 'line_account_inactive', details: (m) => ({ line: m[1]!, account: m[2]! }) },
  { sqlState: 'JAP01', pattern: /^Journal line (\d+): account (.+) is blocked for posting$/, code: 'line_account_blocked', details: (m) => ({ line: m[1]!, account: m[2]! }) },
  {
    sqlState: 'JAP01', pattern: /^Journal line (\d+): account (.+) is open for posting from (\S+?)(?: to (\S+))?, not on (\S+)$/,
    code: (m) => (m[4] ? 'line_account_dates_to' : 'line_account_dates'),
    details: (m) => ({ line: m[1]!, account: m[2]!, from: m[3]!, ...(m[4] ? { to: m[4] } : {}), day: m[5]! }),
  },
  {
    sqlState: 'JAP01', pattern: /^Journal line (\d+): account (.+) takes only (\S+), not (\S+)$/, code: 'line_account_currency',
    details: (m) => ({ line: m[1]!, account: m[2]!, allowed: m[3]!, currency: m[4]! }),
  },
  // 20261212090000_post_only_to_open_periods
  { sqlState: 'JPC01', pattern: /^The period (\S+) to (\S+) is missing: nothing can be posted to it$/, code: 'period_missing' },
  {
    sqlState: 'JPC01', pattern: /^The period (\S+) to (\S+) is (\S+): nothing can be posted to it$/, code: 'period_dates_not_open',
    details: (m) => ({ from: m[1]!, to: m[2]!, state: m[3]! }),
  },
  // 20261215140000_inactive_company
  { sqlState: 'JEI01', pattern: /^The company (.+) is inactive: reactivate it to change its journals$/, code: 'entity_inactive', details: (m) => ({ company: m[1]! }) },
  // 20261211120000_journal_line_same_company
  {
    sqlState: 'JLC01', pattern: /^Journal line (\d+): the (.+) is not one of this company's$/, code: 'line_other_company',
    details: (m) => ({ line: m[1]!, record: RECORD(m[2]!) }),
  },
  // 20261215160000_inactive_dimensions (journal_line_dimension_problem)
  {
    sqlState: 'JDI01', pattern: /^Journal line (\d+): (branch|department|cost centre|profit centre) (.+) is inactive$/, code: 'line_dimension_inactive',
    details: (m) => ({ line: m[1]!, record: RECORD(m[2]!), name: m[3]! }),
  },
  // 20261226290000_posted_journal_immutable
  { sqlState: 'JIM01', pattern: /^Journal \S+ is (?:POSTED|REVERSED): its lines cannot be changed; reverse it instead$/, code: 'journal_posted_lines' },
  { sqlState: 'JIM01', pattern: /^Journal \S+ is (?:POSTED|REVERSED): its date, period, currency, rate and company cannot be changed; reverse it instead$/, code: 'journal_posted_figures' },
  // 20261226300000_posted_invoice_immutable
  { sqlState: 'JIM02', pattern: /^Invoice (.+) is posted: it cannot be changed or deleted; issue a credit note instead$/, code: 'invoice_posted', details: (m) => ({ invoice: m[1]! }) },
  // 20261226310000_posted_settlement_immutable
  { sqlState: 'JIM03', pattern: /^Receipt (.+) is posted: it cannot be changed$/, code: 'receipt_posted', details: (m) => ({ receipt: m[1]! }) },
  { sqlState: 'JIM03', pattern: /^Payment (.+) is posted: it cannot be changed$/, code: 'payment_posted', details: (m) => ({ payment: m[1]! }) },
  // 20261226320000_posted_credit_note_cash_immutable
  { sqlState: 'JIM04', pattern: /^Credit note (.+) is posted: it cannot be changed$/, code: 'credit_note_posted_fixed', details: (m) => ({ number: m[1]! }) },
  { sqlState: 'JIM04', pattern: /^Cash transaction (.+) is posted: it cannot be changed$/, code: 'cash_transaction_posted', details: (m) => ({ number: m[1]! }) },
  // 20261226330000_posted_stock_assets_payroll_immutable
  { sqlState: 'JIM04', pattern: /^Stock movement (.+) is posted: it cannot be changed$/, code: 'stock_movement_posted', details: (m) => ({ number: m[1]! }) },
  { sqlState: 'JIM04', pattern: /^Depreciation run (.+) is posted: it cannot be changed$/, code: 'depreciation_run_posted', details: (m) => ({ date: m[1]! }) },
  { sqlState: 'JIM04', pattern: /^Payroll run (.+) is posted: it cannot be changed$/, code: 'payroll_run_posted', details: (m) => ({ number: m[1]! }) },
  // 20261226360000_posted_claims_production_assets_immutable
  { sqlState: 'JIM04', pattern: /^Expense claim (.+) is posted: it cannot be changed$/, code: 'expense_claim_posted', details: (m) => ({ number: m[1]! }) },
  { sqlState: 'JIM04', pattern: /^Production order (.+) is posted: it cannot be changed$/, code: 'production_order_posted', details: (m) => ({ number: m[1]! }) },
  { sqlState: 'JIM04', pattern: /^Fixed asset (.+) is posted: it cannot be changed$/, code: 'fixed_asset_posted', details: (m) => ({ number: m[1]! }) },
  { sqlState: 'JIM04', pattern: /^Opening balances (.+) is posted: it cannot be changed$/, code: 'opening_posted', details: (m) => ({ file: m[1]! }) },
  { sqlState: 'JIM04', pattern: /^Recurring journal occurrence (.+) is posted: it cannot be changed$/, code: 'recurring_occurrence_posted', details: (m) => ({ date: m[1]! }) },
  // 20261226350000_posted_journal_balances
  {
    sqlState: 'JBL01', pattern: /^Journal (.+) does not balance: debits (\S+) and credits (\S+) in the functional currency$/, code: 'journal_posted_unbalanced',
    details: (m) => ({ journal: m[1]!, debits: m[2]!, credits: m[3]! }),
  },
  // 20261207150000_journal_reject_cancel (enforce_journal_status_transition)
  { sqlState: 'JST01', pattern: /^A journal cannot go from (\S+) to (\S+)$/, code: 'journal_transition', details: (m) => ({ fromStatus: m[1]!, toStatus: m[2]! }) },
  // 20261207130000_prevent_self_approval, 20261207160000_journal_edit, 20261208235000_invoice_draft_edit, 20261208140000_period_reopen_approval
  { sqlState: 'SOD01', pattern: /^Segregation of duties: a journal approval must name the approver$/, code: 'sod_approver_missing' },
  {
    sqlState: 'SOD02', pattern: /^Segregation of duties rule "(.+)": one (person|role) cannot hold all of (.+)$/,
    code: (m) => (m[2] === 'role' ? 'sod_rule_role' : 'sod_rule_user'), details: (m) => ({ rule: m[1]!, permissions: m[3]! }),
  },
  { sqlState: 'SOD01', pattern: /^Segregation of duties: a journal cannot be approved by the user who created or submitted it$/, code: 'sod_own_journal' },
  { sqlState: 'SOD01', pattern: /^Segregation of duties: a journal cannot be approved by (?:a user who|the user who last) edited it$/, code: 'sod_edited_journal' },
  { sqlState: 'SOD01', pattern: /^Segregation of duties: an invoice cannot be approved by the user who created it$/, code: 'sod_own_invoice' },
  { sqlState: 'SOD01', pattern: /^Segregation of duties: an invoice cannot be approved by (?:a user who|the user who last) edited it$/, code: 'sod_edited_invoice' },
  { sqlState: 'SOD01', pattern: /^Segregation of duties: a reopen request cannot be approved by the user who made it$/, code: 'sod_own_reopen' },
];

export function databaseRefusal(sqlState: string, message: string): Refusal {
  for (const p of PATTERNS) {
    if (p.sqlState !== sqlState) continue;
    const m = p.pattern.exec(message);
    if (m) return refusal(typeof p.code === 'string' ? p.code : p.code(m), message, p.details?.(m));
  }
  return { error: message };
}

/**
 * Postgres refusing a record because another has the same code, number or name (23505), or one
 * that names, or is named by, another record (23503). Most routes check first and say which;
 * this answers for the rest, and for two requests at the same moment.
 */
export function conflictRefusal(error: unknown): { status: 400 | 409; body: Refusal } | undefined {
  if (typeof error !== 'object' || error === null) return undefined;
  const { code, message } = error as { code?: unknown; message?: unknown };
  if (code === '23505') return { status: 409, body: refusal('already_exists', 'There is already a record with this code, number or name') };
  if (code !== '23503') return undefined;
  return String(message).startsWith('update or delete')
    ? { status: 409, body: refusal('still_in_use', 'Other records use this one, so it cannot be removed or changed') }
    : { status: 400, body: refusal('named_record_missing', 'A record named in the request does not exist') };
}

/**
 * Postgres refusing a value its column cannot hold: text longer than a varchar (22001) or a
 * number out of a numeric's or an integer's range (22003). Such a value came from the request
 * (a field whose schema has no matching bound, or a total of very large amounts), so it is a
 * 400 the web app can word, not a 500. Neither message names the column.
 */
export function valueTooLargeRefusal(error: unknown): Refusal | undefined {
  if (typeof error !== 'object' || error === null) return undefined;
  const { code, message } = error as { code?: unknown; message?: unknown };
  const text = typeof message === 'string' ? message : '';
  if (code === '22001') {
    const maximum = /character(?: varying)?\((\d+)\)/.exec(text)?.[1];
    return maximum
      ? refusal('text_too_long', `A text is longer than its field allows (at most ${maximum} characters)`, { maximum: Number(maximum) })
      : refusal('text_too_long', 'A text is longer than its field allows');
  }
  if (code === '22003') return refusal('number_out_of_range', 'A number is too large to store');
  return undefined;
}
