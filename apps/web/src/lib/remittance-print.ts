/**
 * The printable payroll remittance voucher: deductions held back from pay (income tax, the employees'
 * social security) or employer contributions paid over to the authorities, with the amount in words, the
 * payable it settles, the account it was paid from, the reference, the journal and who recorded it, and
 * lines for who prepared and who approved it. Amounts are in the company's currency. Worked out from
 * GET payroll-remittances; the page (app/phase4/remittance) only lays it out.
 */
import { amountInWords } from './amount-words';
import { formatAmount } from './amounts';
import { translate, type Locale, type MessageKey } from './i18n';
import type { PrintSeller } from './invoice-print';
import type { Remittance } from './payroll';

export type RemittanceDocument = {
  number: string; date: string; kind: MessageKey; currency: string;
  company: { name: string; details: string[] };
  amount: string; inWords: string | null;
  facts: Array<{ label: MessageKey; value: string }>;
  signatures: [MessageKey, MessageKey];
};

const present = (value: string | null | undefined): value is string => !!value && value.trim() !== '';

export function remittanceDocument(r: Remittance, company: PrintSeller, currency: string, locale: Locale = 'en'): RemittanceDocument {
  const T = (key: MessageKey, params?: Record<string, string>) => translate(locale, key, params);
  const account = (code?: string, name?: string, nameAr?: string | null) =>
    [code, locale === 'ar' && present(nameAr) ? nameAr : name].filter(present).join(' ');
  const facts: RemittanceDocument['facts'] = [
    { label: 'rm.kind', value: T(`rm.kind.${r.kind}`) },
    { label: 'rmprint.settles', value: account(r.liability_account_code, r.liability_account_name, r.liability_account_name_ar) },
    { label: 'pay.pay.from', value: account(r.paid_from_account_code, r.paid_from_account_name, r.paid_from_account_name_ar) },
    { label: 'rm.reference', value: r.reference ?? '' },
    { label: 'cash.col.journal', value: r.journal_number },
    { label: 'rmprint.recordedBy', value: [r.created_by_name, r.created_at?.slice(0, 10)].filter(present).join(' · ') },
  ];
  return {
    number: r.journal_number, date: r.payment_date, kind: `rm.kind.${r.kind}`, currency: currency.trim(),
    company: {
      name: company.legalName || company.name,
      details: [present(company.taxId) ? T('print.taxId', { value: company.taxId }) : null,
        present(company.registrationNumber) ? T('print.registration', { value: company.registrationNumber }) : null].filter(present),
    },
    amount: formatAmount(r.amount), inWords: currency.trim() ? amountInWords(r.amount, currency.trim(), locale) : null,
    facts: facts.filter((f) => present(f.value)),
    signatures: ['ec.preparedBy', 'ec.approvedBy'],
  };
}

export const remittancePrintHref = (id: string) => `/phase4/remittance?id=${encodeURIComponent(id)}`;
