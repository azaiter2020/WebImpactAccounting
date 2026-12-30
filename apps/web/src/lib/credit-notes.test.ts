import { describe, expect, it, vi } from 'vitest';
import type { InvoiceDetail } from './ar-ap';
import {
  canPostCreditNote, createCreditNote, creditNoteDocument, creditSplit, creditableAmount, creditNotePrintHref, creditNoteProblem, creditNoteRequest, creditNoteTotal,
  invoiceItems, listCreditNotes, newCreditNoteForm, type CreditNote, type CreditNoteDetail, type CreditNoteForm,
  listReturnsToCredit, returnCreditLine, type GoodsReturnToCredit,
} from './credit-notes';

const invoice = { id: 'inv-1', invoiceDate: '2026-12-10', total: '110.0000', open: '110.0000', creditable: '110.0000', lines: [{ accountId: 'rev' }] } as unknown as InvoiceDetail & { creditable: string };
const form = (change: Partial<CreditNoteForm> = {}): CreditNoteForm => ({
  creditNumber: 'CN-1', creditDate: '2026-12-12', reason: 'Returned', supplierReference: '',
  lines: [{ description: '', quantity: '2', unitPrice: '10.005', taxAmount: '2', accountId: 'rev' }], ...change,
});

describe('credit note form', () => {
  it('starts on the invoice\'s first account, never before the invoice', () => {
    expect(newCreditNoteForm(invoice, '2026-12-15')).toMatchObject({ creditDate: '2026-12-15', lines: [{ accountId: 'rev', quantity: '1' }] });
    expect(newCreditNoteForm(invoice, '2026-12-01').creditDate).toBe('2026-12-10');
  });

  it('adds the lines up as the API rounds them', () => {
    // 2 × 10.005 = 20.0100, plus 2 tax.
    expect(creditNoteTotal(form())).toBe(BigInt(220100));
    expect(creditNoteTotal(form({ lines: [{ description: '', quantity: 'x', unitPrice: '1', taxAmount: '0', accountId: 'rev' }] }))).toBeNull();
  });

  it('says what stops it being sent', () => {
    expect(creditNoteProblem(form(), invoice)).toBeNull();
    expect(creditNoteProblem(form({ creditNumber: ' ' }), invoice)?.key).toBe('cn.needNumber');
    expect(creditNoteProblem(form({ creditDate: '2026-12-09' }), invoice)).toEqual({ key: 'err.credit_before_invoice', params: { date: '2026-12-10' }, field: 'date' });
    expect(creditNoteProblem(form({ reason: '' }), invoice)?.key).toBe('cn.needReason');
    expect(creditNoteProblem(form({ lines: [{ description: '', quantity: '1', unitPrice: '1', taxAmount: '0', accountId: '' }] }), invoice)).toEqual({ key: 'cn.needAccount', field: 'line-1-account' });
    expect(creditNoteProblem(form({ lines: [{ description: '', quantity: '0', unitPrice: '1', taxAmount: '0', accountId: 'rev' }] }), invoice)).toEqual({ key: 'cn.badLine', field: 'line-1-quantity' });
    expect(creditNoteProblem(form({ lines: [form().lines[0]!, { description: '', quantity: '1', unitPrice: '1', taxAmount: 'x', accountId: 'rev' }] }), invoice)).toEqual({ key: 'cn.badLine', field: 'line-2-tax' });
    expect(creditNoteProblem(form({ lines: [{ description: '', quantity: '1', unitPrice: '0', taxAmount: '0', accountId: 'rev' }] }), invoice)?.key).toBe('err.credit_note_empty');
    expect(creditNoteProblem(form({ lines: [{ description: '', quantity: '1', unitPrice: '110.01', taxAmount: '0', accountId: 'rev' }] }), invoice))
      .toEqual({ key: 'cn.overCreditable', params: { creditable: '110.00' } });
    // Exactly what is open is fine.
    expect(creditNoteProblem(form({ lines: [{ description: '', quantity: '1', unitPrice: '100', taxAmount: '10', accountId: 'rev' }] }), invoice)).toBeNull();
  });

  it("starts on the invoice's first line's project and sends a line's project only when chosen", () => {
    const tagged = { ...invoice, lines: [{ accountId: 'rev', projectId: 'p1' }] } as unknown as InvoiceDetail;
    expect(newCreditNoteForm(tagged, '2026-12-15').lines[0]).toMatchObject({ accountId: 'rev', projectId: 'p1' });
    expect(newCreditNoteForm(invoice, '2026-12-15').lines[0]).not.toHaveProperty('projectId');
    const sent = creditNoteRequest(form({ lines: [{ ...form().lines[0]!, projectId: 'p1' }, { ...form().lines[0]!, projectId: '' }] }), 'inv-1', 'ar', 'k1');
    expect(sent.lines[0]).toMatchObject({ projectId: 'p1' });
    expect(sent.lines[1]).not.toHaveProperty('projectId');
  });

  it("offers the invoice's items, starts on the first line's, and sends none for goods sent back", () => {
    const named = { ...invoice, lines: [{ accountId: 'rev', itemId: 'i1', itemCode: 'JAR' }, { accountId: 'rev' }, { accountId: 'rev', itemId: 'i1', itemCode: 'JAR' }, { accountId: 'rev', itemId: 'i2', itemCode: 'LID' }] } as unknown as InvoiceDetail;
    expect(invoiceItems(named)).toEqual([{ id: 'i1', code: 'JAR' }, { id: 'i2', code: 'LID' }]);
    expect(newCreditNoteForm(named, '2026-12-15').lines[0]).toMatchObject({ itemId: 'i1' });
    const sent = creditNoteRequest(form({ lines: [{ ...form().lines[0]!, itemId: 'i2' }, { ...form().lines[0]!, itemId: 'i1', goodsReturnId: 'gr-1' }] }), 'inv-1', 'ap', 'k1');
    expect(sent.lines[0]).toMatchObject({ itemId: 'i2' });
    expect(sent.lines[1]).not.toHaveProperty('itemId');
  });

  it('sends decimal strings, the supplier reference only for supplier notes, and the key it was given', () => {
    const ar = creditNoteRequest(form({ supplierReference: 'S-1' }), 'inv-1', 'ar', 'k1');
    expect(ar).toEqual({
      invoiceId: 'inv-1', creditNumber: 'CN-1', creditDate: '2026-12-12', reason: 'Returned', idempotencyKey: 'k1',
      lines: [{ quantity: '2', unitPrice: '10.005', taxAmount: '2', accountId: 'rev' }],
    });
    expect(creditNoteRequest(form({ supplierReference: ' S-1 ' }), 'inv-1', 'ap', 'k1').supplierReference).toBe('S-1');
  });

  it('can credit the total less posted notes, and splits a note between the invoice and the account', () => {
    expect(creditableAmount({ total: '110.0000' }, [{ status: 'POSTED', total: '30.0000' }, { status: 'DRAFT', total: '50.0000' }])).toBe('80');
    expect(creditableAmount({ total: '110.0000' }, [{ status: 'POSTED', total: '110.0000' }])).toBe('0');
    expect(creditSplit(BigInt(300000), '20.0000')).toEqual({ applied: BigInt(200000), leftOnAccount: BigInt(100000) });
    expect(creditSplit(BigInt(100000), '20.0000')).toEqual({ applied: BigInt(100000), leftOnAccount: BigInt(0) });
    expect(creditSplit(BigInt(100000), '0.0000')).toEqual({ applied: BigInt(0), leftOnAccount: BigInt(100000) });
  });

  it('lets only someone other than the writer post a draft', () => {
    const note = { status: 'DRAFT', createdBy: 'u1' } as CreditNote;
    expect(canPostCreditNote(note, 'u1')).toBe(false);
    expect(canPostCreditNote(note, 'u2')).toBe(true);
    expect(canPostCreditNote({ ...note, status: 'POSTED' }, 'u2')).toBe(false);
    expect(canPostCreditNote(note, null)).toBe(false);
  });
});

