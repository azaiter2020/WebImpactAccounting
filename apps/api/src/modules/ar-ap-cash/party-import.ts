/**
 * Customers or suppliers from a CSV file: a header naming the columns (English or Arabic), then one
 * party per row. Reading the file is here (pure); the route in parties.ts checks the codes,
 * currencies and accounts against the company and adds them all or none.
 */
import { ibanProblem, isValidSwift, normalizeIban, normalizeSwift } from '@impact-erp/domain/bank-account';
import { plainNumber as number, readCsvTable } from '../../utils/csv-table.js';

export type PartyKind = 'customer' | 'supplier';

const COMMON = ['code', 'name', 'name_ar', 'tax_id', 'email', 'phone', 'currency', 'payment_terms', 'account'] as const;
export const PARTY_CSV_COLUMNS = {
  customer: [...COMMON, 'credit_limit'],
  supplier: [...COMMON, 'withholding_tax_rate', 'bank_name', 'bank_account_name', 'bank_account_number', 'iban', 'swift_bic'],
} as const;

const ALIASES: Record<string, string> = {
  'الرمز': 'code', 'الاسم': 'name', 'name_en': 'name', 'الاسم_بالعربية': 'name_ar', 'arabic_name': 'name_ar',
  'الرقم_الضريبي': 'tax_id', 'vat_number': 'tax_id', 'البريد': 'email', 'البريد_الإلكتروني': 'email', 'الهاتف': 'phone',
  'العملة': 'currency', 'مدة_الدفع': 'payment_terms', 'payment_term_days': 'payment_terms', 'الحساب': 'account', 'account_code': 'account',
  'حد_الائتمان': 'credit_limit', 'نسبة_الاقتطاع': 'withholding_tax_rate',
  'المصرف': 'bank_name', 'bank': 'bank_name', 'صاحب_الحساب': 'bank_account_name', 'account_holder': 'bank_account_name',
  'رقم_الحساب': 'bank_account_number', 'account_number': 'bank_account_number', 'swift': 'swift_bic', 'bic': 'swift_bic', 'السويفت': 'swift_bic',
};

export const MAX_PARTY_ROWS = 5000;

export type PartyRow = {
  line: number; code: string; name: string; nameAr: string | null; taxId: string | null; email: string | null; phone: string | null;
  currency: string | null; paymentTermDays: number; account: string | null; creditLimit: string; withholdingTaxRate: string;
  /** Suppliers: where they are paid (IBAN and SWIFT upper case without spaces); null when not given. */
  bank: { bankName: string | null; bankAccountName: string | null; bankAccountNumber: string | null; iban: string | null; swiftBic: string | null } | null;
};

/** A row that can't be taken: its line in the file (1 = the header), its code, and why (code + details, for any language). */
export type PartyProblem = { line: number; party: string; code: string; message: string; details?: Record<string, string | number> };

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const LIMITS: Record<string, number> = { name: 255, name_ar: 255, tax_id: 100, phone: 50, code: 50, bank_name: 255, bank_account_name: 255, bank_account_number: 50 };

