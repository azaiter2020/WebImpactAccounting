import type { LineForm } from './bank-reconciliation';
import { parseSigned } from './bank-reconciliation';
import { amountString } from './amounts';
import type { Mt940Statement } from './mt940';

/**
 * Bank statements in OFX (Open Financial Exchange, also saved as .qfx): the
 * download most online banking offers next to MT940 and camt.053. Version 1 is
 * SGML, where a value's closing tag may be left out; version 2 is XML. Each
 * statement (<STMTRS>, or <CCSTMTRS> for a card) has its currency (<CURDEF>),
 * account (<BANKACCTFROM>), transactions (<STMTTRN>, signed: money in positive)
 * and the closing balance (<LEDGERBAL>). OFX gives no opening balance, so it is
 * worked out as the closing balance less the transactions.
 */
export type OfxReading = { statements: Mt940Statement[]; unread: number[] };

/** Whether text is an OFX statement file. */
export const looksLikeOfx = (text: string) => /<OFX>/i.test(text) && /<(CC)?STMTRS>/i.test(text);

const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' };
const decode = (s: string) => s.replace(/&(#\d+|amp|lt|gt|quot|apos|nbsp);/gi, (_, e: string) =>
  (e[0] === '#' ? String.fromCodePoint(Math.min(Number(e.slice(1)), 0x10ffff) || 32) : ENTITIES[e.toLowerCase()] ?? ''));

/** The first value of a tag in a block: up to the next tag or line end (SGML leaves it unclosed). */
function value(block: string, tag: string): string {
  const m = new RegExp(`<${tag}>([^<\\r\\n]*)`, 'i').exec(block);
  return m ? decode(m[1]!).trim() : '';
}

/** An OFX date (YYYYMMDD, maybe with a time and zone after it) as YYYY-MM-DD, or '' when it is not one. */
function day(text: string): string {
  const m = /^(\d{4})(\d{2})(\d{2})/.exec(text);
  if (!m) return '';
  const iso = `${m[1]}-${m[2]}-${m[3]}`;
  const check = new Date(`${iso}T00:00:00Z`);
  return Number.isNaN(check.getTime()) || check.toISOString().slice(0, 10) !== iso ? '' : iso;
}

/** An OFX amount (a decimal point, or a comma as some banks write it) in minor-unit scale, or null. */
function amount(text: string): bigint | null {
  const t = text.replace(/\s/g, '');
  const normal = !t.includes('.') && /,\d{1,4}$/.test(t) ? t.replace(',', '.') : t;
  return /^[+-]?\d+(\.\d+)?$/.test(normal) ? parseSigned(normal) : null;
}

/** Reads every statement in an OFX file. Transactions that cannot be read are listed by their place in the file (1-based). */
export function parseOfx(text: string): OfxReading {
  const statements: Mt940Statement[] = [];
  const unread: number[] = [];
  let place = 0;
  for (const block of text.match(/<(CC)?STMTRS>[\s\S]*?<\/(CC)?STMTRS>/gi) ?? []) {
    const lines: LineForm[] = [];
    let total = BigInt(0);
    for (const trn of block.match(/<STMTTRN>[\s\S]*?<\/STMTTRN>/gi) ?? []) {
      place += 1;
      const date = day(value(trn, 'DTPOSTED'));
      const sum = amount(value(trn, 'TRNAMT'));
      if (!date || sum === null || sum === BigInt(0)) { unread.push(place); continue; }
      const name = value(trn, 'NAME');
      const memo = value(trn, 'MEMO');
      lines.push({
        date,
        description: (memo && memo !== name ? [name, memo].filter(Boolean).join(' · ') : name).slice(0, 1000),
        reference: (value(trn, 'CHECKNUM') || value(trn, 'REFNUM') || value(trn, 'FITID')).slice(0, 255),
        amount: amountString(sum),
      });
      total += sum;
    }
    const ledger = /<LEDGERBAL>([\s\S]*?)(<\/LEDGERBAL>|<AVAILBAL>|<\/(CC)?STMTRS>)/i.exec(block)?.[1] ?? '';
    const closing = amount(value(ledger, 'BALAMT'));
    if (closing === null) continue;
    const latest = lines.reduce((d, l) => (l.date > d ? l.date : d), '');
    const asOf = day(value(ledger, 'DTASOF')) || day(value(block, 'DTEND')) || latest;
    if (!asOf) continue;
    const closingDate = latest > asOf ? latest : asOf;
    const bank = value(block, 'BANKID');
    const account = value(block, 'ACCTID');
    statements.push({
      reference: `OFX ${closingDate}`,
      account: bank && account ? `${bank}/${account}` : account,
      currency: value(block, 'CURDEF').toUpperCase(),
      openingDate: day(value(block, 'DTSTART')) || closingDate,
      openingBalance: amountString(closing - total),
      closingDate,
      closingBalance: amountString(closing),
      lines,
    });
  }
  return { statements, unread };
}
