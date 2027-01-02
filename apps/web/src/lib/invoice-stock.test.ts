import { describe, expect, it } from 'vitest';
import {
  STOCK_SEPARATE, STOCK_UNSAID, emptyInvoiceLine, invoiceEditForm, invoiceFormProblem, invoiceRequest, itemGroups, lineWithWarehouse, movesStock, newInvoiceForm, startingWarehouse,
  type InvoiceDetail, type InvoiceLineForm, type Party,
} from './ar-ap';

const cake = { id: 'cake', code: 'CAKE', name: 'Cake', item_type: 'STOCK', production_role: 'FINISHED_GOOD', inventory_account_id: 'a1300' };
const flour = { id: 'flour', code: 'FLOUR', name: 'Flour', item_type: 'STOCK', production_role: 'RAW_MATERIAL', inventory_account_id: 'a1310' };
const design = { id: 'design', code: 'DESIGN', name: 'Design', item_type: 'SERVICE', production_role: null };
const main = { id: 'main', is_active: true };
const party = { id: 'p1', name: 'Cedar', account_id: 'ar', is_active: true } as Party;
const line = (over: Partial<InvoiceLineForm> = {}): InvoiceLineForm => ({ ...emptyInvoiceLine(), unitPrice: '10', accountId: 'sales', itemId: 'cake', ...over });
const form = (l: InvoiceLineForm) => ({ ...newInvoiceForm('2026-12-10', 'USD'), partyId: 'p1', invoiceNumber: 'I-1', lines: [l] });

describe('stock on an invoice line', () => {
  it('groups the items by what they are', () => {
    const box = { id: 'box', item_type: 'STOCK' };
    expect(itemGroups([design, flour, box, cake]).map((g) => [g.group, g.items.map((i) => i.id)])).toEqual([['finished', ['cake']], ['raw', ['flour']], ['stock', ['box']], ['service', ['design']]]);
  });

  it('starts at the only warehouse, asks when there are several, and has nothing to ask for a service', () => {
    expect(startingWarehouse(cake, [main, { id: 'old', is_active: false }])).toBe('main');
    expect(startingWarehouse(cake, [main, { id: 'side', is_active: true }])).toBe(STOCK_UNSAID);
    expect(startingWarehouse(cake, [])).toBeUndefined();
    expect(startingWarehouse(design, [main])).toBeUndefined();
    expect(startingWarehouse({ ...cake, inventory_account_id: null }, [main])).toBe(STOCK_SEPARATE);
  });

  it('codes goods bought into a warehouse to the item\'s inventory account, and leaves a sale\'s income account', () => {
    const bought = lineWithWarehouse(line({ accountId: 'fees', itemId: 'flour' }), 'main', flour, 'ap');
    expect(bought).toMatchObject({ warehouseId: 'main', accountId: 'a1310' });
    expect(lineWithWarehouse(bought, STOCK_SEPARATE, flour, 'ap')).toMatchObject({ warehouseId: STOCK_SEPARATE, accountId: '' });
    expect(lineWithWarehouse(line(), 'main', cake, 'ar').accountId).toBe('sales');
    expect('warehouseId' in lineWithWarehouse(line({ warehouseId: 'main' }), undefined, design, 'ar')).toBe(false);
  });

  it('asks for a warehouse not chosen yet, and sends only a real one', () => {
    expect(invoiceFormProblem(form(line({ warehouseId: STOCK_UNSAID })), 'ar', [party], 'USD')).toMatchObject({ field: 'line-1-warehouse' });
    expect(invoiceFormProblem(form(line({ warehouseId: 'main' })), 'ar', [party], 'USD')).toBeNull();
    const sent = (warehouseId: string) => invoiceRequest(form(line({ warehouseId })), 'ar', [party], 'USD', 'k').lines[0];
    expect(sent('main')).toMatchObject({ itemId: 'cake', warehouseId: 'main' });
    expect(sent(STOCK_SEPARATE)).not.toHaveProperty('warehouseId');
    expect(movesStock({ warehouseId: STOCK_SEPARATE })).toBe(false);
  });

  it('keeps the warehouse when a draft is edited', () => {
    const invoice = { partyId: 'p1', invoiceNumber: 'I-1', invoiceDate: '2026-12-10', dueDate: '2026-12-31', currency: 'USD', exchangeRate: null, exchangeRateId: null,
      lines: [{ lineNumber: 1, description: null, quantity: '1', unitPrice: '10', taxAmount: '0', lineTotal: '10', accountId: 'sales', itemId: 'cake', warehouseId: 'main' }] } as unknown as InvoiceDetail;
    expect(invoiceEditForm(invoice).lines[0]).toMatchObject({ itemId: 'cake', warehouseId: 'main' });
  });
});
