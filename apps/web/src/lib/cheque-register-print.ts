/**
 * The printable cheque register: the cheques received from customers (or issued to suppliers) dated
 * in a window, by cheque date, each with its number, bank, party, receipt (payment), amount, the account
 * holding it and where it stands (bounced or cancelled, cleared at the bank, paid in, post-dated, due),
 * the totals per currency with what is still outstanding, and lines for who prepared and who checked
 * it (against the cheques in hand, say). Worked out from GET cheques/:kind; the page
 * (app/cash/cheques) only lays it out.
 */
import { amountString, formatAmount, scaledAmount } from './amounts';
import { chequeDue, chequeOutstanding, type ChequeKind, type ChequeRegister } from './cheques';
import { translate, type Locale, type MessageKey } from './i18n';
import type { PrintSeller } from './invoice-print';

export type ChequePrintRow = {
  key: string; due: string; number: string; bank: string; party: string; document: string; documentDate: string;
  amount: string; currency: string; account: string; status: string; settled: boolean;
};
export type ChequeRegisterDocument = {
  kind: ChequeKind; from: string; to: string; outstandingOnly: boolean;
  company: { name: string; details: string[] };
  rows: ChequePrintRow[];
  totals: Array<{ currency: string; count: number; amount: string; outstandingCount: number; outstanding: string }>;
  signatures: [MessageKey, MessageKey];
};

const present = (value: string | null | undefined): value is string => !!value && value.trim() !== '';

export function chequeRegisterDocument(
  register: ChequeRegister, outstandingOnly: boolean, today: string, company: PrintSeller, locale: Locale = 'en',
): ChequeRegisterDocument {
  const T = (key: MessageKey, params?: Record<string, string>) => translate(locale, key, params);
  const received = register.kind === 'received';
  const cheques = register.cheques.filter((c) => !outstandingOnly || chequeOutstanding(c));
  const totals = new Map<string, { count: number; amount: bigint; outstandingCount: number; outstanding: bigint }>();
  for (const c of cheques) {
    if (c.bouncedOn) continue;
    const x = totals.get(c.currency) ?? { count: 0, amount: BigInt(0), outstandingCount: 0, outstanding: BigInt(0) };
    x.count += 1; x.amount += scaledAmount(c.amount);
    if (chequeOutstanding(c)) { x.outstandingCount += 1; x.outstanding += scaledAmount(c.amount); }
    totals.set(c.currency, x);
  }
  const status = (c: (typeof cheques)[number]) => {
    if (c.bouncedOn) return T(received ? 'chq.bouncedOn' : 'chq.voidedOn', { date: c.bouncedOn });
    if (c.clearedOn) return T('chq.clearedOn', { date: c.clearedOn });
    if (c.deposit) return T('chqprint.paidIn', { number: c.deposit.number, date: c.deposit.date });
    if (c.postDated && !chequeDue(c, today)) return T('chq.postDated');
    return T('chqprint.outstanding');
  };
  return {
    kind: register.kind, from: register.from, to: register.to, outstandingOnly,
    company: {
      name: company.legalName || company.name,
      details: [present(company.taxId) ? T('print.taxId', { value: company.taxId }) : null,
        present(company.registrationNumber) ? T('print.registration', { value: company.registrationNumber }) : null].filter(present),
    },
    rows: cheques.map((c) => ({
      key: c.documentId, due: c.dueDate, number: c.chequeNumber, bank: c.bank ?? '',
      party: `${c.party.code} ${locale === 'ar' && present(c.party.nameAr) ? c.party.nameAr : c.party.name}`,
      document: c.documentNumber, documentDate: c.documentDate, amount: formatAmount(c.amount), currency: c.currency,
      account: c.cashAccount ? `${c.cashAccount.code} ${c.cashAccount.name}` : '', status: status(c), settled: !chequeOutstanding(c),
    })),
    totals: [...totals.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([currency, x]) => ({
      currency, count: x.count, amount: formatAmount(amountString(x.amount)), outstandingCount: x.outstandingCount, outstanding: formatAmount(amountString(x.outstanding)),
    })),
    signatures: ['valprint.sign.prepared', 'chqprint.checked'],
  };
}

export const chequeRegisterHref = (kind: ChequeKind, from: string, to: string, outstandingOnly: boolean) =>
  `/cash/cheques?kind=${kind}&from=${encodeURIComponent(from)}&to=${encodeURIComponent(to)}${outstandingOnly ? '&outstanding=1' : ''}`;
