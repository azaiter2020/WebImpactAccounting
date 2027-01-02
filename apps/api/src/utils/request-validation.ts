import { z } from 'zod';
import { isIsoDate } from '@impact-erp/domain';
import type { Refusal, RefusalDetails } from './refusal.js';

/**
 * A calendar date written YYYY-MM-DD, as the database takes it: not 2026-02-30 and not year
 * 0000, which the format alone lets through and Postgres then refuses (a 500 before).
 */
export const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Invalid date format')
  .refine((value) => isIsoDate(value) && !value.startsWith('0000'), 'Invalid date format');

/** One way a request does not match its schema: where, in words, and (for zod's own words) a code. */
export interface ValidationIssue {
  path: string;
  message: string;
  /** validation_* (see validationCode); missing when the schema gave its own words. */
  code?: string;
  details?: RefusalDetails;
}

/** A request body, query or path that does not match its schema: answered with 400. */
export class RequestValidationError extends Error {
  readonly statusCode = 400;
  constructor(readonly issues: ValidationIssue[]) {
    super(issues.map((i) => `${i.path}: ${i.message}`).join('; '));
    this.name = 'RequestValidationError';
  }

  /**
   * The reply: the words of every issue, and the first issue's code and details at the
   * top, so the web app shows it in the user's language (a route's refusal schema keeps
   * those even where it drops `issues`).
   */
  reply(): Refusal & { issues: ValidationIssue[] } {
    const first = this.issues[0];
    return {
      error: this.message,
      ...(first?.code ? { code: first.code, details: { field: first.path, ...first.details } } : {}),
      issues: this.issues,
    };
  }
}

/** zod's own English words (a schema's own message is kept as it is, uncoded). */
const ZOD_WORDS = /^(Invalid input|Invalid option|Invalid string|Invalid [A-Za-z ]*(address|UUID|date|datetime|time|URL)|Too small|Too big|Unrecognized keys?)\b/;

type IssueFacts = {
  origin?: unknown; minimum?: unknown; maximum?: unknown; format?: unknown; keys?: unknown; expected?: unknown;
};

/**
 * The schemas' own messages (refine, addIssue, .min(n, "…"), .regex(re, "…")), each with the
 * code the web app says it by in the user's language. A guard test fails when a schema
 * gains a message missing here.
 */
export const OWN_MESSAGES: Record<string, { code: string }> = {
  'Invalid date format': { code: 'validation_date' },
  'Invalid date (expected YYYY-MM-DD)': { code: 'validation_date' },
  'The end date must be a date (YYYY-MM-DD)': { code: 'validation_date' },
  'No spaces, commas or quotes; braces only around YYYY, YY or MM': { code: 'validation_series_prefix' },
  'Nothing to change': { code: 'validation_nothing_to_change' },
  'Pass at least one field to change': { code: 'validation_nothing_to_change' },
  'Use letters, digits, ".", "_" and "-"': { code: 'validation_code_characters' },
  'Use at least 12 characters': { code: 'validation_password_short' },
  'The temporary password must be at least 12 characters': { code: 'validation_password_short' },
  'A reason is required': { code: 'validation_reason_required' },
  'Say why the request is rejected': { code: 'validation_reject_reason' },
  'Give either template or csv': { code: 'validation_template_or_csv' },
  'A three-letter code, such as EUR': { code: 'validation_currency_code' },
  'A decimal number, such as 1250.50': { code: 'validation_decimal' },
  'Must not be negative': { code: 'validation_not_negative' },
  'Must be greater than zero': { code: 'validation_positive' },
  'A statement line moves some money': { code: 'validation_statement_line_amount' },
  'A permission is written module.action': { code: 'validation_permission_name' },
  'A contract cannot end before it starts': { code: 'validation_contract_dates' },
  'A receipt needs its unit cost': { code: 'validation_receipt_unit_cost' },
  'A write-down needs the net realisable value of each unit': { code: 'validation_write_down_value' },
  'A transfer needs another warehouse to go to': { code: 'validation_transfer_warehouse' },
  'An asset cannot be in service before it is acquired': { code: 'validation_asset_in_service' },
  'Give both the reference type and its id, or neither': { code: 'validation_reference_pair' },
  'Give creditAccountId only': { code: 'validation_credit_account_only' },
  'Only a receipt can name a purchase order line': { code: 'validation_reference_receipt_only' },
  'Only an issue or a return can name a sales order line': { code: 'validation_reference_issue_only' },
  'Only a return can name a customer invoice line': { code: 'validation_reference_return_only' },
  'Only an issue can name a customer or internal use': { code: 'validation_reference_recipient_issue_only' },
  'A return names the sales order or invoice line the goods went out on': { code: 'validation_return_needs_line' },
  'An issue names who the goods go to: a sales order line, a customer, or internal use': { code: 'validation_issue_needs_recipient' },
  'A supplier return names the goods receipt the goods came in on': { code: 'validation_supplier_return_needs_receipt' },
  'Say whether the adjustment is an INCREASE or a DECREASE': { code: 'validation_adjustment_direction' },
  'The quantity must be more than zero': { code: 'validation_quantity_positive' },
  'The residual value cannot be more than the cost': { code: 'validation_residual_above_cost' },
  'Only asset and liability accounts can be current or non-current': { code: 'validation_classification_type' },
  'Pass at least one of balanceSheetClassification, plClassification, cashFlowClassification and ociClassification': { code: 'validation_classification_nothing' },
  'Say why the step does not apply': { code: 'validation_step_note' },
  'dateFrom is after dateTo': { code: 'validation_date_range' },
  'Age bands are up to six increasing day counts, such as 30,60,90': { code: 'validation_age_bands' },
  'A rate is a percentage between 0 and 100': { code: 'validation_rate_percent' },
  'Between -100 and 1000': { code: 'validation_change_percent' },
  'Start from either a budget or a fiscal year': { code: 'validation_budget_source' },
  'Give either the amount to write off or the recoverable amount': { code: 'validation_impairment_amount' },
  'A loss rate is a percentage from 0 to 100': { code: 'validation_loss_rate' },
  'At most 744 hours in a month': { code: 'validation_hours_month' },
};

