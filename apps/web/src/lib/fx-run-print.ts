/**
 * The printable FX revaluation working paper for one run: the date and period, the rate basis and the
 * approval reference the run used (recorded with it, not chosen here), each revalued balance by currency
 * (balance in the currency, its carrying amount, the rate, the revalued amount and the difference) with
 * subtotals, the total gain and loss, the drafted journal and who ran it, then lines for who prepared
 * and who reviewed it. Worked out from GET fx-revaluation-runs/:id; the page (app/fx-revaluation/print)
 * only lays it out.
 */
import { amountString, formatAmount, scaledAmount } from './amounts';
import { accountLabel, periodLabel, rateTypeLabel, type Account, type Run } from './fx-revaluation';
import { translate, type Locale, type MessageKey } from './i18n';
import type { PrintSeller } from './invoice-print';
import { describeStatus } from './journals';
import type { Period } from './periods';

export type FxRunRow = { key: string; account: string; balance: string; carrying: string; rate: string; revalued: string; difference: string };
export type FxRunGroup = { currency: string; rows: FxRunRow[]; carrying: string; revalued: string; difference: string };
export type FxRunDocument = {
  date: string; period: string; baseCurrency: string;
  company: { name: string; details: string[] };
  facts: Array<{ label: MessageKey; value: string }>;
  groups: FxRunGroup[]; totalGain: string; totalLoss: string; net: string;
  signatures: [MessageKey, MessageKey];
};

const present = (value: string | null | undefined): value is string => !!value && value.trim() !== '';
/** 89500.00000000 -> 89500, 0.91250000 -> 0.9125. */
const rateText = (rate: string) => (rate.includes('.') ? rate.replace(/\.?0+$/, '') : rate);
const sum = (values: string[]) => formatAmount(amountString(values.reduce((a, v) => a + scaledAmount(v), BigInt(0))));

export function fxRunDocument(
  run: Run, accounts: Account[], period: Period | null, company: PrintSeller, baseCurrency: string, locale: Locale = 'en',
): FxRunDocument {
  const T = (key: MessageKey, params?: Record<string, string>) => translate(locale, key, params);
  const groups = new Map<string, FxRunGroup & { raw: { carrying: string[]; revalued: string[]; difference: string[] } }>();
  for (const l of run.lines) {
    let g = groups.get(l.currency);
    if (!g) {
      g = { currency: l.currency, rows: [], carrying: '', revalued: '', difference: '', raw: { carrying: [], revalued: [], difference: [] } };
      groups.set(l.currency, g);
    }
    g.rows.push({
      key: `${l.accountId}-${l.currency}`,
      // On paper an account the reader cannot see keeps its id: the lines must stay apart and traceable.
      account: accounts.some((a) => a.id === l.accountId) ? accountLabel(accounts, l.accountId, locale) : l.accountId,
      balance: formatAmount(l.balanceTxn), carrying: formatAmount(l.carryingFunc), rate: rateText(l.rate),
      revalued: formatAmount(l.revaluedFunc), difference: formatAmount(l.difference),
    });
    g.raw.carrying.push(l.carryingFunc); g.raw.revalued.push(l.revaluedFunc); g.raw.difference.push(l.difference);
  }
  const basis = [rateTypeLabel(run.rateType, locale), run.rateSource, run.officialRatesOnly ? T('fx.officialOnly') : null].filter(present).join(T('per.sep'));
  const journal = [run.journalNumber, run.journalStatus ? describeStatus(run.journalStatus, locale) : null].filter(present).join(' · ');
  return {
    date: run.revaluationDate, period: period ? periodLabel(period, locale) : '', baseCurrency: baseCurrency.trim(),
    company: {
      name: company.legalName || company.name,
      details: [present(company.taxId) ? T('print.taxId', { value: company.taxId }) : null,
        present(company.registrationNumber) ? T('print.registration', { value: company.registrationNumber }) : null].filter(present),
    },
    facts: [
      { label: 'fx.col.rates', value: basis },
      { label: 'fxprint.approval', value: run.approvalReference },
      { label: 'fx.col.journal', value: journal },
      { label: 'fxprint.ranBy', value: [run.createdByName, run.createdAt.slice(0, 10)].filter(present).join(' · ') },
    ],
    groups: [...groups.values()].map(({ raw, ...g }) => ({ ...g, carrying: sum(raw.carrying), revalued: sum(raw.revalued), difference: sum(raw.difference) })),
    totalGain: formatAmount(run.totalGain), totalLoss: formatAmount(run.totalLoss),
    net: formatAmount(amountString(scaledAmount(run.totalGain) - scaledAmount(run.totalLoss))),
    signatures: ['valprint.sign.prepared', 'valprint.sign.reviewed'],
  };
}

export const fxRunPrintHref = (runId: string) => `/fx-revaluation/print?id=${encodeURIComponent(runId)}`;
