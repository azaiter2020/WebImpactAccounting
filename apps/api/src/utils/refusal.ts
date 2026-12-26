import { z } from 'zod';

/**
 * A refused request: `error` in English for people and logs, `code` naming the
 * problem, `details` the values in the message. The web app shows `err.<code>`
 * from its catalogue in the user's language with these details, and `error`
 * when it has no entry for the code (apps/web/src/lib/api-error.ts).
 */
export type RefusalDetails = Record<string, string | number>;
export interface Refusal {
  error: string;
  code?: string;
  details?: RefusalDetails;
  /** Some replies carry more for the client (missingRate, currentVersion...). */
  [more: string]: unknown;
}

export function refusal(code: string, error: string, details?: RefusalDetails): Refusal {
  return details ? { error, code, details } : { error, code };
}

/** The refusal an outcome describes: its `error` words, `code` and `details` (either may be missing). */
export function refusalOf(outcome: object): Refusal {
  const o = outcome as { error?: string; code?: string; details?: RefusalDetails };
  return { error: o.error ?? '', ...(o.code ? { code: o.code } : {}), ...(o.details ? { details: o.details } : {}) };
}

/**
 * Response schema for a refusal (a plain `{ error }` still fits). Loose: the serializer
 * would otherwise drop what a refusal carries beyond these (a validation reply's `issues`,
 * `currentVersion`, `missingRate`...; see Refusal).
 */
export const RefusalSchema = z.object({
  error: z.string(),
  code: z.string().optional(),
  details: z.record(z.string(), z.union([z.string(), z.number()])).optional(),
}).loose();
