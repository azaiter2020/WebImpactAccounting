import { describe, expect, it } from 'vitest';
import type { Item } from './inventory';
import {
  blankBom, bomForm, bomRequest, materialLines, orderActions, plannedNeeds, productionItems, shortOf, stillToIssue, trimQuantity, unitCost,
  type BomDetail,
} from './manufacturing';

const item = (code: string, change: Partial<Item> = {}): Item => ({
  id: code, code, name: code, item_type: 'STOCK', valuation_method: 'WEIGHTED_AVERAGE', standard_cost: '0', is_active: true, base_uom: 'EA', ...change,
});

describe('production items', () => {
  it('offers only finished goods as a bill output and raw materials first as its materials', () => {
    const { finished, materials } = productionItems([
      item('CAKE', { production_role: 'FINISHED_GOOD' }), item('PACK'), item('FLOUR', { production_role: 'RAW_MATERIAL' }),
      item('SERV', { item_type: 'SERVICE' }), item('OLD', { is_active: false, production_role: 'RAW_MATERIAL' }), item('FIFO', { valuation_method: 'FIFO' }),
    ]);
    expect(finished.map((i) => i.code)).toEqual(['CAKE']);
    expect(materials.map((i) => i.code)).toEqual(['FLOUR', 'PACK', 'CAKE']);
  });
});

describe('bill of materials form', () => {
  const ok = { code: ' B1 ', name: 'Cake', finishedItemId: 'CAKE', outputQuantity: '10', lines: [
    { itemId: 'FLOUR', quantity: '2.5', scrapPercent: '' }, { itemId: '', quantity: '', scrapPercent: '0' },
  ] };

  it('sends the bill, leaving out blank lines and taking blank scrap as 0', () => {
    expect(bomRequest(ok)).toEqual({ body: {
      code: 'B1', name: 'Cake', finishedItemId: 'CAKE', outputQuantity: '10', lines: [{ itemId: 'FLOUR', quantity: '2.5', scrapPercent: '0' }],
    } });
  });

  it('says what is wrong, and on which line', () => {
    expect(bomRequest(blankBom())).toEqual({ problem: 'name' });
    expect(bomRequest({ ...ok, outputQuantity: '0' })).toEqual({ problem: 'output' });
    expect(bomRequest({ ...ok, lines: [] })).toEqual({ problem: 'noLines' });
    expect(bomRequest({ ...ok, lines: [{ itemId: 'CAKE', quantity: '1', scrapPercent: '0' }] })).toEqual({ problem: 'isOutput', line: 1 });
    expect(bomRequest({ ...ok, lines: [ok.lines[0]!, { itemId: 'FLOUR', quantity: '1', scrapPercent: '0' }] })).toEqual({ problem: 'twice', line: 2 });
    expect(bomRequest({ ...ok, lines: [{ itemId: 'FLOUR', quantity: '1.0000001', scrapPercent: '0' }] })).toEqual({ problem: 'lineQuantity', line: 1 });
    expect(bomRequest({ ...ok, lines: [{ itemId: 'FLOUR', quantity: '1', scrapPercent: '100' }] })).toEqual({ problem: 'scrap', line: 1 });
    expect(bomRequest({ ...ok, lines: [{ itemId: '', quantity: '3', scrapPercent: '0' }] })).toEqual({ problem: 'lineItem', line: 1 });
  });

  it('fills the form from a saved bill with trailing zeros dropped', () => {
    const bom = { code: 'B1', name: 'Cake', finished_item_id: 'CAKE', output_quantity: '10.0000',
      lines: [{ item_id: 'FLOUR', quantity: '2.5000', scrap_percent: '0.0000' }] } as unknown as BomDetail;
    expect(bomForm(bom)).toEqual({ code: 'B1', name: 'Cake', finishedItemId: 'CAKE', outputQuantity: '10', lines: [{ itemId: 'FLOUR', quantity: '2.5', scrapPercent: '0' }] });
  });
});

