'use client';

import { SeriesHint } from './SeriesHint';
import { ArrowRightLeft, Download, Plus, Printer, ScrollText } from 'lucide-react';
import Link from 'next/link';
import { errorText } from '../lib/api-error';
import { FormEvent, useEffect, useState } from 'react';
import { formatAmount, isZeroAmount, sumShown } from '../lib/amounts';
import { accountName, postableAccounts, type Account } from '../lib/fx-revaluation';
import {
  INTERNAL_USE, ITEM_ACCOUNT_TYPES, MOVEMENT_TYPES, OTHER_MOVEMENTS, loadSlowStock, slowStockCsv, type SlowStock, type SlowStockLine, PRODUCTION_MOVEMENTS, createWarehouse, updateWarehouse, deliverOrderLine, movableItems, movementRequest, receiveOrderLine, recordMovement, returnOrderLine, returnToSupplier, revaluesStock, unitCostField, updateItem, updateItemAccounts, loadStockValuation, quantityText, stockValuationCsv,
  type StockValuation, type StockValuationItem,
  type IssueCustomer, type Item, type ItemAccountsInput, type Movement, type MovementForm, type MovementProblem, type OrderLineToDeliver, type OrderLineToReceive, type OrderLineToReturn, type ReturnableReceipt, type StockRow, type Warehouse,
} from '../lib/inventory';
import { movementPrintHref } from '../lib/movement-print';
import { slowStockPrintHref } from '../lib/slow-stock-print';
import { valuationPrintHref } from '../lib/valuation-print';
import { today } from '../lib/reconciliation';
import { FormDialog } from './FormDialog';
import { RenameDialog } from './RenameDialog';
import { ScreenMessage } from './ScreenMessage';
import { ListLimit } from './ListLimit';
import { FormProblem } from './FormProblem';
import { problemIn, type Problem } from '../lib/form-problem';
import { useLocale } from './LocaleProvider';
import { useSeries } from './useSeries';
import { CategorySelect } from './ItemCategoriesPanel';
import { categoryPath, inCategory, type ItemCategory } from '../lib/item-categories';

/**
 * The working parts of the inventory screen: warehouses, recording a stock
 * movement, the stock in each warehouse, the movements, and an item's accounts.
 */

type Notify = (text: string, ok: boolean) => void;

const newKey = () => (globalThis.crypto?.randomUUID ? globalThis.crypto.randomUUID() : `${Date.now()}-${Math.random().toString(36).slice(2)}`);