/**
 * The code and details of a zod issue the web app can put in the user's language: zod's
 * own words by kind, a schema's own message by OWN_MESSAGES (nothing when it is not there).
 */
export function validationCode(code: string, message: string, facts: IssueFacts): { code?: string; details?: RefusalDetails } {
  const own = OWN_MESSAGES[message];
  if (own) return own;
  if (!ZOD_WORDS.test(message)) return {};
  const bound = (value: unknown) => (typeof value === 'number' || typeof value === 'bigint' ? Number(value) : String(value));
  const origin = String(facts.origin ?? '');
  switch (code) {
    case 'invalid_type':
      return { code: /received undefined/.test(message) ? 'validation_required' : 'validation_type' };
    case 'too_small':
      if (origin === 'string') {
        return Number(facts.minimum) === 1 ? { code: 'validation_required' } : { code: 'validation_too_short', details: { minimum: bound(facts.minimum) } };
      }
      if (origin === 'array' || origin === 'set') return { code: 'validation_too_few', details: { minimum: bound(facts.minimum) } };
      if (origin === 'date') return { code: 'validation_too_early', details: { minimum: bound(facts.minimum) } };
      return { code: 'validation_too_low', details: { minimum: bound(facts.minimum) } };
    case 'too_big':
      if (origin === 'string') return { code: 'validation_too_long', details: { maximum: bound(facts.maximum) } };
      if (origin === 'array' || origin === 'set') return { code: 'validation_too_many', details: { maximum: bound(facts.maximum) } };
      if (origin === 'date') return { code: 'validation_too_late', details: { maximum: bound(facts.maximum) } };
      return { code: 'validation_too_high', details: { maximum: bound(facts.maximum) } };
    case 'invalid_format':
      return facts.format === 'email' ? { code: 'validation_email' } : { code: 'validation_format' };
    case 'invalid_value':
      return { code: 'validation_choice' };
    case 'unrecognized_keys':
      return { code: 'validation_unknown_field', details: { names: Array.isArray(facts.keys) ? facts.keys.join(', ') : '' } };
    default:
      return {};
  }
}

/** A validation issue from zod's issue (or the type provider's copy of it). */
export function validationIssue(path: string, code: string, message: string, facts: IssueFacts): ValidationIssue {
  return { path, message, ...validationCode(code, message, facts) };
}

/**
 * Parses part of a request with a zod schema. Unlike schema.parse, a mismatch
 * is the client's error (400 with the issues), not a server error (500).
 * `part` names what was parsed when an issue has no path (e.g. a missing body).
 */
export function parseRequest<S extends z.ZodType>(schema: S, value: unknown, part = 'body'): z.output<S> {
  const result = schema.safeParse(value);
  if (result.success) return result.data;
  throw new RequestValidationError(result.error.issues.map((issue) =>
    validationIssue(issue.path.length > 0 ? issue.path.map(String).join('.') : part, issue.code, issue.message, issue as IssueFacts)));
}

/**
 * A route body that may be left out (Fastify gives null): read as {} (so the schema's defaults
 * apply and its required fields are reported), as `request.body ?? {}` did in the handler.
 */
export const orEmptyBody = (schema: z.ZodType): z.ZodType => z.preprocess((value) => value ?? {}, schema);

/**
 * Postgres could not read some text as a uuid (SQLSTATE 22P02). Stored ids always read, so
 * the text came from the request, most often an id in the path of a route without a params
 * schema: a client's error (400), not a server error. The issue names the path parameter
 * that holds the text, when one does.
 */
export function invalidUuidRefusal(error: unknown, params: unknown): RequestValidationError | undefined {
  if (typeof error !== 'object' || error === null) return undefined;
  const { code, message } = error as { code?: unknown; message?: unknown };
  if (code !== '22P02' || typeof message !== 'string') return undefined;
  const found = /^invalid input syntax for type uuid: "(.*)"$/s.exec(message);
  if (!found) return undefined;
  const values = typeof params === 'object' && params !== null ? Object.entries(params) : [];
  const name = values.find(([, value]) => value === found[1])?.[0] ?? 'id';
  return new RequestValidationError([validationIssue(name, 'invalid_format', 'Invalid UUID', { format: 'guid' })]);
}
