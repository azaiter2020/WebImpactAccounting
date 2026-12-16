import type { z } from 'zod';
import type { Refusal, RefusalDetails } from './refusal.js';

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
 * The code and details of a zod issue the web app can put in the user's language, or
 * nothing when the schema gave its own message (that message is the point).
 */
export function validationCode(code: string, message: string, facts: IssueFacts): { code?: string; details?: RefusalDetails } {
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