describe('credit note API calls', () => {
  it('lists an invoice\'s notes and turns a refusal into its code', async () => {
    const ok = vi.fn(async () => new Response(JSON.stringify({ creditNotes: [{ id: 'c1' }] }), { status: 200 }));
    expect(await listCreditNotes('t', 'e 1', 'ar', 'inv/1', ok as unknown as typeof fetch)).toEqual([{ id: 'c1' }]);
    expect(ok).toHaveBeenCalledWith('/api/v1/entities/e%201/ar-credit-notes?invoiceId=inv%2F1', expect.anything());
    const refused = vi.fn(async () => new Response(JSON.stringify({ error: 'Too much', code: 'credit_exceeds_invoice', details: { creditable: '5.0000' } }), { status: 400 }));
    await expect(createCreditNote('t', 'e', 'ap', creditNoteRequest(form(), 'i', 'ap', 'k'), refused as unknown as typeof fetch))
      .rejects.toMatchObject({ code: 'credit_exceeds_invoice', details: { creditable: '5.0000' } });
  });
});

describe('crediting goods sent back', () => {
  const sent: GoodsReturnToCredit = {
    id: 'r1', movement_number: 'SR-2', movement_date: '2026-12-06', item_code: 'BOLT', item_name: 'Bolt',
    quantity: '2.000000', value: '10.0000', receipt_number: 'GRN-1', invoice_unit_price: '6.0000',
  };

  it('makes a GRNI line for all that went back at the invoice price, and sends the return only on supplier notes', () => {
    const line = returnCreditLine(sent, 'grni');
    expect(line).toEqual({ description: 'SR-2 BOLT', quantity: '2', unitPrice: '6', taxAmount: '0', accountId: 'grni', goodsReturnId: 'r1', goodsReturnNumber: 'SR-2' });
    expect(returnCreditLine({ ...sent, invoice_unit_price: null }, 'grni').unitPrice).toBe('5');
    const form = { creditNumber: 'CN-1', creditDate: '2026-12-07', reason: 'Back', supplierReference: '', lines: [line] };
    expect(creditNoteRequest(form, 'inv', 'ap', 'k').lines[0]).toMatchObject({ goodsReturnId: 'r1', accountId: 'grni', quantity: '2', unitPrice: '6' });
    expect(creditNoteRequest(form, 'inv', 'ar', 'k').lines[0]).not.toHaveProperty('goodsReturnId');
  });

  it('lists the returns waiting for credit on an invoice', async () => {
    const fetcher = vi.fn(async () => new Response(JSON.stringify({ returns: [sent], grniAccountId: 'grni' }), { status: 200 }));
    expect(await listReturnsToCredit('tok', 'e1', 'inv 1', fetcher)).toEqual({ returns: [sent], grniAccountId: 'grni' });
    expect(fetcher).toHaveBeenCalledWith('/api/v1/entities/e1/goods-returns/to-credit?invoiceId=inv%201', expect.anything());
  });
});

