/**
 * Manufacturing (migration 20261220170000): bills of materials, production orders
 * and the work in progress they hold.
 *
 * Raw materials are issued from a warehouse to an order (Dr work in progress,
 * Cr inventory), unused ones can go back at what they were issued at, and
 * completing the order brings the finished good into stock at the order's actual
 * cost: the materials it holds plus any labour and overhead applied (Cr the
 * conversion cost account). The finished good is then sold like any stock item.
 */
import { readApiError } from './api-error';
import type { Item } from './inventory';

export const PRODUCTION_ROLES = ['RAW_MATERIAL', 'FINISHED_GOOD'] as const;
export type ProductionRole = (typeof PRODUCTION_ROLES)[number];

export const ORDER_STATUSES = ['DRAFT', 'RELEASED', 'COMPLETED', 'CANCELLED'] as const;
export type OrderStatus = (typeof ORDER_STATUSES)[number];

export const PRODUCTION_MOVEMENT_TYPES = ['PRODUCTION_ISSUE', 'PRODUCTION_RETURN', 'PRODUCTION_RECEIPT'] as const;

/** The account types each setting takes (the API checks the same). */
export const WIP_ACCOUNT_TYPES: readonly string[] = ['ASSET'];
export const CONVERSION_ACCOUNT_TYPES: readonly string[] = ['EXPENSE'];

export type ManufacturingAccounts = { wipAccountId: string; conversionAccountId: string | null; updatedBy: string; updatedAt: string };

export type Bom = {
  id: string;
  code: string;
  name: string;
  finished_item_id: string;
  item_code: string;
  item_name: string;
  item_name_ar?: string | null;
  output_quantity: string;
  is_active: boolean;
  line_count?: number;
};

export type BomLine = {
  line_number: number;
  item_id: string;
  item_code: string;
  item_name: string;
  item_name_ar?: string | null;
  uom: string;
  quantity: string;
  scrap_percent: string;
};

export type BomDetail = Bom & { used: boolean; lines: BomLine[] };

export type ProductionOrder = {
  id: string;
  order_number: string;
  bom_id: string;
  bom_code: string;
  finished_item_id: string;
  item_code: string;
  item_name: string;
  item_name_ar?: string | null;
  planned_quantity: string;
  planned_date: string;
  materials_warehouse_id: string;
  materials_warehouse_code: string;
  output_warehouse_id: string;
  output_warehouse_code: string;
  status: OrderStatus;
  notes: string | null;
  produced_quantity: string | null;
  completed_date: string | null;
  material_cost: string | null;
  conversion_cost: string | null;
  finished_value: string | null;
  completion_journal_number: string | null;
  created_by: string;
  released_by: string | null;
  completed_by: string | null;
  cancelled_reason: string | null;
  created_at?: string;
  released_at?: string | null;
  /** The people's names (profile name, else email). */
  created_by_name?: string | null;
  released_by_name?: string | null;
  completed_by_name?: string | null;
  wip_value: string | null;
};

export type OrderLine = {
  line_number: number;
  item_id: string;
  item_code: string;
  item_name: string;
  item_name_ar?: string | null;
  uom: string;
  required_quantity: string;
  issued_quantity: string;
  issued_value: string | null;
  on_hand: string;
  average_cost: string | null;
};

export type OrderMovement = {
  id: string;
  movement_number: string;
  movement_date: string;
  movement_type: string;
  item_code: string;
  quantity: string;
  value_change: string | null;
  journal_number: string | null;
};

export type OrderDetail = ProductionOrder & { lines: OrderLine[]; movements: OrderMovement[] };

export type WipReconciliation = {
  asOfDate: string;
  accountId: string | null;
  orders: Array<{ orderId: string; orderNumber: string; status: string; value: string }>;
  register: string;
  ledger: string;
  difference: string;
  otherEntries: Array<{ journalId: string; journalNumber: string; accountingDate: string; source: string; description: string | null; amount: string }>;
  otherEntriesTotal: string;
  unexplained: string;
};

type Fetch = typeof fetch;
const base = (entityId: string) => `/api/v1/entities/${encodeURIComponent(entityId)}`;
const headers = (token: string | null, json = false): Record<string, string> => ({
  ...(token ? { Authorization: `Bearer ${token}` } : {}),
  ...(json ? { 'Content-Type': 'application/json' } : {}),
});

async function send<T>(fetcher: Fetch, url: string, method: string, token: string | null, body: unknown, fallback: string): Promise<T> {
  const response = await fetcher(url, { method, headers: headers(token, true), body: JSON.stringify(body) });
  if (!response.ok) throw await readApiError(response, fallback);
  return response.json();
}

async function read<T>(fetcher: Fetch, url: string, token: string | null, fallback: string): Promise<T> {
  const response = await fetcher(url, { headers: headers(token), cache: 'no-store' });
  if (!response.ok) throw await readApiError(response, fallback);
  return response.json();
}

