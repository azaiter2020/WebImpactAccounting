/**
 * The printable prepayment or deferred income schedule: one schedule as a working paper to file with
 * the month-end, with its accounts, amount and months, who prepared and approved it, and every month
 * with the amount released, the running total released, what is left on the balance sheet and the
 * journal that posted it. A schedule not running (awaiting approval or cancelled) carries a stamp.
 * Worked out from GET amortization-schedules/:id; the page (app/journals/prepayments/print) lays it out.
 */
import { amountString, formatAmount, scaledAmount } from './amounts';
import type { ScheduleDetail } from './amortization';
import { translate, type Locale, type MessageKey } from './i18n';
import type { PrintSeller } from './invoice-print';

export type AmortizationDocument = {
  code: string; description: string; currency: string;
  title: MessageKey; kind: MessageKey; status: MessageKey;
  company: { name: string; details: string[] };
  balanceLabel: MessageKey; balanceAccount: string; plLabel: MessageKey; plAccount: string;
  amount: string; months: number; from: string; to: string; released: string; remaining: string;
  prepared: string; approved: string; cancelled: string;
  rows: Array<{ instalment: number; date: string; amount: string; cumulative: string; left: string; journal: string; posted: boolean }>;
  total: string;
  stamp: MessageKey | null;
  signatures: [MessageKey, MessageKey];
};

const present = (value: string | null | undefined): value is string => !!value && value.trim() !== '';
const day = (value: string | null | undefined) => (value ? value.slice(0, 10) : '');
const account = (a: { code: string; name: string }) => `${a.code} ${a.name}`.trim();

export function amortizationDocument(s: ScheduleDetail, company: PrintSeller, currency: string, locale: Locale = 'en'): AmortizationDocument {
  const T = (key: MessageKey, params?: Record<string, string>) => translate(locale, key, params);
  const amount = scaledAmount(s.amount);
  let cumulative = BigInt(0);
  const rows = s.plan.map((m) => {
    cumulative += scaledAmount(m.amount);
    return {
      instalment: m.instalment, date: m.date, amount: formatAmount(m.amount), cumulative: formatAmount(amountString(cumulative)),
      left: formatAmount(amountString(amount - cumulative)), journal: m.journal?.number ?? '', posted: m.journal !== null,
    };
  });
  return {
    code: s.code, description: s.description, currency: currency.trim(),
    title: s.kind === 'PREPAID_EXPENSE' ? 'amzprint.titlePrepaid' : 'amzprint.titleDeferred',
    kind: `amz.kind.${s.kind}`, status: `amz.status.${s.status}`,
    company: {
      name: company.legalName || company.name,
      details: [present(company.taxId) ? T('print.taxId', { value: company.taxId }) : null,
        present(company.registrationNumber) ? T('print.registration', { value: company.registrationNumber }) : null].filter(present),
    },
    balanceLabel: `amz.balanceAccount.${s.kind}`, balanceAccount: account(s.balanceAccount),
    plLabel: `amz.plAccount.${s.kind}`, plAccount: account(s.plAccount),
    amount: formatAmount(s.amount), months: s.months, from: s.startMonth.slice(0, 7), to: s.endMonth.slice(0, 7),
    released: formatAmount(s.released), remaining: formatAmount(s.remaining),
    prepared: [s.createdBy?.name, day(s.createdAt)].filter(present).join(' · '),
    approved: s.approvedBy ? [s.approvedBy.name, day(s.approvedAt)].filter(present).join(' · ') : '',
    cancelled: s.cancelledBy ? [s.cancelledBy.name, day(s.cancelledAt), s.cancelReason ?? ''].filter(present).join(' · ') : '',
    rows, total: formatAmount(amountString(cumulative)),
    stamp: s.status === 'DRAFT' || s.status === 'CANCELLED' ? `amz.status.${s.status}` : null,
    signatures: ['valprint.sign.prepared', 'valprint.sign.reviewed'],
  };
}

export const amortizationPrintHref = (id: string) => `/journals/prepayments/print?id=${encodeURIComponent(id)}`;