describe('printable credit note', () => {
  const note: CreditNoteDetail = {
    id: 'c1', creditNumber: 'CN-7', invoiceId: 'inv-1', invoiceNumber: 'INV-1', partyId: 'p1', partyName: 'Cedar Foods', supplierReference: null,
    creditDate: '2026-12-12', reason: 'Damaged', currency: 'EUR', exchangeRate: '1.1', subtotal: '20.0000', taxAmount: '2.0000', total: '22.0000',
    totalFunc: '24.2000', status: 'POSTED', journalId: 'j', createdBy: 'u1', postedBy: 'u2', postedAt: null, createdAt: '',
    lines: [{ lineNumber: 1, description: 'Box', quantity: '2.0000', unitPrice: '10.0000', taxAmount: '2.0000', lineTotal: '22.0000', accountId: 'rev' }],
  };
  const seller = { name: 'Impact', legalName: 'Impact SAL', taxId: '123' };

  it('lays it out with the invoice it credits, the reason and the amount in the company currency', () => {
    const doc = creditNoteDocument(note, seller, { id: 'p1', code: 'C', name: 'Cedar Foods', name_ar: 'أغذية الأرز' }, 'USD', 'en');
    expect(doc).toMatchObject({
      title: 'cn.print.taxTitle', draft: false, number: 'CN-7', invoiceNumber: 'INV-1', reason: 'Damaged', total: '22.00',
      seller: { name: 'Impact SAL' }, buyer: { name: 'Cedar Foods' }, inBase: { amount: '24.20', currency: 'USD', rate: '1.1' },
    });
    expect(doc.lines[0]).toMatchObject({ quantity: '2', net: '20.00', tax: '2.00', total: '22.00' });
    expect(creditNoteDocument(note, seller, { id: 'p1', code: 'C', name: 'Cedar Foods', name_ar: 'أغذية الأرز' }, 'USD', 'ar').buyer.name).toBe('أغذية الأرز');
  });

  it('marks a draft and drops the tax word when there is no tax', () => {
    const doc = creditNoteDocument({ ...note, status: 'DRAFT', taxAmount: '0.0000', currency: 'USD' }, seller, null, 'USD');
    expect(doc).toMatchObject({ title: 'cn.print.title', draft: true, inBase: null, buyer: { name: 'Cedar Foods' } });
    expect(creditNotePrintHref('a b')).toBe('/ar/credit-notes/print?id=a%20b');
  });

  it('files a supplier\'s credit note with their reference, the supplier label and lines to sign', () => {
    const doc = creditNoteDocument({ ...note, supplierReference: ' SCN-55 ' }, seller, null, 'USD', 'en', 'ap');
    expect(doc).toMatchObject({ title: 'cn.print.apTitle', partyLabel: 'apvprint.supplier', supplierReference: 'SCN-55', signatures: true, buyer: { name: 'Cedar Foods' } });
    expect(creditNoteDocument(note, seller, null, 'USD')).toMatchObject({ partyLabel: 'print.billTo', supplierReference: null, signatures: false });
    expect(creditNotePrintHref('a b', 'ap')).toBe('/ap/credit-notes/print?id=a%20b');
  });
});