// ---------- Accounts ----------

/** The company's manufacturing accounts, or null when none are set yet. */
export async function getManufacturingAccounts(token: string | null, entityId: string, fetcher: Fetch = fetch): Promise<ManufacturingAccounts | null> {
  const response = await fetcher(`${base(entityId)}/manufacturing-accounts`, { headers: headers(token), cache: 'no-store' });
  if (response.status === 404) return null;
  if (!response.ok) throw await readApiError(response, 'Unable to load the manufacturing accounts');
  return response.json();
}

/** conversionAccountId: null clears it; left out, the saved one stays. */
export async function saveManufacturingAccounts(
  token: string | null, entityId: string, input: { wipAccountId: string; conversionAccountId?: string | null }, fetcher: Fetch = fetch,
): Promise<ManufacturingAccounts> {
  return send(fetcher, `${base(entityId)}/manufacturing-accounts`, 'PUT', token, input, 'Unable to save the manufacturing accounts');
}

export async function loadWip(token: string | null, entityId: string, asOfDate: string, fetcher: Fetch = fetch): Promise<WipReconciliation> {
  return read(fetcher, `${base(entityId)}/manufacturing/wip?asOfDate=${encodeURIComponent(asOfDate)}`, token, 'Unable to load work in progress');
}

// ---------- Bills of materials ----------

export type BomRequestLine = { itemId: string; quantity: string; scrapPercent: string };
export type BomBody = { code: string; name: string; finishedItemId: string; outputQuantity: string; lines: BomRequestLine[] };

export async function listBoms(token: string | null, entityId: string, fetcher: Fetch = fetch): Promise<Bom[]> {
  return (await read<{ boms: Bom[] }>(fetcher, `${base(entityId)}/boms`, token, 'Unable to load the bills of materials')).boms;
}

export async function getBom(token: string | null, entityId: string, id: string, fetcher: Fetch = fetch): Promise<BomDetail> {
  return read(fetcher, `${base(entityId)}/boms/${encodeURIComponent(id)}`, token, 'Unable to load the bill of materials');
}

export async function createBom(token: string | null, entityId: string, body: BomBody, fetcher: Fetch = fetch): Promise<BomDetail> {
  return send(fetcher, `${base(entityId)}/boms`, 'POST', token, body, 'Unable to add the bill of materials');
}

/** Name, output and lines change only while no order uses the bill (the API says so); retiring and restoring always. */
export async function updateBom(
  token: string | null, entityId: string, id: string,
  change: { name?: string; outputQuantity?: string; lines?: BomRequestLine[]; isActive?: boolean }, fetcher: Fetch = fetch,
): Promise<BomDetail> {
  return send(fetcher, `${base(entityId)}/boms/${encodeURIComponent(id)}`, 'PATCH', token, change, 'Unable to change the bill of materials');
}

// ---------- Production orders ----------

export type OrderBody = {
  orderNumber: string; bomId: string; quantity: string; plannedDate: string;
  materialsWarehouseId: string; outputWarehouseId: string; notes?: string; idempotencyKey: string;
};

export async function listOrders(token: string | null, entityId: string, fetcher: Fetch = fetch): Promise<ProductionOrder[]> {
  return (await read<{ orders: ProductionOrder[] }>(fetcher, `${base(entityId)}/production-orders`, token, 'Unable to load the production orders')).orders;
}

export async function getOrder(token: string | null, entityId: string, id: string, fetcher: Fetch = fetch): Promise<OrderDetail> {
  return read(fetcher, `${base(entityId)}/production-orders/${encodeURIComponent(id)}`, token, 'Unable to load the production order');
}

export async function createOrder(token: string | null, entityId: string, body: OrderBody, fetcher: Fetch = fetch): Promise<OrderDetail> {
  return send(fetcher, `${base(entityId)}/production-orders`, 'POST', token, body, 'Unable to add the production order');
}

const orderUrl = (entityId: string, id: string, step: string) => `${base(entityId)}/production-orders/${encodeURIComponent(id)}/${step}`;

export async function releaseOrder(token: string | null, entityId: string, id: string, fetcher: Fetch = fetch): Promise<OrderDetail> {
  return send(fetcher, orderUrl(entityId, id, 'release'), 'POST', token, {}, 'Unable to release the production order');
}

export async function cancelOrder(token: string | null, entityId: string, id: string, reason: string, fetcher: Fetch = fetch): Promise<OrderDetail> {
  return send(fetcher, orderUrl(entityId, id, 'cancel'), 'POST', token, { reason }, 'Unable to cancel the production order');
}

export type MaterialLine = { itemId: string; quantity: string };

