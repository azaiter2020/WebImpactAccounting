/**
 * Recurring journals (API: /api/v1/entities/:entityId/recurring-journals): a manual journal kept
 * as a template with a schedule (every month, quarter or year on a day of the month). On each
 * date a DRAFT journal is made from it, prepared by the template's owner (whoever last saved
 * or resumed it), and goes through approval like any other journal. When one cannot be made,
 * the template pauses with the reason until someone resumes it.
 */
import { readApiError } from './api-error';
import { translate, type Locale, type MessageKey } from './i18n';
import { journalForm, journalRequest, type Journal, type JournalForm, type JournalRequest } from './journals';
import { problemIn, type Problem } from './form-problem';

export const FREQUENCIES = ['MONTHLY', 'QUARTERLY', 'YEARLY'] as const;
export type Frequency = (typeof FREQUENCIES)[number];
export type RecurringStatus = 'ACTIVE' | 'PAUSED' | 'ENDED';

/** A template's journal: the journal request less its date. */
export type JournalTemplate = Omit<JournalRequest, 'accountingDate'>;

export type RecurringError = { error: string; code?: string; details?: Record<string, string | number> };

export type RecurringJournal = {
  id: string;
  code: string;
  name: string;
  frequency: Frequency;
  dayOfMonth: number;
  startDate: string;
  endDate: string | null;
  nextDate: string | null;
  status: RecurringStatus;
  lastError: RecurringError | null;
  owner: { id: string; name: string };
  version: number;
  template: JournalTemplate;
  amount: string;
  upcoming: string[];
  updatedAt: string;
};

export type Occurrence = {
  id: string;
  date: string;
  outcome: 'CREATED' | 'FAILED';
  error: RecurringError | null;
  journal: { id: string; number: string; status: string } | null;
  madeBy: { id: string; name: string };
  createdAt: string;
};

export type RecurringDetail = RecurringJournal & { occurrences: Occurrence[] };

type Fetch = typeof fetch;
const headers = (token: string, json = false): Record<string, string> => ({
  ...(json ? { 'Content-Type': 'application/json' } : {}), ...(token ? { Authorization: `Bearer ${token}` } : {}),
});
const base = (entityId: string) => `/api/v1/entities/${encodeURIComponent(entityId)}/recurring-journals`;

async function send<T>(fetcher: Fetch, url: string, init: NonNullable<Parameters<Fetch>[1]>, fallback: string): Promise<T> {
  const response = await fetcher(url, { cache: 'no-store', ...init });
  if (!response.ok) throw await readApiError(response, fallback);
  return response.json() as Promise<T>;
}

export const listRecurring = async (token: string, entityId: string, fetcher: Fetch = fetch) =>
  (await send<{ recurringJournals: RecurringJournal[] }>(fetcher, base(entityId), { headers: headers(token) }, 'Unable to load the recurring journals')).recurringJournals;

export const getRecurring = (token: string, entityId: string, id: string, fetcher: Fetch = fetch) =>
  send<RecurringDetail>(fetcher, `${base(entityId)}/${encodeURIComponent(id)}`, { headers: headers(token) }, 'Unable to load the recurring journal');

export type RecurringCreate = {
  code: string; name: string; frequency: Frequency; dayOfMonth: number; startDate: string; endDate: string | null; template: JournalTemplate;
};

export const createRecurring = (token: string, entityId: string, body: RecurringCreate, fetcher: Fetch = fetch) =>
  send<RecurringDetail>(fetcher, base(entityId), { method: 'POST', headers: headers(token, true), body: JSON.stringify(body) }, 'Unable to save the recurring journal');

export type RecurringChanges = Partial<{
  name: string; frequency: Frequency; dayOfMonth: number; nextDate: string; endDate: string | null; template: JournalTemplate;
}>;

export const updateRecurring = (token: string, entityId: string, t: Pick<RecurringJournal, 'id' | 'version'>, changes: RecurringChanges, fetcher: Fetch = fetch) =>
  send<RecurringDetail>(fetcher, `${base(entityId)}/${encodeURIComponent(t.id)}`, {
    method: 'PATCH', headers: headers(token, true), body: JSON.stringify({ ...changes, expectedVersion: t.version }),
  }, 'Unable to save the recurring journal');

export type RecurringStep = 'pause' | 'resume' | 'run';

