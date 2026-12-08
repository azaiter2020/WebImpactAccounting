import type { z } from 'zod';

/** A request body, query or path that does not match its schema: answered with 400. */
export class RequestValidationError extends Error {
  readonly statusCode = 400;
  constructor(readonly issues: Array<{ path: string; message: string }>) {
    super(issues.map((i) => `${i.path}: ${i.message}`).join('; '));
    this.name = 'RequestValidationError';
  }
}

/**
 * Parses part of a request with a zod schema. Unlike schema.parse, a mismatch
 * is the client's error (400 with the issues), not a server error (500).
 * `part` names what was parsed when an issue has no path (e.g. a missing body).
 */
export function parseRequest<S extends z.ZodType>(schema: S, value: unknown, part = 'body'): z.output<S> {
  const result = schema.safeParse(value);
  if (result.success) return result.data;
  throw new RequestValidationError(result.error.issues.map((issue) => ({
    path: issue.path.length > 0 ? issue.path.map(String).join('.') : part,
    message: issue.message,
  })));
}
