import { describe, expect, it } from 'vitest';
import { looksLikeCamt053, parseCamt053 } from './camt053';

const SAMPLE = `<?xml version="1.0" encoding="UTF-8"?>
<!-- exported by the bank -->
<Document xmlns="urn:iso:std:iso:20022:tech:xsd:camt.053.001.08">
  <BkToCstmrStmt>
    <GrpHdr><MsgId>MSG-1</MsgId></GrpHdr>
    <Stmt>
      <Id>STMT-2026-12-31</Id>
      <Acct><Id><IBAN>LB62099900000001001901229114</IBAN></Id><Ccy>USD</Ccy></Acct>
      <Bal><Tp><CdOrPrtry><Cd>OPBD</Cd></CdOrPrtry></Tp><Amt Ccy="USD">1000.00</Amt><CdtDbtInd>CRDT</CdtDbtInd><Dt><Dt>2026-12-01</Dt></Dt></Bal>
      <Bal><Tp><CdOrPrtry><Cd>CLBD</Cd></CdOrPrtry></Tp><Amt Ccy="USD">1190.50</Amt><CdtDbtInd>CRDT</CdtDbtInd><Dt><Dt>2026-12-31</Dt></Dt></Bal>
      <Ntry>
        <Amt Ccy="USD">250.50</Amt><CdtDbtInd>CRDT</CdtDbtInd><Sts><Cd>BOOK</Cd></Sts>
        <BookgDt><Dt>2026-12-02</Dt></BookgDt><AcctSvcrRef>BK-1</AcctSvcrRef>
        <NtryDtls><TxDtls>
          <Refs><EndToEndId>INV-1001</EndToEndId></Refs>
          <RltdPties><Dbtr><Nm>Cedar &amp; Sons</Nm></Dbtr></RltdPties>
          <RmtInf><Ustrd>Invoice 1001</Ustrd><Ustrd>December</Ustrd></RmtInf>
        </TxDtls></NtryDtls>
      </Ntry>
      <Ntry>
        <Amt Ccy="USD">40</Amt><CdtDbtInd>DBIT</CdtDbtInd><Sts>BOOK</Sts>
        <BookgDt><DtTm>2026-12-03T10:00:00</DtTm></BookgDt><AcctSvcrRef>BK-2</AcctSvcrRef>
        <NtryDtls><TxDtls><Refs><EndToEndId>NOTPROVIDED</EndToEndId></Refs></TxDtls></NtryDtls>
        <AddtlNtryInf>Bank charges</AddtlNtryInf>
      </Ntry>
      <Ntry>
        <Amt Ccy="USD">20.00</Amt><CdtDbtInd>CRDT</CdtDbtInd><RvslInd>true</RvslInd><Sts><Cd>BOOK</Cd></Sts>
        <BookgDt><Dt>2026-12-04</Dt></BookgDt><AcctSvcrRef>BK-3</AcctSvcrRef>
      </Ntry>
      <Ntry>
        <Amt Ccy="USD">999</Amt><CdtDbtInd>CRDT</CdtDbtInd><Sts><Cd>PDNG</Cd></Sts><BookgDt><Dt>2026-12-05</Dt></BookgDt>
      </Ntry>
    </Stmt>
  </BkToCstmrStmt>
</Document>`;

describe('camt.053', () => {
  it('tells a camt.053 file from other text', () => {
    expect(looksLikeCamt053(SAMPLE)).toBe(true);
    expect(looksLikeCamt053('<x:BkToCstmrStmt>')).toBe(true);
    expect(looksLikeCamt053(':20:STMT')).toBe(false);
  });

  it('reads the balances and the booked entries, signed as the account sees them', () => {
    const reading = parseCamt053(SAMPLE)!;
    expect(reading.unread).toEqual([]);
    expect(reading.statements).toHaveLength(1);
    expect(reading.statements[0]).toMatchObject({
      reference: 'STMT-2026-12-31', account: 'LB62099900000001001901229114', currency: 'USD',
      openingDate: '2026-12-01', openingBalance: '1000.00', closingDate: '2026-12-31', closingBalance: '1190.50',
    });
    expect(reading.statements[0]!.lines).toEqual([
      { date: '2026-12-02', amount: '250.50', reference: 'INV-1001', description: 'Cedar & Sons · Invoice 1001 December' },
      { date: '2026-12-03', amount: '-40', reference: 'BK-2', description: 'Bank charges' },
      // A reversed credit takes money out; a pending entry is left out.
      { date: '2026-12-04', amount: '-20.00', reference: 'BK-3', description: '' },
    ]);
  });

  it('refuses text that is not well-formed, and expands no entities but the standard ones', () => {
    expect(parseCamt053('<Document><BkToCstmrStmt></Document>')).toBeNull();
    const withDoctype = `<!DOCTYPE x [<!ENTITY big "boom">]><Document><BkToCstmrStmt><Stmt><Id>&big;</Id>
      <Bal><Tp><CdOrPrtry><Cd>OPBD</Cd></CdOrPrtry></Tp><Amt Ccy="EUR">0</Amt><CdtDbtInd>DBIT</CdtDbtInd><Dt><Dt>2026-12-01</Dt></Dt></Bal>
      <Bal><Tp><CdOrPrtry><Cd>CLBD</Cd></CdOrPrtry></Tp><Amt Ccy="EUR">5.00</Amt><CdtDbtInd>DBIT</CdtDbtInd><Dt><Dt>2026-12-02</Dt></Dt></Bal>
      </Stmt></BkToCstmrStmt></Document>`;
    expect(parseCamt053(withDoctype)!.statements[0]).toMatchObject({ reference: '&big;', currency: 'EUR', openingBalance: '0', closingBalance: '-5.00' });
  });

  it('reports an entry it cannot read and leaves out a statement without both balances', () => {
    const reading = parseCamt053(`<Document><BkToCstmrStmt><Stmt><Id>A</Id>
      <Ntry><Amt Ccy="USD">abc</Amt><CdtDbtInd>CRDT</CdtDbtInd><BookgDt><Dt>2026-12-02</Dt></BookgDt></Ntry>
    </Stmt></BkToCstmrStmt></Document>`)!;
    expect(reading).toEqual({ statements: [], unread: [1] });
  });
});