/** Without lines, everything the order still needs is issued. */
export async function issueMaterials(
  token: string | null, entityId: string, id: string, body: { date: string; lines?: MaterialLine[]; idempotencyKey: string }, fetcher: Fetch = fetch,
): Promise<OrderDetail> {
  return send(fetcher, orderUrl(entityId, id, 'issue'), 'POST', token, body, 'Unable to issue the materials');
}

export async function returnMaterials(
  token: string | null, entityId: string, id: string, body: { date: string; lines: MaterialLine[]; idempotencyKey: string }, fetcher: Fetch = fetch,
): Promise<OrderDetail> {
  return send(fetcher, orderUrl(entityId, id, 'return'), 'POST', token, body, 'Unable to return the materials');
}

export async function completeOrder(
  token: string | null, entityId: string, id: string,
  body: { date: string; producedQuantity: string; conversionCost: string; idempotencyKey: string }, fetcher: Fetch = fetch,
): Promise<OrderDetail> {
  return send(fetcher, orderUrl(entityId, id, 'complete'), 'POST', token, body, 'Unable to complete the production order');
}

// ---------- Pure helpers ----------

/** Stock items the company makes (a bill's output) and stock items it can use (a bill's materials). */
export function productionItems(items: Item[]): { finished: Item[]; materials: Item[] } {
  const usable = items.filter((i) => i.is_active && i.item_type === 'STOCK' && i.valuation_method === 'WEIGHTED_AVERAGE');
  const rank = (i: Item) => (i.production_role === 'RAW_MATERIAL' ? 0 : i.production_role ? 2 : 1);
  return {
    finished: usable.filter((i) => i.production_role === 'FINISHED_GOOD'),
    materials: [...usable].sort((a, b) => rank(a) - rank(b) || a.code.localeCompare(b.code)),
  };
}

/** Quantities are kept to six places (the API's QUANTITY_SCALE); amounts to four. */
const QUANTITY = /^\d+(\.\d{1,6})?$/;
const positive = (text: string) => QUANTITY.test(text.trim()) && Number(text) > 0;
const MILLION = 1_000_000n;

/** A decimal string as millionths (sign kept); anything else, or more than six places, is null. */
function micro(value: string | null | undefined): bigint | null {
  const match = /^(-?)(\d*)(?:\.(\d{0,6}))?$/.exec((value ?? '').trim());
  if (!match || (match[2] === '' && !match[3])) return null;
  const n = BigInt(match[2] || '0') * MILLION + BigInt((match[3] ?? '').padEnd(6, '0') || '0');
  return match[1] ? -n : n;
}

/** Millionths as a plain decimal, trailing zeros dropped. */
function fromMicro(n: bigint): string {
  const sign = n < 0n ? '-' : '';
  const abs = n < 0n ? -n : n;
  return trimQuantity(`${sign}${abs / MILLION}.${(abs % MILLION).toString().padStart(6, '0')}`);
}

/** a / b rounded half away from zero (b > 0). */
const divide = (a: bigint, b: bigint) => (a < 0n ? -((-2n * a + b) / (2n * b)) : (2n * a + b) / (2n * b));

export type BomForm = { code: string; name: string; finishedItemId: string; outputQuantity: string; lines: Array<{ itemId: string; quantity: string; scrapPercent: string }> };
export type BomProblem = 'name' | 'finishedItem' | 'output' | 'noLines' | 'lineItem' | 'lineQuantity' | 'scrap' | 'twice' | 'isOutput';

export const blankBomLine = () => ({ itemId: '', quantity: '', scrapPercent: '0' });
export const blankBom = (): BomForm => ({ code: '', name: '', finishedItemId: '', outputQuantity: '1', lines: [blankBomLine()] });

export function bomForm(bom: BomDetail): BomForm {
  return {
    code: bom.code, name: bom.name, finishedItemId: bom.finished_item_id, outputQuantity: trimQuantity(bom.output_quantity),
    lines: bom.lines.map((l) => ({ itemId: l.item_id, quantity: trimQuantity(l.quantity), scrapPercent: trimQuantity(l.scrap_percent) })),
  };
}