export function partiesFromCsv(kind: PartyKind, text: string): { rows: PartyRow[]; problems: PartyProblem[] } {
  const columns = PARTY_CSV_COLUMNS[kind] as readonly string[];
  const table = readCsvTable(text, { prefix: 'party_import', columns, required: ['code', 'name'], aliases: ALIASES, maxRows: MAX_PARTY_ROWS });
  const problems: PartyProblem[] = table.problems.map((p) => ({ ...p, party: '' }));
  const fail = (line: number, party: string, code: string, message: string, details?: Record<string, string | number>) => {
    problems.push({ line, party, code, message, ...(details ? { details } : {}) });
  };
  const rows: PartyRow[] = [];
  const seen = new Map<string, number>();
  table.rows.forEach(({ line, get }) => {
    const code = get('code');
    for (const column of ['code', 'name']) {
      if (!get(column)) return fail(line, code, 'party_import_required', `${column} is empty`, { column });
    }
    for (const [column, max] of Object.entries(LIMITS)) {
      if (get(column).length > max) return fail(line, code, 'party_import_too_long', `${column} is longer than ${max} characters`, { column, max });
    }
    const earlier = seen.get(code.toLowerCase());
    if (earlier) return fail(line, code, 'party_import_repeated', `Code ${code} is also on line ${earlier}`, { other: earlier });
    seen.set(code.toLowerCase(), line);
    const email = get('email');
    if (email && !EMAIL.test(email)) return fail(line, code, 'party_import_email', `"${email}" is not an email address`, { value: email });
    const currency = get('currency').toUpperCase();
    if (currency && !/^[A-Z]{3}$/.test(currency)) return fail(line, code, 'party_import_currency', `"${get('currency')}" is not a currency code`, { value: get('currency') });
    const terms = number(get('payment_terms'));
    if (terms && (!/^\d+$/.test(terms) || Number(terms) > 3650)) {
      return fail(line, code, 'party_import_terms', `Payment terms "${get('payment_terms')}" are not a number of days (0 to 3650)`, { value: get('payment_terms') });
    }
    const credit = number(get('credit_limit')) || '0';
    if (!/^\d+(\.\d{1,4})?$/.test(credit)) return fail(line, code, 'party_import_amount', `Credit limit "${get('credit_limit')}" is not an amount`, { value: get('credit_limit') });
    const withholding = number(get('withholding_tax_rate')).replace(/%$/, '') || '0';
    if (!/^\d+(\.\d+)?$/.test(withholding) || Number(withholding) > 100) {
      return fail(line, code, 'party_import_percent', `Withholding tax rate "${get('withholding_tax_rate')}" is not a percentage (0 to 100)`, { value: get('withholding_tax_rate') });
    }
    const iban = normalizeIban(get('iban'));
    const wrongIban = iban ? ibanProblem(iban) : null;
    if (wrongIban) return fail(line, code, `iban_${wrongIban}`, `The IBAN ${iban} is not valid (${wrongIban})`, { iban });
    const swift = normalizeSwift(get('swift_bic'));
    if (swift && !isValidSwift(swift)) return fail(line, code, 'swift_invalid', `The SWIFT/BIC code ${swift} is not valid`, { swift });
    const bank = {
      bankName: get('bank_name') || null, bankAccountName: get('bank_account_name') || null, bankAccountNumber: get('bank_account_number') || null,
      iban: iban || null, swiftBic: swift || null,
    };
    rows.push({
      line, code, name: get('name'), nameAr: get('name_ar') || null, taxId: get('tax_id') || null, email: email || null, phone: get('phone') || null,
      currency: currency || null, paymentTermDays: terms ? Number(terms) : 0, account: get('account') || null,
      creditLimit: credit, withholdingTaxRate: withholding,
      bank: Object.values(bank).some((v) => v) ? bank : null,
    });
  });
  problems.sort((a, b) => a.line - b.line);
  return { rows, problems };
}

/** A sample file: the columns and two rows. */
export function samplePartyCsv(kind: PartyKind): string {
  const columns = PARTY_CSV_COLUMNS[kind];
  const extra = kind === 'customer' ? '50000' : '0';
  return [
    columns.join(','),
    `${kind === 'customer' ? 'C-001' : 'S-001'},Example Trading SAL,شركة المثال للتجارة,123456,accounts@example.com,+961 1 000000,USD,30,,${extra}${kind === 'supplier' ? ',Example Bank,Example Trading SAL,,LB62 0999 0000 0001 0019 0122 9114,BLTDLBBB' : ''}`,
    `${kind === 'customer' ? 'C-002' : 'S-002'},Second Company,,,,,,0,,${kind === 'supplier' ? ',,,,,' : ''}`,
  ].join('\r\n') + '\r\n';
}
