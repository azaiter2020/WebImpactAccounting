/**
 * Scheduled reports (API: /api/v1/reports/definitions, /reports/schedules,
 * /reports/runs). A schedule runs a financial statement (or the key ratios) of a company on a
 * cron timetable, as the person who set it up, and emails its recipients
 * (members who may read reports) that it is ready.
 *
 * The screen offers daily, weekly and monthly times; any other cron
 * expression (set through the API) is shown as it is and kept unless changed.
 */
import { readApiError } from './api-error';
import type { Locale } from './i18n';

type Fetch = typeof fetch;

/** What the screen schedules: the four statements and the key ratios (a KPI report). */
export const STATEMENTS = ['balance-sheet', 'profit-and-loss', 'cash-flow', 'changes-in-equity', 'kpis'] as const;
export type Statement = (typeof STATEMENTS)[number];

export type ReportDefinition = {
  id: string; code: string; name: string; reportType: string; legalEntityId: string | null;
  layout: Record<string, unknown>; isActive: boolean;
};
export type Schedule = {
  id: string; reportDefinitionId: string; name: string; cronExpression: string; timezone: string;
  parameters: Record<string, unknown>; recipients: string[]; isActive: boolean;
  /** Each run's email carries the figures as a CSV file. */
  attachCsv?: boolean;
  lastRunAt: string | null; nextRunAt: string | null; lastError: string | null; createdBy: string;
  /** Why it stopped itself, to word in the reader's language (schedules stopped before 2026-12-22 have none). */
  lastErrorCode?: string | null; lastErrorDetails?: Record<string, unknown> | null;
};
export type ReportRun = {
  id: string; reportDefinitionId: string; scheduleId: string | null; status: 'QUEUED' | 'PROCESSING' | 'COMPLETED' | 'FAILED';
  errorMessage: string | null; createdAt: string; completedAt: string | null;
  /** A failure's code and facts, to word it in the reader's language (runs from before 2026-12-22 have none). */
  errorCode?: string | null; errorDetails?: Record<string, unknown> | null;
};

/** When a schedule runs, as the screen offers it. Hours and minutes in the schedule's time zone. */
export type Timing =
  | { every: 'day'; hour: number; minute: number }
  | { every: 'week'; weekday: number; hour: number; minute: number }
  | { every: 'month'; day: number; hour: number; minute: number };

/** The cron expression for a timing. */
export function cronFor(timing: Timing): string {
  const at = `${timing.minute} ${timing.hour}`;
  if (timing.every === 'day') return `${at} * * *`;
  if (timing.every === 'week') return `${at} * * ${timing.weekday}`;
  return `${at} ${timing.day} * *`;
}

const num = (text: string, min: number, max: number) => (/^\d+$/.test(text) && Number(text) >= min && Number(text) <= max ? Number(text) : null);

/** The timing a cron expression stands for, or null when the screen has no words for it. */
export function timingOf(cron: string): Timing | null {
  const parts = cron.trim().split(/\s+/);
  if (parts.length !== 5) return null;
  const [m, h, dom, mon, dow] = parts as [string, string, string, string, string];
  const minute = num(m, 0, 59);
  const hour = num(h, 0, 23);
  if (minute === null || hour === null || mon !== '*') return null;
  if (dom === '*' && dow === '*') return { every: 'day', hour, minute };
  const weekday = dom === '*' ? num(dow, 0, 6) : null;
  if (weekday !== null) return { every: 'week', weekday, hour, minute };
  const day = dow === '*' ? num(dom, 1, 31) : null;
  if (day !== null) return { every: 'month', day, hour, minute };
  return null;
}

const WEEKDAYS: Record<Locale, string[]> = {
  en: ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'],
  ar: ['الأحد', 'الاثنين', 'الثلاثاء', 'الأربعاء', 'الخميس', 'الجمعة', 'السبت'],
};
export const weekdayName = (day: number, locale: Locale = 'en') => WEEKDAYS[locale][day] ?? String(day);

const clock = (t: { hour: number; minute: number }) => `${String(t.hour).padStart(2, '0')}:${String(t.minute).padStart(2, '0')}`;

