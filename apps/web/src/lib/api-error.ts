/**
 * Errors from the API in the user's language.
 *
 * The API answers a refused request with `{ error, code?, ...details }`: `error` is
 * English, `code` names the problem. A screen shows `err.<code>` from the catalogue
 * when there is one (with the reply's other string and number fields as its
 * variables), and the API's own words otherwise.
 */
import { MESSAGES, type MessageKey, type Translate } from './i18n';

export class ApiError extends Error {
  constructor(message: string, readonly code?: string, readonly details: Record<string, string | number> = {}) {
    super(message);
    this.name = 'ApiError';
  }
}

/** The ApiError in a failed response; `fallback` when the body says nothing usable. */
export async function readApiError(response: Response, fallback: string): Promise<ApiError> {
  try {
    const body = await response.json();
    const message = body?.issues?.[0]?.message ?? body?.error;
    if (typeof message === 'string') {
      const details: Record<string, string | number> = {};
      for (const [key, value] of Object.entries(body ?? {})) {
        if (key !== 'error' && key !== 'code' && (typeof value === 'string' || typeof value === 'number')) details[key] = value;
      }
      return new ApiError(message, typeof body?.code === 'string' ? body.code : undefined, details);
    }
  } catch {
    // Not JSON: use the fallback.
  }
  return new ApiError(fallback);
}

export const hasMessage = (key: string): key is MessageKey => Object.prototype.hasOwnProperty.call(MESSAGES.en, key);

/** What to show for an error caught on a screen. */
export function errorText(e: unknown, t: Translate, fallback: string): string {
  if (e instanceof ApiError && e.code) {
    const key = `err.${e.code}`;
    if (hasMessage(key)) return t(key, e.details);
  }
  return e instanceof Error && e.message ? e.message : fallback;
}
