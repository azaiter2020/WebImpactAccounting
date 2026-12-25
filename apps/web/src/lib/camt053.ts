import type { LineForm } from './bank-reconciliation';
import type { Mt940Statement } from './mt940';

/**
 * Bank statements in the ISO 20022 camt.053 format (BankToCustomerStatement),
 * the XML successor to MT940. Each <Stmt> has its account, balances (<Bal>,
 * opening OPBD or PRCD, closing CLBD) and entries (<Ntry>), each credit (CRDT)
 * or debit (DBIT), reversed when <RvslInd> is true. Only booked entries count.
 */
export type CamtReading = { statements: Mt940Statement[]; unread: number[] };

/** Whether text is a camt.053 statement file. */
export const looksLikeCamt053 = (text: string) => /<(\w+:)?BkToCstmrStmt[\s>]/.test(text);

type Node = { name: string; attrs: Record<string, string>; children: Node[]; text: string };

const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };
/** Character data with the five predefined entities and numeric references; anything else is left as written. */
const decode = (s: string) => s.replace(/&(#x[0-9a-f]+|#\d+|amp|lt|gt|quot|apos);/gi, (_, e: string) => {
  if (e[0] === '#') {
    const code = e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
    return Number.isFinite(code) && code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : '';
  }
  return ENTITIES[e.toLowerCase()] ?? '';
});
/** A name without its namespace prefix. */
const local = (name: string) => name.slice(name.indexOf(':') + 1);

/**
 * A small XML reader for statement files: elements, attributes and text.
 * Declarations, comments, processing instructions and DOCTYPEs are skipped
 * (no entities are ever defined or expanded). Returns null when tags do not nest.
 */