/** "Every day at 07:00", "كل يوم اثنين الساعة 07:00"…; the cron expression itself when it is something else. */
export function describeTiming(cron: string, locale: Locale = 'en'): string {
  const t = timingOf(cron);
  if (!t) return cron;
  if (locale === 'ar') {
    if (t.every === 'day') return `كل يوم الساعة ${clock(t)}`;
    if (t.every === 'week') return `كل يوم ${weekdayName(t.weekday, 'ar')} الساعة ${clock(t)}`;
    return `في اليوم ${t.day} من كل شهر الساعة ${clock(t)}`;
  }
  if (t.every === 'day') return `Every day at ${clock(t)}`;
  if (t.every === 'week') return `Every ${weekdayName(t.weekday)} at ${clock(t)}`;
  return `On day ${t.day} of every month at ${clock(t)}`;
}

/** Recipient addresses typed in a box: split on commas, semicolons, spaces or lines; each once. */
export function parseRecipients(text: string): string[] {
  return [...new Set(text.split(/[\s,;]+/).map((e) => e.trim().toLowerCase()).filter(Boolean))];
}

/** The statement a definition runs, when it is one of the four, or 'kpis' for all the key ratios. */
export function definitionStatement(d: Pick<ReportDefinition, 'reportType' | 'layout'>): Statement | null {
  if (d.reportType === 'KPI') return d.layout['kpis'] === undefined ? 'kpis' : null;
  const statement = d.reportType === 'STATEMENT' ? d.layout['statement'] : null;
  return (STATEMENTS as readonly unknown[]).includes(statement) ? (statement as Statement) : null;
}

/** The code of the definition the screen makes for a company's statement (codes are at most 50 characters). */
export const definitionCode = (statement: Statement, entityId: string) => `SCHED-${statement.toUpperCase()}-${entityId.slice(0, 8)}`;

// --- API ---

const headers = (token: string, json = false): Record<string, string> =>
  ({ ...(json ? { 'Content-Type': 'application/json' } : {}), Authorization: `Bearer ${token}` });

const failure = (response: Response, fallback: string): Promise<Error> => readApiError(response, fallback);

async function send<T>(fetcher: Fetch, url: string, token: string, fallback: string, method = 'GET', body?: unknown): Promise<T> {
  const response = await fetcher(url, {
    method, headers: headers(token, body !== undefined), cache: 'no-store',
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
  if (!response.ok) throw await failure(response, fallback);
  return response.json();
}

export const listSchedules = async (token: string, fetcher: Fetch = fetch) =>
  (await send<{ schedules: Schedule[] }>(fetcher, '/api/v1/reports/schedules', token, 'Unable to load the scheduled reports')).schedules;

export const listDefinitions = async (token: string, fetcher: Fetch = fetch) =>
  (await send<{ definitions: ReportDefinition[] }>(fetcher, '/api/v1/reports/definitions', token, 'Unable to load the reports')).definitions;

export const listRuns = async (token: string, fetcher: Fetch = fetch) =>
  (await send<{ runs: ReportRun[] }>(fetcher, '/api/v1/reports/runs?limit=100', token, 'Unable to load the report runs')).runs;

/**
 * The company's report definition for a statement: the active one already
 * there, else a new one (name given in the company's words).
 */
export async function definitionFor(
  token: string, entityId: string, statement: Statement, name: string, existing: ReportDefinition[], fetcher: Fetch = fetch
): Promise<string> {
  const found = existing.find((d) => d.isActive && d.legalEntityId === entityId && definitionStatement(d) === statement);
  if (found) return found.id;
  const made = await send<{ id: string }>(fetcher, '/api/v1/reports/definitions', token, 'Unable to set up the report', 'POST', {
    code: definitionCode(statement, entityId), name, legalEntityId: entityId,
    ...(statement === 'kpis' ? { reportType: 'KPI', layout: {} } : { reportType: 'STATEMENT', layout: { statement } }),
  });
  return made.id;
}

export type ScheduleInput = { name: string; cronExpression: string; timezone: string; recipients: string[]; attachCsv: boolean };

export const createSchedule = (token: string, reportDefinitionId: string, input: ScheduleInput, fetcher: Fetch = fetch) =>
  send<Schedule>(fetcher, '/api/v1/reports/schedules', token, 'Unable to schedule the report', 'POST', { reportDefinitionId, ...input });

export const updateSchedule = (token: string, id: string, change: Partial<ScheduleInput> & { isActive?: boolean }, fetcher: Fetch = fetch) =>
  send<Schedule>(fetcher, `/api/v1/reports/schedules/${encodeURIComponent(id)}`, token, 'Unable to change the scheduled report', 'PATCH', change);

/** The time zone this browser is in, for a new schedule (Asia/Beirut when it can't tell). */
export function browserTimeZone(): string {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || 'Asia/Beirut';
  } catch {
    return 'Asia/Beirut';
  }
}