export const recurringStep = (
  token: string, entityId: string, t: Pick<RecurringJournal, 'id' | 'version'>, step: RecurringStep, extra: { nextDate?: string } = {}, fetcher: Fetch = fetch,
) => send<RecurringDetail>(fetcher, `${base(entityId)}/${encodeURIComponent(t.id)}/${step}`, {
  method: 'POST', headers: headers(token, true), body: JSON.stringify({ expectedVersion: t.version, ...extra }),
}, 'Unable to change the recurring journal');

/** What the user may do with a template now. */
export function recurringActions(t: Pick<RecurringJournal, 'status'>, mayManage: boolean): RecurringStep[] {
  if (!mayManage) return [];
  if (t.status === 'ACTIVE') return ['run', 'pause'];
  if (t.status === 'PAUSED') return ['resume'];
  return [];
}

// ---------- The form ----------

/** The schedule part of the form; the journal part is a JournalForm whose date is the first (or next) date. */
export type ScheduleForm = { code: string; name: string; frequency: Frequency; dayOfMonth: string; endDate: string };

export const newScheduleForm = (today: string): ScheduleForm => ({
  code: '', name: '', frequency: 'MONTHLY', dayOfMonth: String(Number(today.slice(8, 10))), endDate: '',
});

export const scheduleForm = (t: RecurringJournal): ScheduleForm => ({
  code: t.code, name: t.name, frequency: t.frequency, dayOfMonth: String(t.dayOfMonth), endDate: t.endDate ?? '',
});

/** The template as the journal form shows it, dated its next date (or start). */
export function templateForm(t: RecurringJournal, functionalCurrency: string): JournalForm {
  const pseudo = {
    accountingDate: t.nextDate ?? t.startDate,
    description: t.template.description,
    transactionCurrency: t.template.transactionCurrency,
    exchangeRate: String(t.template.exchangeRate),
    functionalCurrency,
    lines: t.template.lines.map((l) => ({
      accountId: l.accountId,
      debitTxn: l.debitTxn ?? null, creditTxn: l.creditTxn ?? null,
      debitFunc: l.debitFunc ?? null, creditFunc: l.creditFunc ?? null,
      currency: l.currency, exchangeRate: String(l.exchangeRate), description: l.description,
      branchId: l.branchId ?? null, departmentId: l.departmentId ?? null, costCenterId: l.costCenterId ?? null, profitCenterId: l.profitCenterId ?? null, projectId: l.projectId ?? null,
      customerId: l.customerId ?? null, supplierId: l.supplierId ?? null,
    })),
  } as unknown as Journal;
  return journalForm(pseudo);
}

/** The template a form saves (the journal request less its date). */
export function templateRequest(form: JournalForm, functionalCurrency: string): JournalTemplate {
  const { accountingDate: _date, ...template } = journalRequest(form, functionalCurrency);
  return template;
}

/** What stops the schedule being saved, or null. */
export function scheduleProblem(s: ScheduleForm, firstDate: string, isNew: boolean, locale: Locale = 'en'): Problem | null {
  const T = (key: MessageKey) => translate(locale, key);
  if (isNew && s.code.trim() && !/^[A-Za-z0-9][A-Za-z0-9._-]{0,49}$/.test(s.code.trim())) return problemIn('code', T('rj.problem.code'));
  if (!s.name.trim()) return problemIn('name', T('rj.problem.name'));
  const day = Number(s.dayOfMonth);
  if (!Number.isInteger(day) || day < 1 || day > 31) return problemIn('day', T('rj.problem.day'));
  if (s.endDate && !/^\d{4}-\d{2}-\d{2}$/.test(s.endDate)) return problemIn('end', T('rj.problem.endDate'));
  if (s.endDate && s.endDate < firstDate) return problemIn('end', T('rj.problem.endBeforeStart'));
  return null;
}

/** "Every month on the 31st (or the month's last day)". */
export function describeSchedule(t: Pick<RecurringJournal, 'frequency' | 'dayOfMonth'>, locale: Locale = 'en'): string {
  const every = translate(locale, `rj.freq.${t.frequency}` as MessageKey);
  return translate(locale, t.dayOfMonth >= 29 ? 'rj.scheduleLate' : 'rj.schedule', { every, day: t.dayOfMonth });
}
