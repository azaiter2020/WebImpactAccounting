/**
 * Errors from the API in the user's language.
 *
 * The API answers a refused request with `{ error, code?, details? }` (api utils/refusal.ts):
 * `error` is English, `code` names the problem, `details` are the values in it. A
 * screen shows `err.<code>` from the catalogue when there is one, with the details as
 * its variables (a period state or journal status in the user's language too), and
 * the API's own words otherwise.
 */
import { MESSAGES, type MessageKey, type Translate } from './i18n';

export class ApiError extends Error {
  constructor(message: string, readonly code?: string, readonly details: Record<string, string | number> = {}) {
    super(message);
    this.name = 'ApiError';
  }
}

/** The ApiError a refusal body (already read) describes, with `message` as its words. */
export function apiErrorOf(body: { code?: unknown; details?: unknown } | null | undefined, message: string): ApiError {
  const details: Record<string, string | number> = {};
  const given = body?.details && typeof body.details === 'object' ? body.details : {};
  for (const [key, value] of Object.entries(given)) {
    if (typeof value === 'string' || typeof value === 'number') details[key] = value;
  }
  return new ApiError(message, typeof body?.code === 'string' ? body.code : undefined, details);
}

/** The ApiError in a failed response; `fallback` when the body says nothing usable. */
export async function readApiError(response: Response, fallback: string): Promise<ApiError> {
  try {
    const body = await response.json();
    const message = body?.issues?.[0]?.message ?? body?.error;
    if (typeof message === 'string') return apiErrorOf(body, message);
  } catch {
    // Not JSON: use the fallback.
  }
  return new ApiError(fallback);
}

export const hasMessage = (key: string): key is MessageKey => Object.prototype.hasOwnProperty.call(MESSAGES.en, key);

/** Details whose values have labels of their own: detail name to catalogue prefix. */
const LABELLED_DETAILS: Record<string, string> = {
  state: 'state.', journalStatus: 'jstatus.', fromStatus: 'jstatus.', toStatus: 'jstatus.', record: 'rec.',
  documentStatus: 'arap.status.', controlKind: 'ctl.', setupAccount: 'invacct.', needed: 'acctkind.',
  role: 'acctrole.', capacity: 'cap.', reopenStatus: 'reostatus.', side: 'fxside.', module: 'mod.', requiredModule: 'mod.',
};

/** Details that are a comma-separated list of names, each shown with its own label (a permission by what it allows). */
const LISTED_DETAILS: Record<string, string> = { permissions: 'perm.' };

/** What to show for an error caught on a screen. */
export function errorText(e: unknown, t: Translate, fallback: string): string {
  if (e instanceof ApiError && e.code) {
    const key = `err.${e.code}`;
    if (hasMessage(key)) {
      const vars: Record<string, string | number> = { ...e.details };
      for (const [name, prefix] of Object.entries(LABELLED_DETAILS)) {
        const label = `${prefix}${vars[name]}`;
        if (vars[name] !== undefined && hasMessage(label)) vars[name] = t(label);
      }
      for (const [name, prefix] of Object.entries(LISTED_DETAILS)) {
        if (typeof vars[name] !== 'string') continue;
        vars[name] = String(vars[name]).split(/,\s*/)
          .map((item) => { const label = prefix + item; return hasMessage(label) ? t(label) : item; }).join(t('per.sep'));
      }
      return t(key, vars);
    }
  }
  return e instanceof Error && e.message ? e.message : fallback;
}
