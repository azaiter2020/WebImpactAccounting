import { describe, expect, it } from 'vitest';
import { looksLikeMt940, parseMt940 } from './mt940';

const SAMPLE = [
  '{1:F01BANKLBBEAXXX0000000000}{2:I940BANKLBBEXXXXN}{4:',
  ':20:STMT-2026-12',
  ':25:LB12345678901234567890',
  ':28C:00012/001',
  ':60F:C261130USD1000,00',
  ':61:2612011201C250,50NTRFINV-1001//BK0001',
  ':86:Cedar Foods payment',
  'invoice 1001',
  ':61:2612031203D40,NCHGNONREF//BK0002',
  'Bank charges December',
  ':86:Account maintenance fee',
  ':61:2612050105RC10,00NTRFREF-9//BK0003',
  ':86:?20Returned transfer?21wrong account',
  ':62F:C261231USD1200,50',
  '-}',
].join('\r\n');

describe('MT940', () => {
  it('tells an MT940 export from CSV', () => {
    expect(looksLikeMt940(SAMPLE)).toBe(true);
    expect(looksLikeMt940('date,description,amount\n2026-12-01,Rent,-50')).toBe(false);
  });

  it('reads the balances and every movement, signed as the account sees it', () => {
    const { statements, unread } = parseMt940(SAMPLE);
    expect(unread).toEqual([]);
    expect(statements).toHaveLength(1);
    expect(statements[0]).toMatchObject({
      reference: '00012/001', account: 'LB12345678901234567890', currency: 'USD',
      openingDate: '2026-11-30', openingBalance: '1000.00', closingDate: '2026-12-31', closingBalance: '1200.50',
    });
    expect(statements[0]!.lines).toEqual([
      { date: '2026-12-01', amount: '250.50', reference: 'INV-1001', description: 'Cedar Foods payment invoice 1001' },
      // NONREF: the bank's own reference instead; the line under :61: joins the description.
      { date: '2026-12-03', amount: '-40', reference: 'BK0002', description: 'Account maintenance fee Bank charges December' },
      // A reversed credit takes money out; an entry date in January of a December value date is the next year.
      { date: '2027-01-05', amount: '-10.00', reference: 'REF-9', description: 'Returned transfer wrong account' },
    ]);
  });

  it('keeps each statement of a file apart, overdrawn balances negative', () => {
    const two = [
      ':20:A', ':60F:D261201EUR5,00', ':61:261202C5,00NTRFX', ':62F:C261202EUR0,00',
      ':20:B', ':60M:C261202EUR0,00', ':62M:C261203EUR0,00',
    ].join('\n');
    const { statements } = parseMt940(two);
    expect(statements.map((s) => [s.reference, s.openingBalance, s.closingBalance, s.lines.length])).toEqual([['A', '-5.00', '0.00', 1], ['B', '0.00', '0.00', 0]]);
  });

  it('reports a movement it cannot read and leaves out a statement without its balances', () => {
    const { statements, unread } = parseMt940([':20:A', ':60F:C261201USD1,00', ':61:garbled', ':62F:C261201USD1,00', ':20:B', ':61:261201C1,00NTRFX'].join('\n'));
    expect(unread).toEqual([1]);
    expect(statements.map((s) => s.reference)).toEqual(['A']);
  });
});