/** The bill as the API takes it, or the first thing wrong with the form. Blank lines are left out. */
export function bomRequest(form: BomForm): { body: BomBody } | { problem: BomProblem; line?: number } {
  if (!form.name.trim()) return { problem: 'name' };
  if (!form.finishedItemId) return { problem: 'finishedItem' };
  if (!positive(form.outputQuantity)) return { problem: 'output' };
  const lines = form.lines.map((l, index) => ({ ...l, index })).filter((l) => l.itemId || l.quantity.trim());
  if (lines.length === 0) return { problem: 'noLines' };
  const seen = new Set<string>();
  for (const line of lines) {
    const n = line.index + 1;
    if (!line.itemId) return { problem: 'lineItem', line: n };
    if (line.itemId === form.finishedItemId) return { problem: 'isOutput', line: n };
    if (seen.has(line.itemId)) return { problem: 'twice', line: n };
    seen.add(line.itemId);
    if (!positive(line.quantity)) return { problem: 'lineQuantity', line: n };
    const scrap = line.scrapPercent.trim() || '0';
    if (!/^\d+(\.\d{1,4})?$/.test(scrap) || Number(scrap) >= 100) return { problem: 'scrap', line: n };
  }
  return {
    body: {
      code: form.code.trim(), name: form.name.trim(), finishedItemId: form.finishedItemId, outputQuantity: form.outputQuantity.trim(),
      lines: lines.map((l) => ({ itemId: l.itemId, quantity: l.quantity.trim(), scrapPercent: l.scrapPercent.trim() || '0' })),
    },
  };
}

/** "12.500000" → "12.5"; for showing quantities and filling forms. */
export function trimQuantity(value: string | null | undefined): string {
  if (value == null || value === '') return '';
  if (!value.includes('.')) return value;
  return value.replace(/0+$/, '').replace(/\.$/, '');
}

/**
 * What an order for `planned` will need of each line, as the API works it out:
 * quantity / (1 - scrap%) scaled from the bill's output, to six places. Shown
 * before the order is added; the API's figure is the one kept.
 */
export function plannedNeeds(bom: Pick<BomDetail, 'output_quantity' | 'lines'>, planned: string): Array<{ itemId: string; quantity: string }> {
  const plannedMicro = micro(planned);
  const output = micro(bom.output_quantity);
  if (plannedMicro === null || output === null || output <= 0n || plannedMicro <= 0n) return [];
  return bom.lines.map((line) => {
    const quantity = micro(line.quantity) ?? 0n;
    const kept = 100n * MILLION - (micro(line.scrap_percent) ?? 0n); // millionths of a percent kept
    // quantity * planned / output * 100% / kept, in millionths.
    return { itemId: line.item_id, quantity: fromMicro(divide(quantity * plannedMicro * 100n * MILLION, output * kept)) };
  });
}

/** What is still to issue of a line (never below zero). */
export function stillToIssue(line: Pick<OrderLine, 'required_quantity' | 'issued_quantity'>): string {
  const left = (micro(line.required_quantity) ?? 0n) - (micro(line.issued_quantity) ?? 0n);
  return fromMicro(left > 0n ? left : 0n);
}

/** True when a line needs more than the warehouse holds. */
export function shortOf(line: Pick<OrderLine, 'required_quantity' | 'issued_quantity' | 'on_hand'>): boolean {
  return (micro(stillToIssue(line)) ?? 0n) > (micro(line.on_hand) ?? 0n);
}

/** The cost of one finished unit (an amount, four places), or null. */
export function unitCost(order: Pick<ProductionOrder, 'finished_value' | 'produced_quantity'>): string | null {
  const value = micro(order.finished_value);
  const produced = micro(order.produced_quantity);
  if (value === null || produced === null || produced <= 0n) return null;
  const perUnit = divide(value * 10_000n, produced); // ten-thousandths
  const sign = perUnit < 0n ? '-' : '';
  const abs = perUnit < 0n ? -perUnit : perUnit;
  return `${sign}${abs / 10_000n}.${(abs % 10_000n).toString().padStart(4, '0')}`;
}

/** Whether an amount or quantity from the API is non-zero. */
export const nonZero = (value: string | null | undefined) => (micro(value) ?? 0n) !== 0n;

/** What each permission lets the person do to an order in its state. */
export function orderActions(
  order: Pick<ProductionOrder, 'status' | 'wip_value'>,
  may: { create: boolean; execute: boolean },
): { release: boolean; cancel: boolean; issue: boolean; returnMaterials: boolean; complete: boolean } {
  // Costs hidden from the reader: what the order holds is not known here, and the API answers.
  const unknown = order.wip_value === null;
  const holds = nonZero(order.wip_value);
  const released = order.status === 'RELEASED';
  return {
    release: may.create && order.status === 'DRAFT',
    cancel: may.create && (order.status === 'DRAFT' || released) && !holds,
    issue: may.execute && released,
    returnMaterials: may.execute && released && (holds || unknown),
    complete: may.execute && released && (holds || unknown),
  };
}

/** The lines typed on the issue/return form as the API takes them; blank or zero quantities are left out. */
export function materialLines(quantities: Record<string, string>): { lines: MaterialLine[] } | { problem: 'quantity'; itemId: string } {
  const lines: MaterialLine[] = [];
  for (const [itemId, text] of Object.entries(quantities)) {
    const typed = text.trim();
    if (!typed || Number(typed) === 0) continue;
    if (!positive(typed)) return { problem: 'quantity', itemId };
    lines.push({ itemId, quantity: typed });
  }
  return { lines };
}
