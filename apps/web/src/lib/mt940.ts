import type { LineForm } from './bank-reconciliation';

/**
 * Bank statements in the SWIFT MT940 format, as banks export them for
 * accounting software. Each statement is a block of tagged fields:
 *   :20:  the bank's reference           :25: the account
 *   :28C: the statement number            :60F:/:60M: the opening balance
 *   :61:  one movement, with its :86: description on the lines after it
 *   :62F:/:62M: the closing balance
 * Balances read "C" (credit, money in the account) or "D" (debit, overdrawn),
 * a YYMMDD date, the currency and an amount with a decimal comma.
 */
export type Mt940Statement = {
  reference: string;
  account: string;
  currency: string;
  openingDate: string;
  openingBalance: string;
  closingDate: string;
  closingBalance: string;
  lines: LineForm[];
};

export type Mt940Reading = {
  statements: Mt940Statement[];
  /** Movements (:61:) that could not be read, by their place in the file (1-based, counting all statements). */
  unread: number[];
};

/** Whether text looks like MT940 rather than CSV: it has a balance and a statement reference tag. */
export const looksLikeMt940 = (text: string) => /(^|\n)\s*:20:/.test(text) && /(^|\n)\s*:6[02][FM]:/.test(text);

/** YYMMDD as YYYY-MM-DD (years 80-99 are 19xx), or null when it is not a date. */
function day(yymmdd: string): string | null {
  const m = /^(\d{2})(\d{2})(\d{2})$/.exec(yymmdd);
  if (!m) return null;
  const year = Number(m[1]) >= 80 ? `19${m[1]}` : `20${m[1]}`;
  const iso = `${year}-${m[2]}-${m[3]}`;
  const check = new Date(`${iso}T00:00:00Z`);
  return Number.isNaN(check.getTime()) || check.toISOString().slice(0, 10) !== iso ? null : iso;
}

/** "1234,5" as "1234.5" with a sign: MT940 amounts have a decimal comma and no thousands separator. */
function amount(text: string, negative: boolean): string | null {
  const m = /^(\d+),(\d*)$/.exec(text);
  if (!m) return null;
  const whole = m[1]!.replace(/^0+(?=\d)/, '');
  const value = m[2] ? `${whole}.${m[2]}` : whole;
  return negative && /[1-9]/.test(value) ? `-${value}` : value;
}

/** A balance field (:60F:, :62F:): C or D, a date, the currency and the amount. */
function balance(value: string): { date: string; currency: string; amount: string } | null {
  const m = /^([CD])(\d{6})([A-Z]{3})(\d+,\d*)$/.exec(value.replace(/\s/g, ''));
  if (!m) return null;
  const date = day(m[2]!);
  const sum = amount(m[4]!, m[1] === 'D');
  return date && sum !== null ? { date, currency: m[3]!, amount: sum } : null;
}

/**
 * The booking date of a movement: the entry date (MMDD) when given, else the
 * value date. An entry in late December for a value date in January (or the
 * other way round) falls in the neighbouring year.
 */
function bookingDate(valueDate: string, entry: string | undefined): string {
  if (!entry) return valueDate;
  const year = Number(valueDate.slice(0, 4));
  const valueMonth = Number(valueDate.slice(5, 7));
  const entryMonth = Number(entry.slice(0, 2));
  const y = entryMonth === 12 && valueMonth === 1 ? year - 1 : entryMonth === 1 && valueMonth === 12 ? year + 1 : year;
  const iso = `${y}-${entry.slice(0, 2)}-${entry.slice(2, 4)}`;
  const check = new Date(`${iso}T00:00:00Z`);
  return Number.isNaN(check.getTime()) || check.toISOString().slice(0, 10) !== iso ? valueDate : iso;
}

/**
 * One movement (:61:): value date, optional entry date, mark (C, D, RC, RD),
 * optional funds code, amount, transaction type, then the customer's reference
 * up to "//" and the bank's after it. A reversal of a credit takes money out.
 */
function movement(value: string, details: string): LineForm | null {
  const firstLine = value.split('\n')[0]!.trim();
  const m = /^(\d{6})(\d{4})?(R?[CD])[A-Z]?(\d+,\d*)([A-Z][A-Z0-9]{3})(.*)$/.exec(firstLine);
  if (!m) return null;
  const valueDate = day(m[1]!);
  const negative = m[3] === 'D' || m[3] === 'RC';
  const sum = amount(m[4]!, negative);
  if (!valueDate || sum === null || !/[1-9]/.test(sum)) return null;
  const [customerRef = '', bankRef = ''] = m[6]!.split('//');
  const reference = (customerRef.trim().toUpperCase() === 'NONREF' ? bankRef : customerRef).trim();
  const supplementary = value.split('\n').slice(1).join(' ').trim();
  const description = [details, supplementary].filter(Boolean).join(' ').trim();
  return { date: bookingDate(valueDate, m[2]), description: description.slice(0, 1000), reference: reference.slice(0, 255), amount: sum };
}

/** The tagged fields of the text, in order; continuation lines stay with their tag. */
function fields(text: string): Array<{ tag: string; value: string }> {
  const out: Array<{ tag: string; value: string }> = [];
  for (const raw of text.replace(/\r\n?/g, '\n').split('\n')) {
    const line = raw.replace(/\s+$/, '');
    const tagged = /^:(\d{2}[A-Z]?):(.*)$/.exec(line.trimStart());
    if (tagged) out.push({ tag: tagged[1]!, value: tagged[2]! });
    else if (out.length && line.trim() && line.trim() !== '-' && !/^\{|^-\}/.test(line.trim())) out[out.length - 1]!.value += `\n${line.trim()}`;
  }
  return out;
}

/**
 * The statements in an MT940 export. A statement without both balances is left
 * out; a movement that cannot be read is reported, not guessed.
 */
export function parseMt940(text: string): Mt940Reading {
  const statements: Mt940Statement[] = [];
  const unread: number[] = [];
  let current: Partial<Mt940Statement> & { lines: LineForm[] } | null = null;
  let pending: { value: string; place: number } | null = null;
  let place = 0;
  const flush = (details = '') => {
    if (!pending || !current) return;
    const line = movement(pending.value, details.replace(/\n/g, ' ').replace(/\?\d{2}/g, ' ').replace(/\s+/g, ' ').trim());
    if (line) current.lines.push(line); else unread.push(pending.place);
    pending = null;
  };
  const close = () => {
    flush();
    if (current && current.openingBalance !== undefined && current.closingBalance !== undefined) statements.push(current as Mt940Statement);
    current = null;
  };
  for (const { tag, value } of fields(text)) {
    if (tag === '20') {
      close();
      current = { reference: value.trim(), account: '', currency: '', lines: [] };
    } else if (!current) {
      continue;
    } else if (tag === '25') current.account = value.trim();
    else if (tag === '28C') current.reference = value.trim() || current.reference || '';
    else if (tag === '60F' || tag === '60M') {
      const b = balance(value);
      if (b) Object.assign(current, { openingDate: b.date, openingBalance: b.amount, currency: b.currency });
    } else if (tag === '61') {
      flush();
      place += 1;
      pending = { value, place };
    } else if (tag === '86') {
      flush(value);
    } else if (tag === '62F' || tag === '62M') {
      flush();
      const b = balance(value);
      if (b) Object.assign(current, { closingDate: b.date, closingBalance: b.amount, currency: current.currency || b.currency });
    }
  }
  close();
  return { statements, unread };
}