describe('quantities', () => {
  it('trims trailing zeros', () => {
    expect(trimQuantity('12.5000')).toBe('12.5');
    expect(trimQuantity('3.0000')).toBe('3');
    expect(trimQuantity('40')).toBe('40');
    expect(trimQuantity(null)).toBe('');
  });

  it('works out what an order will need as the API does: scaled from the batch, grossed up for scrap', () => {
    const bom = { output_quantity: '1.0000', lines: [
      { item_id: 'FLOUR', quantity: '2.0000', scrap_percent: '20.0000' },
      { item_id: 'EGG', quantity: '1.0000', scrap_percent: '0.0000' },
    ] } as unknown as BomDetail;
    expect(plannedNeeds(bom, '10')).toEqual([{ itemId: 'FLOUR', quantity: '25' }, { itemId: 'EGG', quantity: '10' }]);
    const third = { output_quantity: '3', lines: [{ item_id: 'X', quantity: '1', scrap_percent: '0' }] } as unknown as BomDetail;
    expect(plannedNeeds(third, '1')).toEqual([{ itemId: 'X', quantity: '0.333333' }]);
    expect(plannedNeeds(bom, 'abc')).toEqual([]);
  });

  it('says what is left to issue and whether stock is short', () => {
    expect(stillToIssue({ required_quantity: '25.0000', issued_quantity: '10.0000' })).toBe('15');
    expect(stillToIssue({ required_quantity: '5.0000', issued_quantity: '6.0000' })).toBe('0');
    expect(shortOf({ required_quantity: '25', issued_quantity: '10', on_hand: '14.9999' })).toBe(true);
    expect(shortOf({ required_quantity: '25', issued_quantity: '10', on_hand: '15' })).toBe(false);
  });

  it('works out the cost of one finished unit', () => {
    expect(unitCost({ finished_value: '200.0000', produced_quantity: '40.0000' })).toBe('5.0000');
    expect(unitCost({ finished_value: '100', produced_quantity: '3' })).toBe('33.3333');
    expect(unitCost({ finished_value: null, produced_quantity: null })).toBeNull();
  });

  it('reads typed issue and return lines', () => {
    expect(materialLines({ A: '2', B: '', C: '0' })).toEqual({ lines: [{ itemId: 'A', quantity: '2' }] });
    expect(materialLines({ A: '-1' })).toEqual({ problem: 'quantity', itemId: 'A' });
  });
});

describe('order steps', () => {
  const both = { create: true, execute: true };
  it('releases and cancels drafts, works released orders and cancels only one holding nothing', () => {
    expect(orderActions({ status: 'DRAFT', wip_value: '0' }, both)).toEqual({ release: true, cancel: true, issue: false, returnMaterials: false, complete: false });
    expect(orderActions({ status: 'RELEASED', wip_value: '0.0000' }, both)).toEqual({ release: false, cancel: true, issue: true, returnMaterials: false, complete: false });
    expect(orderActions({ status: 'RELEASED', wip_value: '158.0000' }, both)).toEqual({ release: false, cancel: false, issue: true, returnMaterials: true, complete: true });
    // Costs hidden: what the order holds is unknown, so each step is offered and the API answers.
    expect(orderActions({ status: 'RELEASED', wip_value: null }, both)).toEqual({ release: false, cancel: true, issue: true, returnMaterials: true, complete: true });
    expect(orderActions({ status: 'COMPLETED', wip_value: '0' }, both)).toEqual({ release: false, cancel: false, issue: false, returnMaterials: false, complete: false });
  });

  it('follows the permissions: planners release and cancel, the floor issues and completes', () => {
    expect(orderActions({ status: 'DRAFT', wip_value: '0' }, { create: false, execute: true }).release).toBe(false);
    expect(orderActions({ status: 'RELEASED', wip_value: '5' }, { create: true, execute: false })).toMatchObject({ issue: false, complete: false });
  });
});