export function WarehousesPanel({ token, entityId, warehouses, canManage, onChanged, notify }: {
  token: string | null; entityId: string; warehouses: Warehouse[] | null; canManage: boolean; onChanged: () => Promise<void>; notify: Notify;
}) {
  const [adding, setAdding] = useState(false);
  const series = useSeries(token, entityId, 'WAREHOUSE', canManage, adding);
  const [busy, setBusy] = useState(false);
  /** The warehouse being renamed, and the name typed so far. */
  const [renaming, setRenaming] = useState<{ id: string; name: string } | null>(null);
  const { t } = useLocale();

  async function change(w: Warehouse, patch: { name?: string; isActive?: boolean }, done: 'stk.wh.renamed' | 'stk.wh.retiredDone' | 'stk.wh.restored') {
    setBusy(true);
    try {
      await updateWarehouse(token, entityId, w.id, patch);
      setRenaming(null);
      notify(t(done, { code: w.code }), true);
      await onChanged();
    } catch (e) {
      notify(errorText(e, t, t('stk.wh.changeFailed')), false);
    } finally {
      setBusy(false);
    }
  }

  async function add(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const code = String(form.get('code') ?? '').trim();
    setBusy(true);
    try {
      const made = await createWarehouse(token, entityId, { code, name: String(form.get('name') ?? '').trim() });
      setAdding(false);
      notify(t('stk.wh.added', { code: made.code }), true);
      await onChanged();
    } catch (e) {
      notify(errorText(e, t, t('stk.wh.failed')), false);
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="panel">
      <div className="panel-head">
        <h2>{t('stk.wh.title')} {warehouses && <span className="tab-count">{warehouses.length}</span>}</h2>
        {canManage && (
          <button className="button secondary" type="button" onClick={() => setAdding(true)}><Plus size={16} aria-hidden="true" /> {t('stk.wh.add')}</button>
        )}
      </div>
      {warehouses && warehouses.length === 0 && <p className="empty">{t('stk.wh.none')}</p>}
      {warehouses && warehouses.length > 0 && (
        <div className="table-wrap">
          <table>
            <thead>
              <tr><th>{t('stk.wh.code')}</th><th>{t('stk.wh.name')}</th><th>{t('stk.wh.status')}</th>{canManage && <th aria-label={t('stk.wh.actions')} />}</tr>
            </thead>
            <tbody>
              {warehouses.map((w) => (
                <tr key={w.id}>
                  <td className="nowrap"><span className="account-code">{w.code}</span></td>
                  <td>
                    {w.name}
                    {renaming?.id === w.id && (
                      <RenameDialog code={w.code} label={t('stk.wh.name')} name={renaming.name} busy={busy} onChange={(name) => setRenaming({ id: w.id, name })}
                        onSave={(name) => void change(w, { name }, 'stk.wh.renamed')} onClose={() => setRenaming(null)} />
                    )}
                  </td>
                  <td><span className={`state ${w.is_active ? 'tone-success' : 'tone-neutral'}`}>{t(w.is_active ? 'stk.wh.active' : 'stk.wh.retired')}</span></td>
                  {canManage && (
                    <td className="row-actions">
                        <>
                          <button className="button secondary" type="button" disabled={busy} onClick={() => setRenaming({ id: w.id, name: w.name })}>{t('stk.wh.rename')}</button>
                          <button className="button secondary" type="button" disabled={busy}
                            onClick={() => void change(w, { isActive: !w.is_active }, w.is_active ? 'stk.wh.retiredDone' : 'stk.wh.restored')}>
                            {t(w.is_active ? 'stk.wh.retire' : 'stk.wh.restore')}
                          </button>
                        </>
                    </td>
                  )}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {adding && (
        <FormDialog title={t('stk.wh.add')} onClose={() => setAdding(false)}>
          <form className="form" onSubmit={(e) => void add(e)}>
            <div className="field"><label htmlFor="wh-code">{t('stk.wh.code')}</label><input id="wh-code" name="code" required={!series} maxLength={50} autoFocus placeholder={series?.next} aria-describedby={series ? 'wh-code-hint' : undefined} />
              <SeriesHint id="wh-code-hint" series={series} /></div>
            <div className="field"><label htmlFor="wh-name">{t('stk.wh.name')}</label><input id="wh-name" name="name" required maxLength={255} /></div>
            <div className="actions">
              <button className="button" type="submit" disabled={busy}>{t('stk.wh.save')}</button>
              <button className="button secondary" type="button" onClick={() => setAdding(false)}>{t('stk.cancel')}</button>
            </div>
          </form>
        </FormDialog>
      )}
    </section>
  );
}

const blankMovement = (): MovementForm => ({
  movementType: 'RECEIPT', movementNumber: '', movementDate: today(), itemId: '', warehouseId: '', toWarehouseId: '',
  direction: 'INCREASE', quantity: '', unitCost: '', orderLineId: '', issueTo: '',
});

/** The field a movement problem is about, where its input has another name. */
const MOVEMENT_FIELD: Partial<Record<MovementProblem, string>> = {
  toWarehouse: 'to', unitCost: 'cost', realisableValue: 'cost', returnLine: 'return-line', issueTo: 'issue-to',
};

export function MovementsPanel({ token, entityId, items, warehouses, movements, orderLines, deliveryLines, returnLines = [], returnableReceipts = [], issueCustomers = [], baseCurrency, canRecord, onRecorded, notify }: {
  token: string | null; entityId: string; items: Item[] | null; warehouses: Warehouse[] | null; movements: Movement[] | null;
  /** Purchase order lines still to receive (empty when the user cannot read orders). */
  orderLines: OrderLineToReceive[];
  /** Sales order lines still to deliver (empty when the user cannot read sales orders). */
  deliveryLines: OrderLineToDeliver[];
  /** Sales order lines with goods delivered and not yet back (empty when the user cannot read sales orders). */
  returnLines?: OrderLineToReturn[]; returnableReceipts?: ReturnableReceipt[];
  /** Who goods can be issued to with no sales order. */
  issueCustomers?: IssueCustomer[]; baseCurrency: string;
  canRecord: boolean; onRecorded: () => Promise<void>; notify: Notify;
}) {
  const [open, setOpen] = useState(false);
  const [form, setForm] = useState<MovementForm>(blankMovement);
  // One key per movement being entered: a retry after a lost answer finds the first one.
  const [key, setKey] = useState(newKey);
  const [problem, setProblem] = useState<Problem | string>('');
  const [busy, setBusy] = useState(false);
  const { t, locale } = useLocale();
  // The stock movement series, read again after each movement recorded so the next number shown is current.
  const series = useSeries(token, entityId, 'STOCK_MOVEMENT', canRecord, key, form.movementDate);
  const movable = movableItems(items ?? []);
  const activeWarehouses = (warehouses ?? []).filter((w) => w.is_active);
  const cost = unitCostField(form);
  const set = (change: Partial<MovementForm>) => setForm((f) => ({ ...f, ...change }));
  const receiving = form.movementType === 'RECEIPT' && orderLines.length > 0;
  const delivering = form.movementType === 'ISSUE' && deliveryLines.length > 0;
  const orderLine = form.movementType === 'RECEIPT' ? orderLines.find((l) => l.id === form.orderLineId) ?? null
    : form.movementType === 'ISSUE' ? deliveryLines.find((l) => l.id === form.orderLineId) ?? null
    : form.movementType === 'RETURN' ? returnLines.find((l) => l.id === form.orderLineId) ?? null : null;
  const customerLabel = (c: IssueCustomer) => `${c.code} · ${locale === 'ar' ? c.name_ar || c.name : c.name}${c.sales_hold_reason === null ? '' : ` (${t('hold.ar.tag')})`}`;
  const heldReason = issueCustomers.find((c) => c.id === form.issueTo)?.sales_hold_reason ?? null;
  const returnLabel = (l: OrderLineToReturn) => t(l.reference_type === 'ar_invoice_line' ? 'stk.mv.returnInvoiceLine' : 'stk.mv.returnLine', {
    order: l.order_number, line: l.line_number, item: l.item_code, left: formatAmount(l.returnable, 0), customer: l.customer_name,
  });
  const receiptLabel = (r: ReturnableReceipt) => t(r.invoice_number ? 'stk.mv.receiptInvoiced' : 'stk.mv.receiptOpen', {
    receipt: r.movement_number, date: r.movement_date, item: r.item_code, left: formatAmount(r.returnable, 0),
    supplier: r.supplier_name ?? '', invoice: r.invoice_number ?? '',
  });
  const deliveryLabel = (l: OrderLineToDeliver) => t('stk.mv.salesLine', {
    order: l.order_number, line: l.line_number, item: l.item_code, left: formatAmount(l.remaining, 0), customer: l.customer_name,
  });
  const lineLabel = (l: OrderLineToReceive) => t('stk.mv.orderLine', {
    order: l.order_number, line: l.line_number, item: l.item_code, left: formatAmount(l.remaining, 0), supplier: l.supplier_name,
  });

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const request = movementRequest(form, key, series !== null);
    notify('', true);
    if ('problem' in request) { setProblem(problemIn(MOVEMENT_FIELD[request.problem] ?? request.problem, t(`stk.mv.problem.${request.problem}`))); return; }
    setProblem('');
    setBusy(true);
    try {
      const recorded = await recordMovement(token, entityId, request.body);
      notify(t('stk.mv.recorded', { number: recorded.movement_number || form.movementNumber.trim() }), true);
      setForm({ ...blankMovement(), movementType: form.movementType, movementDate: form.movementDate, warehouseId: form.warehouseId });
      setKey(newKey());
      setOpen(false);
      await onRecorded();
    } catch (e) {
      setProblem(errorText(e, t, t('stk.mv.failed')));
    } finally {
      setBusy(false);
    }
  }

  const where = (m: Movement) => m.from_warehouse && m.to_warehouse ? `${m.from_warehouse} → ${m.to_warehouse}` : (m.from_warehouse ?? m.to_warehouse ?? '');

  return (
    <section className="panel">
      <div className="panel-head">
        <h2>{t('stk.mv.title')}</h2>
        {canRecord && (
          <button className="button" type="button" disabled={activeWarehouses.length === 0} onClick={() => { setOpen(true); setProblem(''); }}>
            <ArrowRightLeft size={16} aria-hidden="true" /> {t('stk.mv.record')}
          </button>
        )}
      </div>
      {open && (
        <FormDialog title={t('stk.mv.record')} onClose={() => setOpen(false)}>
          <form className="form" onSubmit={(e) => void save(e)} noValidate>
            <div className="field">
              <label htmlFor="mv-type">{t('stk.mv.type')}</label>
              <select id="mv-type" value={form.movementType} onChange={(e) => set({ movementType: e.target.value as MovementForm['movementType'], orderLineId: '', issueTo: '' })}>
                {MOVEMENT_TYPES.map((type) => <option key={type} value={type}>{t(`stk.mv.type.${type}`)}</option>)}
              </select>
            </div>
            {receiving && (
              <div className="field">
                <label htmlFor="mv-order">{t('stk.mv.against')}</label>
                <select id="mv-order" value={form.orderLineId} onChange={(e) => setForm((f) => receiveOrderLine(f, orderLines.find((l) => l.id === e.target.value) ?? null, baseCurrency))}>
                  <option value="">{t('stk.mv.noOrder')}</option>
                  {orderLines.map((l) => <option key={l.id} value={l.id}>{lineLabel(l)}</option>)}
                </select>
              </div>
            )}
            {form.movementType === 'RETURN' && (
              <div className="field">
                <label htmlFor="mv-return-line">{t('stk.mv.returnsFrom')}</label>
                <select id="mv-return-line" value={form.orderLineId} onChange={(e) => setForm((f) => returnOrderLine(f, returnLines.find((l) => l.id === e.target.value) ?? null))}>
                  <option value="">{t('stk.mv.chooseReturnLine')}</option>
                  {returnLines.map((l) => <option key={l.id} value={l.id}>{returnLabel(l)}</option>)}
                </select>
                {returnLines.length === 0 && <p className="muted">{t('stk.mv.noReturnLines')}</p>}
              </div>
            )}
            {form.movementType === 'SUPPLIER_RETURN' && (
              <div className="field">
                <label htmlFor="mv-receipt">{t('stk.mv.sendsBack')}</label>
                <select id="mv-receipt" value={form.orderLineId} onChange={(e) => setForm((f) => returnToSupplier(f, returnableReceipts.find((r) => r.id === e.target.value) ?? null))}>
                  <option value="">{t('stk.mv.chooseReceipt')}</option>
                  {returnableReceipts.map((r) => <option key={r.id} value={r.id}>{receiptLabel(r)}</option>)}
                </select>
                {returnableReceipts.length === 0 && <p className="muted">{t('stk.mv.noReturnableReceipts')}</p>}
              </div>
            )}
            {delivering && (
              <div className="field">
                <label htmlFor="mv-sales-order">{t('stk.mv.delivers')}</label>
                <select id="mv-sales-order" value={form.orderLineId} onChange={(e) => setForm((f) => deliverOrderLine(f, deliveryLines.find((l) => l.id === e.target.value) ?? null))}>
                  <option value="">{t('stk.mv.noSalesOrder')}</option>
                  {deliveryLines.map((l) => <option key={l.id} value={l.id}>{deliveryLabel(l)}</option>)}
                </select>
              </div>
            )}
            {form.movementType === 'ISSUE' && !form.orderLineId && (
              <div className="field">
                <label htmlFor="mv-issue-to">{t('stk.mv.issueTo')}</label>
                <select id="mv-issue-to" value={form.issueTo} onChange={(e) => set({ issueTo: e.target.value })}>
                  <option value="">{t('stk.mv.chooseIssueTo')}</option>
                  <option value={INTERNAL_USE}>{t('stk.mv.internalUse')}</option>
                  {issueCustomers.map((c) => <option key={c.id} value={c.id}>{customerLabel(c)}</option>)}
                </select>
                {heldReason !== null && <p className="error">{t('hold.ar.formWarn', { reason: heldReason })}</p>}
              </div>
            )}
            <div className="field">
              <label htmlFor="mv-item">{t('stk.mv.item')}</label>
              <select id="mv-item" value={form.itemId} disabled={!!orderLine} onChange={(e) => set({ itemId: e.target.value })}>
                <option value="">{t('stk.mv.chooseItem')}</option>
                {movable.map((i) => <option key={i.id} value={i.id}>{i.code} · {i.name}</option>)}
                {orderLine && !movable.some((i) => i.id === orderLine.item_id) && <option value={orderLine.item_id}>{orderLine.item_code} · {orderLine.item_name}</option>}
              </select>
              {items && movable.length === 0 && <p className="error">{t('stk.mv.noItems')}</p>}
            </div>
            <p className="muted full-line">{t(`stk.mv.help.${form.movementType}`)}</p>
            <div className="field"><label htmlFor="mv-number">{t('stk.mv.number')}</label><input id="mv-number" value={form.movementNumber} maxLength={100} onChange={(e) => set({ movementNumber: e.target.value })}
              placeholder={series?.next} aria-describedby={series ? "mv-number-hint" : undefined} />
              {series && <span className="muted" id="mv-number-hint">{t("dseries.leaveEmpty", { next: series.next })}</span>}</div>
            <div className="field"><label htmlFor="mv-date">{t('stk.mv.date')}</label><input id="mv-date" type="date" value={form.movementDate} onChange={(e) => set({ movementDate: e.target.value })} /></div>
            <div className="field">
              <label htmlFor="mv-warehouse">{form.movementType === 'TRANSFER' ? t('stk.mv.from') : t('stk.mv.warehouse')}</label>
              <select id="mv-warehouse" value={form.warehouseId} onChange={(e) => set({ warehouseId: e.target.value })}>
                <option value="">{t('stk.mv.chooseWarehouse')}</option>
                {activeWarehouses.map((w) => <option key={w.id} value={w.id}>{w.code} · {w.name}</option>)}
              </select>
            </div>
            {form.movementType === 'TRANSFER' && (
              <div className="field">
                <label htmlFor="mv-to">{t('stk.mv.to')}</label>
                <select id="mv-to" value={form.toWarehouseId} onChange={(e) => set({ toWarehouseId: e.target.value })}>
                  <option value="">{t('stk.mv.chooseWarehouse')}</option>
                  {activeWarehouses.filter((w) => w.id !== form.warehouseId).map((w) => <option key={w.id} value={w.id}>{w.code} · {w.name}</option>)}
                </select>
              </div>
            )}
            {form.movementType === 'ADJUSTMENT' && (
              <div className="field">
                <label htmlFor="mv-direction">{t('stk.mv.direction')}</label>
                <select id="mv-direction" value={form.direction} onChange={(e) => set({ direction: e.target.value as MovementForm['direction'] })}>
                  <option value="INCREASE">{t('stk.mv.increase')}</option>
                  <option value="DECREASE">{t('stk.mv.decrease')}</option>
                </select>
              </div>
            )}
            <div className="field">
              <label htmlFor="mv-quantity">{form.movementType === 'COUNT' ? t('stk.mv.counted') : revaluesStock(form.movementType) ? t('stk.mv.onHand') : t('stk.mv.quantity')}</label>
              <input id="mv-quantity" type="number" min="0" step="any" inputMode="decimal" value={form.quantity} onChange={(e) => set({ quantity: e.target.value })} />
            </div>
            {cost !== 'none' && (
              <div className="field">
                <label htmlFor="mv-cost">{revaluesStock(form.movementType) ? t('stk.mv.realisableValue') : cost === 'required' ? t('stk.mv.unitCost') : t('stk.mv.unitCostOptional')}</label>
                <input id="mv-cost" type="number" min="0" step="any" inputMode="decimal" value={form.unitCost} onChange={(e) => set({ unitCost: e.target.value })} />
              </div>
            )}
            {orderLine && 'currency' in orderLine && orderLine.currency !== baseCurrency && (
              <p className="muted full-line">{t('stk.mv.orderCurrency', { currency: orderLine.currency, price: formatAmount(orderLine.unit_price), base: baseCurrency })}</p>
            )}
            <FormProblem problem={problem} form="mv" />
            <div className="actions">
              <button className="button" type="submit" disabled={busy}>{t('stk.mv.save')}</button>
              <button className="button secondary" type="button" onClick={() => setOpen(false)}>{t('stk.cancel')}</button>
            </div>
          </form>
        </FormDialog>
      )}
      {movements && movements.length === 0 && <p className="empty">{t('stk.mv.none')}</p>}
      {movements && movements.length > 0 && (
        <div className="table-wrap">
          <table>
            <thead>
              <tr>
                <th>{t('stk.mv.date')}</th><th>{t('stk.mv.number')}</th><th>{t('stk.mv.type')}</th><th>{t('stk.mv.item')}</th>
                <th>{t('stk.mv.colWhere')}</th><th className="number">{t('stk.mv.quantity')}</th><th className="number">{t('stk.mv.unitCost')}</th>
                <th className="number">{t('stk.mv.colValue')}</th><th>{t('stk.mv.colJournal')}</th><th><span className="visually-hidden">{t('mvprint.print')}</span></th>
              </tr>
            </thead>
            <tbody>
              {movements.map((m) => (
                <tr key={m.id}>
                  <td className="nowrap">{m.movement_date}</td><td className="nowrap">{m.movement_number}{m.order_number && <span className="muted"> · {t('stk.mv.forOrder', { order: m.order_number })}</span>}
                    {m.invoice_number && <span className="muted"> · {t('stk.mv.forInvoice', { invoice: m.invoice_number })}</span>}
                    {m.customer_name && <span className="muted"> · {t('stk.mv.forCustomer', { customer: m.customer_name })}</span>}
                    {m.reference_type === INTERNAL_USE && <span className="muted"> · {t('stk.mv.forInternalUse')}</span>}</td>
                  <td>{([...MOVEMENT_TYPES, ...PRODUCTION_MOVEMENTS, ...OTHER_MOVEMENTS] as readonly string[]).includes(m.movement_type) ? t(`stk.mv.type.${m.movement_type as (typeof MOVEMENT_TYPES)[number] | (typeof PRODUCTION_MOVEMENTS)[number] | (typeof OTHER_MOVEMENTS)[number]}`) : m.movement_type}</td>
                  <td><span className="account-code">{m.item_code}</span> {m.item_name}</td>
                  <td>{where(m)}</td>
                  <td className="number">{formatAmount(m.movement_type === 'COUNT' ? m.quantity_change : m.quantity, 0)}</td>
                  <td className="number">{formatAmount(m.unit_cost)}</td>
                  <td className="number">{formatAmount(m.value_change)}</td>
                  <td className="nowrap">{m.journal_number ?? '—'}</td>
                  <td><Link href={movementPrintHref(m.id)} aria-label={t('mvprint.printOne', { number: m.movement_number })}>{t('mvprint.print')}</Link></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {movements && <ListLimit count={movements.length} max={50} />}
    </section>
  );
}

export function StockPanel({ stock, onCard, items = [], categories = [] }: {
  stock: StockRow[] | null; onCard?: ((itemId: string, warehouseId: string) => void) | undefined; items?: Item[]; categories?: ItemCategory[];
}) {
  const { t, locale } = useLocale();
  /** The category the stock is narrowed to; '' is all. */
  const [category, setCategory] = useState('');
  const itemCategory = new Map(items.map((i) => [i.id, i.category_id ?? null]));
  const rows = (stock ?? []).filter((s) => !category || inCategory(categories, itemCategory.get(s.item_id), category));
  return (
    <section className="panel">
      <div className="toolbar">
        <h2>{t('stk.st.title')}</h2>
        {stock && stock.length > 0 && categories.length > 0 && (
          <select aria-label={t('icat.filterStock')} value={category} onChange={(e) => setCategory(e.target.value)}>
            <option value="">{t('icat.all')}</option>
            {categories.map((c) => <option key={c.id} value={c.id}>{categoryPath(categories, c.id, locale)}</option>)}
          </select>
        )}
      </div>
      {stock && stock.length === 0 && <p className="empty">{t('stk.st.none')}</p>}
      {stock && stock.length > 0 && rows.length === 0 && <p className="empty">{t('stk.noMatch')}</p>}
      {stock && rows.length > 0 && (
        <div className="table-wrap">
          <table>
            <thead>
              <tr>
                <th>{t('stk.mv.item')}</th><th>{t('stk.mv.warehouse')}</th><th className="number">{t('stk.mv.quantity')}</th>
                <th className="number">{t('stk.st.average')}</th><th className="number">{t('stk.mv.colValue')}</th>
                {onCard && <th><span className="visually-hidden">{t('scard.column')}</span></th>}
              </tr>
            </thead>
            <tbody>
              {rows.map((s) => (
                <tr key={`${s.item_id}-${s.warehouse_id}`}>
                  <td><span className="account-code">{s.item_code}</span> {s.item_name}</td><td>{s.warehouse_code} · {s.warehouse_name}</td>
                  <td className="number">{formatAmount(s.quantity, 0)}</td><td className="number">{formatAmount(s.average_cost)}</td>
                  <td className="number">{formatAmount(s.value)}</td>
                  {onCard && (
                    <td className="item-actions">
                      <button type="button" className="icon-button" onClick={() => onCard(s.item_id, s.warehouse_id)}
                        aria-label={t('scard.open', { item: s.item_code, warehouse: s.warehouse_code })} title={t('scard.open', { item: s.item_code, warehouse: s.warehouse_code })}>
                        <ScrollText size={16} aria-hidden="true" />
                      </button>
                    </td>
                  )}
                </tr>
              ))}
            </tbody>
            {category && (
              <tfoot>
                <tr>
                  <th scope="row" colSpan={4}>{t('icat.stockTotal', { category: categoryPath(categories, category, locale) })}</th>
                  <td className="number"><strong>{formatAmount(sumShown(rows.map((s) => s.value)))}</strong></td>
                  {onCard && <td />}
                </tr>
              </tfoot>
            )}
          </table>
        </div>
      )}
    </section>
  );
}

const ACCOUNT_FIELDS = [
  { field: 'inventoryAccountId', column: 'inventory_account_id', label: 'stk.ia.inventory' },
  { field: 'cogsAccountId', column: 'cogs_account_id', label: 'stk.ia.cogs' },
  { field: 'salesAccountId', column: 'sales_account_id', label: 'stk.ia.sales' },
] as const;

/** Account selects for an item: the create form's, or an item's being edited. */
export function ItemAccountFields({ accounts, value, onChange, lockInventory, idPrefix }: {
  accounts: Account[] | null; value: ItemAccountsInput; onChange: (value: ItemAccountsInput) => void; lockInventory?: boolean; idPrefix: string;
}) {
  const { t, locale } = useLocale();
  return (
    <>
      {ACCOUNT_FIELDS.map(({ field, label }) => {
        const types: readonly string[] = ITEM_ACCOUNT_TYPES[field];
        const locked = field === 'inventoryAccountId' && lockInventory;
        return (
          <div className="field" key={field}>
            <label htmlFor={`${idPrefix}-${field}`}>{t(label)}</label>
            <select id={`${idPrefix}-${field}`} value={value[field] ?? ''} disabled={locked}
              onChange={(e) => onChange({ ...value, [field]: e.target.value || null })}>
              <option value="">{t('stk.ia.none')}</option>
              {postableAccounts((accounts ?? []).filter((a) => types.includes(a.accountType) || a.id === value[field]), undefined, value[field])
                .map((a) => <option key={a.id} value={a.id}>{accountName(a, locale)}</option>)}
            </select>
            {locked && <p className="muted">{t('stk.ia.locked')}</p>}
          </div>
        );
      })}
    </>
  );
}

/** Whether a stock item is a raw material, a finished good (a bill's output) or neither. */
export function ProductionRoleField({ id, value, onChange, name }: { id: string; value?: string; onChange?: (value: string) => void; name?: string }) {
  const { t } = useLocale();
  return (
    <div className="field">
      <label htmlFor={id}>{t('stk.role')}</label>
      <select id={id} name={name} {...(onChange ? { value: value ?? '', onChange: (e) => onChange(e.target.value) } : { defaultValue: '' })}>
        <option value="">{t('stk.role.none')}</option>
        <option value="RAW_MATERIAL">{t('stk.role.RAW_MATERIAL')}</option>
        <option value="FINISHED_GOOD">{t('stk.role.FINISHED_GOOD')}</option>
      </select>
    </div>
  );
}

export const itemAccountsOf = (item: Item): ItemAccountsInput => ({
  inventoryAccountId: item.inventory_account_id ?? null, cogsAccountId: item.cogs_account_id ?? null, salesAccountId: item.sales_account_id ?? null,
});

export function ItemAccountsEditor({ token, entityId, item, accounts, categories = [], onDone, notify }: {
  token: string | null; entityId: string; item: Item; accounts: Account[] | null; categories?: ItemCategory[]; onDone: (saved: boolean) => Promise<void> | void; notify: Notify;
}) {
  const [category, setCategory] = useState<string>(item.category_id ?? '');
  const [value, setValue] = useState<ItemAccountsInput>(() => itemAccountsOf(item));
  const [role, setRole] = useState<string>(item.production_role ?? '');
  const isStock = item.item_type === 'STOCK';
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const { t } = useLocale();

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setBusy(true);
    setError('');
    try {
      // An item that has moved keeps its inventory account: send only what may change.
      const { inventoryAccountId, ...rest } = value;
      await updateItemAccounts(token, entityId, item.id, item.has_movements ? rest : { inventoryAccountId, ...rest });
      const roleChanged = isStock && role !== (item.production_role ?? '');
      const categoryChanged = category !== (item.category_id ?? '');
      if (roleChanged || categoryChanged) {
        await updateItem(token, entityId, item.id, {
          ...(roleChanged ? { productionRole: role === 'RAW_MATERIAL' || role === 'FINISHED_GOOD' ? role : null } : {}),
          ...(categoryChanged ? { categoryId: category || null } : {}),
        });
      }
      notify(t('stk.ia.saved', { code: item.code }), true);
      await onDone(true);
    } catch (e) {
      setError(errorText(e, t, t('stk.ia.failed')));
    } finally {
      setBusy(false);
    }
  }

  return (
    <FormDialog title={t('stk.ia.title', { code: item.code })} onClose={() => void onDone(false)}>
      <p className="muted">{t('stk.ia.intro')}</p>
      <form className="form" onSubmit={(e) => void save(e)}>
        <ItemAccountFields accounts={accounts} value={value} onChange={setValue} lockInventory={Boolean(item.has_movements)} idPrefix="ia" />
        {isStock && <ProductionRoleField id="ia-role" value={role} onChange={setRole} />}
        <CategorySelect id="ia-category" categories={categories} value={category} onChange={setCategory} />
        {error && <p className="error full-line" role="alert">{error}</p>}
        <div className="actions">
          <button className="button" type="submit" disabled={busy}>{t('stk.ia.save')}</button>
          <button className="button secondary" type="button" onClick={() => void onDone(false)}>{t('stk.cancel')}</button>
        </div>
      </form>
    </FormDialog>
  );
}

/**
 * The company's stock for a window: each item's opening, what came in and
 * went out, and what was left, at weighted average cost, by inventory account.
 */
export function StockValuationPanel({ token, entityId }: { token: string | null; entityId: string }) {
  const { locale, t } = useLocale();
  const [fromDate, setFromDate] = useState(() => `${today().slice(0, 7)}-01`);
  const [toDate, setToDate] = useState(() => today());
  const [valuation, setValuation] = useState<StockValuation | null>(null);
  const [error, setError] = useState('');

  useEffect(() => {
    if (!fromDate || !toDate) return;
    let current = true;
    loadStockValuation(token, entityId, fromDate, toDate).then(
      (loaded) => { if (current) { setValuation(loaded); setError(''); } },
      (e: unknown) => { if (current) { setValuation(null); setError(errorText(e, t, t('fail.loadTheStockValuation'))); } },
    );
    return () => { current = false; };
  }, [token, entityId, fromDate, toDate, t]);

  const itemName = (i: StockValuationItem) => (locale === 'ar' ? i.nameAr || i.name : i.name);
  function exportCsv() {
    if (!valuation) return;
    const head = [t('stk.val.account'), t('stk.val.code'), t('stk.mv.item'), t('stk.val.openingQty'), t('stk.val.openingValue'), t('stk.val.inQty'), t('stk.val.inValue'),
      t('stk.val.outQty'), t('stk.val.outValue'), t('stk.val.closingQty'), t('stk.val.closingValue'), t('stk.st.average')];
    const blob = new globalThis.Blob([String.fromCharCode(0xfeff), stockValuationCsv(valuation, head, itemName, t('rep.total'))], { type: 'text/csv;charset=utf-8' });
    const url = globalThis.URL.createObjectURL(blob);
    const link = globalThis.document.createElement('a');
    link.href = url;
    link.download = `stock-valuation_${valuation.fromDate}_${valuation.toDate}.csv`;
    link.click();
    globalThis.URL.revokeObjectURL(url);
  }

  return (
    <section className="panel stock-valuation">
      <div className="panel-head">
        <h2>{t('stk.val.title')}</h2>
        <div className="inline-form">
          <label htmlFor="sv-from">{t('rep.from')}</label>
          <input id="sv-from" type="date" required value={fromDate} onChange={(e) => setFromDate(e.target.value)} />
          <label htmlFor="sv-to">{t('rep.to')}</label>
          <input id="sv-to" type="date" required value={toDate} onChange={(e) => setToDate(e.target.value)} />
          <button type="button" className="button secondary" disabled={!valuation} onClick={exportCsv}><Download size={16} aria-hidden="true" /> {t('report.exportCsv')}</button>
          {valuation && fromDate <= toDate && (
            <Link className="button secondary" href={valuationPrintHref(fromDate, toDate)}><Printer size={16} aria-hidden="true" /> {t('report.print')}</Link>
          )}
        </div>
      </div>
      <ScreenMessage text={error} />
      {valuation && <>
        <p className="muted">{t('stk.val.intro')} {t('cash.currency', { currency: valuation.currency })}</p>
        {valuation.accounts.length === 0 ? <p className="empty">{t('stk.val.empty')}</p> : (
          <div className="table-wrap">
            <table className="valuation-table">
              <thead>
                <tr className="group-head">
                  <th />
                  <th colSpan={2} className="center">{t('stk.val.opening')}</th>
                  <th colSpan={2} className="center">{t('stk.val.in')}</th>
                  <th colSpan={2} className="center">{t('stk.val.out')}</th>
                  <th colSpan={3} className="center">{t('stk.val.closing')}</th>
                </tr>
                <tr>
                  <th>{t('stk.mv.item')}</th>
                  <th className="number">{t('stk.mv.quantity')}</th><th className="number">{t('stk.mv.colValue')}</th>
                  <th className="number">{t('stk.mv.quantity')}</th><th className="number">{t('stk.mv.colValue')}</th>
                  <th className="number">{t('stk.mv.quantity')}</th><th className="number">{t('stk.mv.colValue')}</th>
                  <th className="number">{t('stk.mv.quantity')}</th><th className="number">{t('stk.st.average')}</th><th className="number">{t('stk.mv.colValue')}</th>
                </tr>
              </thead>
              {valuation.accounts.map((a) => (
                <tbody key={a.accountId ?? 'none'}>
                  <tr className="valuation-account">
                    <th colSpan={10} scope="rowgroup">{a.code ? <><span className="account-code">{a.code}</span> {a.name}</> : t('stk.val.noAccount')}</th>
                  </tr>
                  {a.items.map((i) => (
                    <tr key={i.itemId}>
                      <td><span className="account-code">{i.code}</span> {itemName(i)}</td>
                      <td className="number">{quantityText(i.openingQuantity)}</td><td className="number">{formatAmount(i.openingValue)}</td>
                      <td className="number">{quantityText(i.inQuantity)}</td><td className="number">{formatAmount(i.inValue)}</td>
                      <td className="number">{quantityText(i.outQuantity)}</td><td className="number">{formatAmount(i.outValue)}</td>
                      <td className="number">{quantityText(i.closingQuantity)}</td><td className="number">{i.averageCost ? formatAmount(i.averageCost) : '—'}</td>
                      <td className="number strong">{formatAmount(i.closingValue)}</td>
                    </tr>
                  ))}
                  <tr className="valuation-subtotal">
                    <td>{t('stk.val.accountTotal')}</td>
                    <td /><td className="number">{formatAmount(a.openingValue)}</td>
                    <td /><td className="number">{formatAmount(a.inValue)}</td>
                    <td /><td className="number">{formatAmount(a.outValue)}</td>
                    <td /><td /><td className="number strong">{formatAmount(a.closingValue)}</td>
                  </tr>
                </tbody>
              ))}
              <tfoot>
                <tr>
                  <th>{t('rep.total')}</th>
                  <th /><th className="number">{formatAmount(valuation.totals.openingValue)}</th>
                  <th /><th className="number">{formatAmount(valuation.totals.inValue)}</th>
                  <th /><th className="number">{formatAmount(valuation.totals.outValue)}</th>
                  <th /><th /><th className="number">{formatAmount(valuation.totals.closingValue)}</th>
                </tr>
              </tfoot>
            </table>
          </div>
        )}
      </>}
    </section>
  );
}

/**
 * Stock on hand that has not gone out of its warehouse for a number of days:
 * where to look for stock worth less than it cost (a write-down).
 */
export function SlowStockPanel({ token, entityId }: { token: string | null; entityId: string }) {
  const { locale, t } = useLocale();
  const [days, setDays] = useState('90');
  const [slow, setSlow] = useState<SlowStock | null>(null);
  const [error, setError] = useState('');
  const dayCount = /^\d{1,4}$/.test(days) ? Number(days) : null;

  useEffect(() => {
    if (dayCount === null) return;
    let current = true;
    loadSlowStock(token, entityId, today(), dayCount).then(
      (loaded) => { if (current) { setSlow(loaded); setError(''); } },
      (e: unknown) => { if (current) { setSlow(null); setError(errorText(e, t, t('fail.loadSlowStock'))); } },
    );
    return () => { current = false; };
  }, [token, entityId, dayCount, t]);

  const itemName = (l: SlowStockLine) => (locale === 'ar' ? l.nameAr || l.name : l.name);
  const warehouseName = (l: SlowStockLine) => (locale === 'ar' ? l.warehouseNameAr || l.warehouseName : l.warehouseName);
  function exportCsv() {
    if (!slow) return;
    const head = [t('stk.mv.warehouse'), t('stk.val.code'), t('stk.mv.item'), t('stk.mv.quantity'), t('stk.st.average'), t('stk.mv.colValue'),
      t('stk.slow.writtenDown'), t('stk.slow.lastOut'), t('stk.slow.firstIn'), t('stk.slow.idleDays')];
    const blob = new globalThis.Blob([String.fromCharCode(0xfeff), slowStockCsv(slow, head, itemName, t('rep.total'))], { type: 'text/csv;charset=utf-8' });
    const url = globalThis.URL.createObjectURL(blob);
    const link = globalThis.document.createElement('a');
    link.href = url;
    link.download = `slow-moving-stock_${slow.asOfDate}_${slow.days}.csv`;
    link.click();
    globalThis.URL.revokeObjectURL(url);
  }

  return (
    <section className="panel slow-stock">
      <div className="panel-head">
        <h2>{t('stk.slow.title')}</h2>
        <div className="inline-form">
          <label htmlFor="slow-days">{t('stk.slow.days')}</label>
          <input id="slow-days" type="number" min="0" max="3650" step="1" inputMode="numeric" value={days} onChange={(e) => setDays(e.target.value)} />
          <button type="button" className="button secondary" disabled={!slow} onClick={exportCsv}><Download size={16} aria-hidden="true" /> {t('report.exportCsv')}</button>
          {slow && <Link className="button secondary" href={slowStockPrintHref(slow.asOfDate, slow.days)}><Printer size={16} aria-hidden="true" /> {t('report.print')}</Link>}
        </div>
      </div>
      {dayCount === null && <p className="error" role="alert">{t('stk.slow.badDays')}</p>}
      <ScreenMessage text={error} />
      {slow && <>
        <p className="muted">{t('stk.slow.intro', { days: String(slow.days) })} {t('cash.currency', { currency: slow.currency })}</p>
        {slow.lines.length === 0 ? <p className="empty">{t('stk.slow.empty')}</p> : (
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>{t('stk.mv.item')}</th><th>{t('stk.mv.warehouse')}</th>
                  <th className="number">{t('stk.mv.quantity')}</th><th className="number">{t('stk.st.average')}</th><th className="number">{t('stk.mv.colValue')}</th>
                  <th className="number">{t('stk.slow.writtenDown')}</th><th>{t('stk.slow.lastOut')}</th><th className="number">{t('stk.slow.idleDays')}</th>
                </tr>
              </thead>
              <tbody>
                {slow.lines.map((l) => (
                  <tr key={`${l.warehouseId}:${l.itemId}`}>
                    <td><span className="account-code">{l.code}</span> {itemName(l)}</td>
                    <td>{warehouseName(l)}</td>
                    <td className="number">{quantityText(l.quantity)}</td>
                    <td className="number">{formatAmount(l.averageCost)}</td>
                    <td className="number strong">{formatAmount(l.value)}</td>
                    <td className="number">{isZeroAmount(l.writtenDown) ? '—' : formatAmount(l.writtenDown)}</td>
                    <td className="last-out">{l.lastOut ?? (l.firstIn ? t('stk.slow.neverOut', { date: l.firstIn }) : '—')}</td>
                    <td className="number">{l.idleDays}</td>
                  </tr>
                ))}
              </tbody>
              <tfoot>
                <tr>
                  <th colSpan={4}>{t('rep.total')}</th>
                  <th className="number">{formatAmount(slow.totalValue)}</th>
                  <th className="number">{formatAmount(slow.totalWrittenDown)}</th>
                  <th colSpan={2} />
                </tr>
              </tfoot>
            </table>
          </div>
        )}
      </>}
    </section>
  );
}
