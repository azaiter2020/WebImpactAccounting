import { describe, expect, it } from 'vitest';
import { looksLikeOfx, parseOfx } from './ofx';

// OFX 1 (SGML): leaf values are not closed.
const SGML = `OFXHEADER:100
DATA:OFXSGML
VERSION:102

<OFX>
<SIGNONMSGSRSV1><SONRS><STATUS><CODE>0<SEVERITY>INFO</STATUS><DTSERVER>20261231120000<LANGUAGE>ENG</SONRS></SIGNONMSGSRSV1>
<BANKMSGSRSV1><STMTTRNRS><TRNUID>1<STMTRS>
<CURDEF>usd
<BANKACCTFROM><BANKID>BANKLB<ACCTID>000111222<ACCTTYPE>CHECKING</BANKACCTFROM>
<BANKTRANLIST><DTSTART>20261201<DTEND>20261231
<STMTTRN><TRNTYPE>CREDIT<DTPOSTED>20261202120000[+2:EET]<TRNAMT>250.50<FITID>F-1<NAME>Cedar &amp; Sons<MEMO>INV-1001</STMTTRN>
<STMTTRN><TRNTYPE>DEBIT<DTPOSTED>20261203<TRNAMT>-40,00<FITID>F-2<NAME>Bank charges<MEMO>Bank charges</STMTTRN>
<STMTTRN><TRNTYPE>CHECK<DTPOSTED>20261205<TRNAMT>-100<FITID>F-3<CHECKNUM>000123<NAME>Cheque</STMTTRN>
<STMTTRN><TRNTYPE>DEBIT<DTPOSTED>2026125<TRNAMT>-1<FITID>F-4</STMTTRN>
<STMTTRN><TRNTYPE>DEBIT<DTPOSTED>20261206<TRNAMT>abc<FITID>F-5</STMTTRN>
</BANKTRANLIST>
<LEDGERBAL><BALAMT>1110.50<DTASOF>20261231</LEDGERBAL>
<AVAILBAL><BALAMT>1000<DTASOF>20261231</AVAILBAL>
</STMTRS></STMTTRNRS></BANKMSGSRSV1></OFX>`;

// OFX 2 (XML), a card statement with no balance date but a period end.
const XML = `<?xml version="1.0" encoding="UTF-8"?><?OFX OFXHEADER="200" VERSION="220"?>
<OFX><CREDITCARDMSGSRSV1><CCSTMTTRNRS><CCSTMTRS>
<CURDEF>EUR</CURDEF><CCACCTFROM><ACCTID>4111XXXX1111</ACCTID></CCACCTFROM>
<BANKTRANLIST><DTSTART>20261101</DTSTART><DTEND>20261130</DTEND>
<STMTTRN><TRNTYPE>DEBIT</TRNTYPE><DTPOSTED>20261110</DTPOSTED><TRNAMT>-25.00</TRNAMT><FITID>C-1</FITID><NAME>Fuel</NAME></STMTTRN>
</BANKTRANLIST>
<LEDGERBAL><BALAMT>-25.00</BALAMT></LEDGERBAL>
</CCSTMTRS></CCSTMTTRNRS></CREDITCARDMSGSRSV1></OFX>`;

describe('OFX statements', () => {
  it('recognises OFX files and nothing else', () => {
    expect(looksLikeOfx(SGML)).toBe(true);
    expect(looksLikeOfx(XML)).toBe(true);
    expect(looksLikeOfx(':20:REF\n:60F:C261201USD100,00')).toBe(false);
    expect(looksLikeOfx('2026-12-05, Transfer, 500')).toBe(false);
  });

  it('reads an OFX 1 statement: lines signed, opening worked back from the closing balance, unreadable lines listed', () => {
    const { statements, unread } = parseOfx(SGML);
    expect(unread).toEqual([4, 5]);
    expect(statements).toEqual([{
      reference: 'OFX 2026-12-31', account: 'BANKLB/000111222', currency: 'USD',
      openingDate: '2026-12-01', openingBalance: '1000', closingDate: '2026-12-31', closingBalance: '1110.5',
      lines: [
        { date: '2026-12-02', description: 'Cedar & Sons · INV-1001', reference: 'F-1', amount: '250.5' },
        { date: '2026-12-03', description: 'Bank charges', reference: 'F-2', amount: '-40' },
        { date: '2026-12-05', description: 'Cheque', reference: '000123', amount: '-100' },
      ],
    }]);
  });

  it('reads an OFX 2 card statement, dated by its period end when the balance has no date', () => {
    const [card] = parseOfx(XML).statements;
    expect(card).toMatchObject({ account: '4111XXXX1111', currency: 'EUR', openingBalance: '0', closingBalance: '-25', closingDate: '2026-11-30' });
    expect(card!.lines).toEqual([{ date: '2026-11-10', description: 'Fuel', reference: 'C-1', amount: '-25' }]);
  });

  it('leaves out a statement with no closing balance', () => {
    expect(parseOfx(SGML.replace(/<LEDGERBAL>[\s\S]*?<\/LEDGERBAL>/, '')).statements).toEqual([]);
  });
});