function parseXml(text: string): Node | null {
  const root: Node = { name: '#root', attrs: {}, children: [], text: '' };
  const stack: Node[] = [root];
  const token = /<!\[CDATA\[([\s\S]*?)\]\]>|<!--[\s\S]*?-->|<\?[\s\S]*?\?>|<!DOCTYPE[^>[]*(\[[\s\S]*?\])?\s*>|<(\/?)([\w:.-]+)((?:\s+[\w:.-]+\s*=\s*(?:"[^"]*"|'[^']*'))*)\s*(\/?)>|([^<]+)/gi;
  let m: RegExpExecArray | null;
  let at = 0;
  while ((m = token.exec(text)) !== null) {
    if (m.index !== at) return null;
    at = token.lastIndex;
    const top = stack[stack.length - 1]!;
    if (m[1] !== undefined) top.text += m[1];
    else if (m[7] !== undefined) top.text += decode(m[7]);
    else if (m[4]) {
      const name = local(m[4]);
      if (m[3]) {
        if (stack.length < 2 || top.name !== name) return null;
        stack.pop();
      } else {
        const attrs: Record<string, string> = {};
        for (const a of (m[5] ?? '').matchAll(/([\w:.-]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g)) attrs[local(a[1]!)] = decode(a[2] ?? a[3] ?? '');
        const node: Node = { name, attrs, children: [], text: '' };
        top.children.push(node);
        if (!m[6]) stack.push(node);
      }
    }
  }
  return at === text.length && stack.length === 1 ? root : null;
}

const kids = (n: Node | undefined, name: string) => (n ? n.children.filter((c) => c.name === name) : []);
const kid = (n: Node | undefined, ...path: string[]) => path.reduce<Node | undefined>((at, name) => kids(at, name)[0], n);
const textOf = (n: Node | undefined, ...path: string[]) => (kid(n, ...path)?.text ?? '').trim();
const dayOf = (n: Node | undefined) => {
  const v = textOf(n, 'Dt') || textOf(n, 'DtTm');
  return /^\d{4}-\d{2}-\d{2}/.test(v) ? v.slice(0, 10) : null;
};

/** An amount element as a signed decimal string ("-12.50"), or null. */
function signed(amount: string, creditDebit: string, reversed = false): string | null {
  const v = amount.trim();
  if (!/^\d+(\.\d+)?$/.test(v) || (creditDebit !== 'CRDT' && creditDebit !== 'DBIT')) return null;
  const negative = (creditDebit === 'DBIT') !== reversed;
  return negative && /[1-9]/.test(v) ? `-${v}` : v;
}

/** The balance of one kind (e.g. OPBD), with its date. */
function balanceOf(stmt: Node, codes: string[]): { date: string; amount: string; currency: string } | null {
  for (const code of codes) {
    const bal = kids(stmt, 'Bal').find((b) => textOf(b, 'Tp', 'CdOrPrtry', 'Cd') === code);
    if (!bal) continue;
    const amt = kid(bal, 'Amt');
    const amount = signed(amt?.text ?? '', textOf(bal, 'CdtDbtInd'));
    const date = dayOf(kid(bal, 'Dt'));
    if (amount !== null && date) return { date, amount, currency: amt?.attrs['Ccy'] ?? '' };
  }
  return null;
}

/** One booked entry as a statement line, or null when it cannot be read. */
function entryLine(ntry: Node): LineForm | null {
  const amt = kid(ntry, 'Amt');
  const amount = signed(amt?.text ?? '', textOf(ntry, 'CdtDbtInd'), textOf(ntry, 'RvslInd').toLowerCase() === 'true');
  const date = dayOf(kid(ntry, 'BookgDt')) ?? dayOf(kid(ntry, 'ValDt'));
  if (amount === null || !date || !/[1-9]/.test(amount)) return null;
  const tx = kid(ntry, 'NtryDtls', 'TxDtls');
  const endToEnd = textOf(tx, 'Refs', 'EndToEndId');
  const reference = (endToEnd && endToEnd.toUpperCase() !== 'NOTPROVIDED' ? endToEnd : textOf(ntry, 'AcctSvcrRef') || textOf(tx, 'Refs', 'AcctSvcrRef'));
  const incoming = textOf(ntry, 'CdtDbtInd') === 'CRDT';
  const party = textOf(tx, 'RltdPties', incoming ? 'Dbtr' : 'Cdtr', 'Nm') || textOf(tx, 'RltdPties', incoming ? 'Dbtr' : 'Cdtr', 'Pty', 'Nm');
  const remittance = kids(kid(tx, 'RmtInf'), 'Ustrd').map((u) => u.text.trim()).filter(Boolean).join(' ');
  const description = [party, remittance || textOf(ntry, 'AddtlNtryInf')].filter(Boolean).join(' · ').replace(/\s+/g, ' ');
  return { date, description: description.slice(0, 1000), reference: reference.slice(0, 255), amount };
}

/** The statements of a camt.053 file; entries not booked (pending) are left out, unreadable ones reported. */
export function parseCamt053(text: string): CamtReading | null {
  const root = parseXml(text);
  const doc = root?.children.find((c) => c.name === 'Document') ?? root?.children[0];
  const body = kid(doc, 'BkToCstmrStmt');
  if (!body) return null;
  const statements: Mt940Statement[] = [];
  const unread: number[] = [];
  let place = 0;
  for (const stmt of kids(body, 'Stmt')) {
    const opening = balanceOf(stmt, ['OPBD', 'PRCD']);
    const closing = balanceOf(stmt, ['CLBD']);
    const lines: LineForm[] = [];
    for (const ntry of kids(stmt, 'Ntry')) {
      const status = textOf(ntry, 'Sts') || textOf(ntry, 'Sts', 'Cd');
      if (status && status !== 'BOOK') continue;
      place += 1;
      const line = entryLine(ntry);
      if (line) lines.push(line); else unread.push(place);
    }
    if (!opening || !closing) continue;
    statements.push({
      reference: textOf(stmt, 'Id') || textOf(stmt, 'ElctrncSeqNb'),
      account: textOf(stmt, 'Acct', 'Id', 'IBAN') || textOf(stmt, 'Acct', 'Id', 'Othr', 'Id'),
      currency: textOf(stmt, 'Acct', 'Ccy') || closing.currency || opening.currency,
      openingDate: opening.date, openingBalance: opening.amount, closingDate: closing.date, closingBalance: closing.amount, lines,
    });
  }
  return { statements, unread };
}
