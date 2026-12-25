/**
 * The printable period close checklist, a sign-off sheet for the close file: the period, its state and
 * how many steps are done, then each step with its status, the note, who signed it off and on what day
 * (steps the system checks say so), and lines for who prepared and who approved the close. Worked out
 * from GET periods/:id/checklist; the page (app/periods/checklist) only lays it out.
 */
import { translate, type Locale, type MessageKey } from './i18n';
import type { PrintSeller } from './invoice-print';
import {
  checklistProgress, localToday, periodLabel, stateLabel, stepNote, stepStatusLabel, stepText, type Checklist, type Period, type StepStatus,
} from './periods';

export type ChecklistPrintRow = {
  key: string; number: number; title: string; automatic: boolean; status: StepStatus; statusText: string;
  note: string; by: string; on: string;
};
export type ChecklistDocument = {
  period: string; range: { from: string; to: string } | null; fiscalYear: string; state: string; progress: string; complete: boolean;
  company: { name: string; details: string[] };
  rows: ChecklistPrintRow[];
  signatures: [MessageKey, MessageKey];
};

const present = (value: string | null | undefined): value is string => !!value && value.trim() !== '';

export function checklistDocument(checklist: Checklist, period: Period | null, company: PrintSeller, locale: Locale = 'en'): ChecklistDocument {
  const T = (key: MessageKey, params?: Record<string, string>) => translate(locale, key, params);
  return {
    period: period ? periodLabel(period, locale) : '', range: period ? { from: period.startDate, to: period.endDate } : null,
    fiscalYear: period ? String(period.fiscalYear) : '',
    state: stateLabel(checklist.periodState, locale), progress: checklistProgress(checklist, locale), complete: checklist.complete,
    company: {
      name: company.legalName || company.name,
      details: [present(company.taxId) ? T('print.taxId', { value: company.taxId }) : null,
        present(company.registrationNumber) ? T('print.registration', { value: company.registrationNumber }) : null].filter(present),
    },
    rows: checklist.steps.map((step) => ({
      key: step.code, number: step.number, title: stepText(step, locale).title, automatic: step.kind === 'AUTOMATIC',
      status: step.status, statusText: stepStatusLabel(step.status, locale), note: stepNote(step, locale) ?? '',
      by: step.completedBy ? step.completedBy.name || step.completedBy.email || T('chk.aUser') : '',
      on: step.completedAt ? localToday(new Date(step.completedAt)) : '',
    })),
    signatures: ['valprint.sign.prepared', 'rordprint.approved'],
  };
}

export const checklistPrintHref = (periodId: string) => `/periods/checklist?id=${encodeURIComponent(periodId)}`;
