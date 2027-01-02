'use client';

import { ClipboardList, Plus, Printer } from 'lucide-react';
import Link from 'next/link';
import { FormEvent, useEffect, useState } from 'react';
import { FormDialog } from './FormDialog';
import { ScreenMessage } from './ScreenMessage';
import { EmptyState } from './EmptyState';
import { OrderBookPanel } from './OrderBookPanel';
import { OrderLinesEditor } from './OrderLinesEditor';
import { usePriceLookup } from './usePriceLookup';
import { useSeries } from './useSeries';
import { useRecordInAddress } from './useRecordInAddress';
import { RecordDialog } from './RecordDialog';
import { useLastPrices } from './useLastPrices';
import { lastPriceMap } from '../lib/item-prices';
import { LoadProblem } from './LoadProblem';
import { useLocale } from './LocaleProvider';
import { PartyHoldNote } from './PartyHold';
import { PageHeader } from './PageHeader';
import { RecordHistory } from './RecordHistory';
import { AttachmentsPanel } from './AttachmentsPanel';
import { SessionNotice } from './SessionNotice';
import { useSession } from './SessionProvider';
import { Sidebar } from './Sidebar';
import { can } from '../lib/access';
import { errorText, hasMessage } from '../lib/api-error';
import { formatAmount } from '../lib/amounts';
import { listParties, type Kind, type Party } from '../lib/ar-ap';
import { listCurrencies, type Currency } from '../lib/currencies';
import { listWarehouses, type Warehouse } from '../lib/inventory';
import {
  createOrder, endAction, endOrder, getOrder, leftToInvoice, orderEditForm, updateOrder, listOrderItems, listOrders, newOrderForm, orderFormProblem, orderFormTotals, orderRequest, setDeliveryDate,
  type Order, type OrderDetail, type OrderForm, type OrderItem,
} from '../lib/orders';
import { localToday } from '../lib/periods';
import { fillEmptyPrices, priceMap, priceNote } from '../lib/price-lists';
import { deliveryNoteHref } from '../lib/delivery-note';
import { orderPrintHref } from '../lib/order-print';
import { listEntities } from '../lib/session';
import { useLoads } from '../lib/use-loads';
import { FormProblem } from './FormProblem';

const newKey = () => globalThis.crypto?.randomUUID?.() ?? `ord-${Date.now()}-${Math.random().toString(36).slice(2)}`;

/** Sales orders (kind 'ar') or purchase orders ('ap'): what was ordered, from or for whom, at what price. They post nothing. */
export function OrdersScreen({ kind }: { kind: Kind }) {
  const { token, entityId, access } = useSession();
  const { locale, t: tr } = useLocale();
  const screen = kind === 'ar' ? 'ar-orders' : 'ap-orders';
  /** A company without stock has none. */
  const hasWarehouses = can(access, 'readWarehouses');
  const canCreate = can(access, kind === 'ar' ? 'createSalesOrder' : 'createPurchaseOrder');
  const [baseCurrency, setBaseCurrency] = useState('');
  const [parties, setParties] = useState<Party[]>([]);
  const [items, setItems] = useState<OrderItem[]>([]);
  const [warehouses, setWarehouses] = useState<Warehouse[]>([]);
  const [currencies, setCurrencies] = useState<Currency[]>([]);
  const [orders, setOrders] = useState<Order[] | null>(null);
  const [partyFilter, setPartyFilter] = useState('');
  const [form, setForm] = useState<OrderForm | null>(null);
  const [formKey, setFormKey] = useState(newKey);
  /** The order the form changes, or null for a new one. */
  const [editing, setEditing] = useState<OrderDetail | null>(null);
  const [submitted, setSubmitted] = useState(false);
  const [selected, setSelected] = useState<OrderDetail | null>(null);
  const [busy, setBusy] = useState(false);
  const [confirmEnd, setConfirmEnd] = useState(false);
  const [showBook, setShowBook] = useState(false);
  const [dateEdit, setDateEdit] = useState<string | null>(null);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');

  const loads = useLoads();
  const { watch } = loads;

  useEffect(() => {
    if (!token || !entityId) return;
    let current = true;
    const keep = <T,>(set: (v: T) => void) => (v: T) => { if (current) set(v); };
    watch('listEntities', listEntities(token).then((entities) => { if (current) setBaseCurrency(entities.find((e) => e.id === entityId)?.baseCurrency ?? ''); }));
    watch('listParties', listParties(token, entityId, kind).then(keep(setParties)));
    watch('listOrderItems', listOrderItems(token, entityId).then(keep(setItems)));
    if (hasWarehouses) watch('listWarehouses', listWarehouses(token, entityId).then(keep(setWarehouses)));
    watch('listCurrencies', listCurrencies(token).then(keep(setCurrencies)));
    listOrders(token, entityId, kind).then(keep(setOrders), (e: unknown) => { if (current) setError(errorText(e, tr, tr('fail.loadTheOrders'))); });
    return () => { current = false; };
  }, [token, entityId, kind, hasWarehouses, tr, watch]);

  // An order named in the address (from its printout or a requisition) opens on load.
  useRecordInAddress(Boolean(token && entityId), (id) => {
    getOrder(token, entityId, kind, id).then(setSelected, () => { /* Then the list shows. */ });
  });

  async function open(id: string) {
    setDateEdit(null);
    setError('');
    setConfirmEnd(false);
    try {
      setSelected(await getOrder(token, entityId, kind, id));
    } catch (e) {
      setError(errorText(e, tr, tr('fail.loadTheOrder')));
    }
  }

  // The order series, read again after each save so the next number shown is current.
  const series = useSeries(token, entityId, kind === 'ar' ? 'SALES_ORDER' : 'PURCHASE_ORDER', canCreate, formKey, form?.orderDate);
  const numbered = !editing && series !== null;
  const problem = form ? orderFormProblem(form, kind, locale, numbered) : null;
  const totals = form ? orderFormTotals(form) : null;
  const edit = (change: Partial<OrderForm>) => setForm((f) => (f ? { ...f, ...change } : f));
  // The customer's price list: lines start at its prices (a price arriving late fills lines still without one).
  const lookup = usePriceLookup(token, entityId, kind === 'ar' && form ? { customerId: form.partyId, date: form.orderDate, currency: form.currency } : null, can(access, 'readPrices'));
  // A supplier's last prices: purchase order lines start at what was last paid to them in the order's currency.
  const last = useLastPrices(token, entityId, kind === 'ap' && form ? { supplierId: form.partyId, currency: form.currency } : null, can(access, 'readPurchaseInvoices'));
  const startPrices = kind === 'ap' ? lastPriceMap(last) : priceMap(lookup);
  const startKey = JSON.stringify(startPrices);
  useEffect(() => {
    const prices = JSON.parse(startKey) as Record<string, string>;
    if (Object.keys(prices).length > 0) setForm((f) => (f ? { ...f, lines: fillEmptyPrices(f.lines, prices) } : f));
  }, [startKey]);
  const startNote = kind === 'ap'
    ? (last && last.prices.length > 0 ? tr('ord.lastPrices', { currency: last.currency }) : null)
    : priceNote(lookup, locale);

  function chooseParty(partyId: string) {
    const party = parties.find((p) => p.id === partyId);
    const usual = party?.currency && currencies.some((c) => c.code === party.currency) ? party.currency : null;
    edit({ partyId, ...(usual ? { currency: usual } : {}) });
  }

  function startNew() {
    setForm(newOrderForm(localToday(new Date()), baseCurrency));
    setEditing(null);
    setSubmitted(false);
    setSelected(null);
    setError('');
    setNotice('');
  }

  function startEdit(order: OrderDetail) {
    setForm(orderEditForm(order));
    setEditing(order);
    setSubmitted(false);
    setSelected(null);
    setError('');
    setNotice('');
  }

  async function saveDeliveryDate(order: OrderDetail, date: string) {
    setBusy(true);
    setError('');
    setNotice('');
    try {
      const saved = await setDeliveryDate(token, entityId, kind, order.id, date || null);
      setSelected({ ...order, delivery_date: saved.delivery_date });
      setDateEdit(null);
      setNotice(tr('ord.deliveryDateSaved', { number: order.order_number }));
      setOrders(await listOrders(token, entityId, kind));
    } catch (e) {
      setError(errorText(e, tr, tr('fail.changeDeliveryDate')));
    } finally {
      setBusy(false);
    }
  }

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!form) return;
    setSubmitted(true);
    if (problem) return;
    setBusy(true);
    setError('');
    setNotice('');
    try {
      const saved = editing
        ? { ...(await updateOrder(token, entityId, kind, editing.id, orderRequest(form, kind, null))), id: editing.id }
        : await createOrder(token, entityId, kind, orderRequest(form, kind, formKey));
      setNotice(tr(editing ? 'ord.savedEdit' : 'ord.saved', { number: saved.order_number }));
      setForm(null);
      setEditing(null);
      setSubmitted(false);
      setFormKey(newKey());
      setOrders(await listOrders(token, entityId, kind));
      await open(saved.id);
    } catch (e) {
      setError(errorText(e, tr, tr('fail.saveTheOrder')));
    } finally {
      setBusy(false);
    }
  }

  async function stop(order: OrderDetail, action: 'cancel' | 'close') {
    setBusy(true);
    setError('');
    setNotice('');
    try {
      await endOrder(token, entityId, kind, order.id, action);
      setNotice(tr(action === 'cancel' ? 'ord.cancelled' : 'ord.closed', { number: order.order_number }));
      setOrders(await listOrders(token, entityId, kind));
      await open(order.id);
    } catch (e) {
      setError(errorText(e, tr, action === 'cancel' ? tr('fail.cancelTheOrder') : tr('fail.closeTheOrder')));
    } finally {
      setBusy(false);
      setConfirmEnd(false);
    }
  }

  const statusTone = (status: string) => (status === 'CANCELLED' ? 'tone-danger' : status === 'CLOSED' ? 'tone-success' : 'tone-info');
  const ending = selected && canCreate ? endAction(selected, kind) : null;
  const statusLabel = (status: string) => (hasMessage(`ord.status.${status}`) ? tr(`ord.status.${status}` as Parameters<typeof tr>[0]) : status);
  const warehouseName = (id: string | null) => {
    const w = warehouses.find((x) => x.id === id);
    return w ? `${w.code} ${w.name}` : '';
  };
  const shown = orders?.filter((o) => !partyFilter || o.party_id === partyFilter) ?? null;
  const discounts = kind === 'ar';
  const detailDiscounts = discounts && !!selected?.lines.some((l) => Number(l.discount_amount) !== 0);
  const detailWarehouses = !!selected?.lines.some((l) => l.warehouse_id);
  const newButton = canCreate && (
    <button className="button" type="button" disabled={!entityId || !baseCurrency} onClick={startNew}>
      <Plus size={16} aria-hidden="true" /> {tr('ord.new')}
    </button>
  );

  return (
    <div className="shell">
      <Sidebar active={screen} />
      <main className="main">
        <PageHeader screen={screen} title={tr(`ord.${kind}.title`)} actionsClassName="no-print"
          actions={<>
            <button className="button secondary" type="button" disabled={!shown || shown.length === 0} onClick={() => globalThis.print()}>
              <Printer size={16} aria-hidden="true" /> {tr('report.print')}
            </button>
            <Link className="button secondary" href={kind === 'ar' ? '/ar' : '/ap'}>{tr(`party.${kind}.list`)}</Link>
            <Link className="button secondary" href={kind === 'ar' ? '/ar/invoices' : '/ap/invoices'}>{tr(`ord.${kind}.invoices`)}</Link>
            <button className="button secondary" type="button" aria-pressed={showBook} disabled={!entityId} onClick={() => setShowBook(!showBook)}>{tr(`obook.${kind}.open`)}</button>
            {newButton}
          </>} />

        <SessionNotice />
        <LoadProblem loads={loads} />
        <ScreenMessage text={error} />
        <ScreenMessage ok text={notice} />

        {form && totals && (
          <FormDialog title={editing ? tr('ord.editTitle', { number: editing.order_number }) : tr(`ord.${kind}.newTitle`)} onClose={() => { setForm(null); setEditing(null); }}>
            <p className="muted">{tr(kind === 'ar' ? 'ord.ar.note' : 'ord.ap.note')}</p>
            <form className="form" onSubmit={(e) => void save(e)}>
              <div className="field">
                <label htmlFor="ord-party">{tr(`inv.${kind}.party`)}</label>
                <select id="ord-party" required value={form.partyId} onChange={(e) => chooseParty(e.target.value)}>
                  <option value="">{tr(`inv.${kind}.chooseParty`)}</option>
                  {parties.filter((p) => p.is_active).map((p) => <option key={p.id} value={p.id}>{p.code} {p.name}</option>)}
                </select>
                <PartyHoldNote party={parties.find((p) => p.id === form.partyId)} kind={kind} />
                {parties.length === 0 && <span className="muted">{tr(`inv.${kind}.noParties`)} <Link href={kind === 'ar' ? '/ar' : '/ap'}>{tr('inv.addOne')}</Link>.</span>}
              </div>
              <div className="field">
                <label htmlFor="ord-number">{tr('ord.number')}</label>
                <input id="ord-number" required={!numbered} maxLength={100} value={form.orderNumber} onChange={(e) => edit({ orderNumber: e.target.value })}
                  placeholder={numbered && series ? series.next : undefined} aria-describedby={numbered ? 'ord-number-hint' : undefined} />
                {numbered && series && <span className="muted" id="ord-number-hint">{tr('dseries.leaveEmpty', { next: series.next })}</span>}
              </div>
              <div className="field">
                <label htmlFor="ord-date">{tr('ord.date')}</label>
                <input id="ord-date" type="date" required value={form.orderDate} onChange={(e) => edit({ orderDate: e.target.value })} />
              </div>
              <div className="field">
                <label htmlFor="ord-delivery">{tr('ord.deliveryDate')}</label>
                <input id="ord-delivery" type="date" min={form.orderDate || undefined} value={form.deliveryDate ?? ''} aria-describedby="ord-delivery-help"
                  onChange={(e) => edit({ deliveryDate: e.target.value })} />
                <span id="ord-delivery-help" className="muted">{tr(`ord.${kind}.deliveryHelp`)}</span>
              </div>
              <div className="field">
                <label htmlFor="ord-currency">{tr('inv.currency')}</label>
                <select id="ord-currency" value={form.currency} onChange={(e) => edit({ currency: e.target.value })}>
                  {currencies.map((c) => <option key={c.code} value={c.code}>{c.code} {c.nameEn}</option>)}
                </select>
              </div>

              <OrderLinesEditor form="ord" lines={form.lines} currency={form.currency} onChange={(next) => edit({ lines: next })}
                items={items} warehouses={warehouses} discounts={discounts}
                listPrices={kind === 'ap' ? (last ? startPrices : undefined) : (lookup ? startPrices : undefined)} priceNote={startNote} />
              <FormProblem problem={submitted && problem} form="ord" />
              <div className="actions">
                <button className="button" type="submit" disabled={busy}>{tr('ord.save')}</button>
                <button className="button secondary" type="button" onClick={() => { setForm(null); setEditing(null); }}>{tr('inv.cancel')}</button>
              </div>
            </form>
          </FormDialog>
        )}

        {selected && (
          <RecordDialog recordId={selected.id} onClose={() => setSelected(null)}>
            <section className="panel no-print">
              <div className="topbar">
                <h2>{tr('ord.titleOne', { number: selected.order_number })}</h2>
                <div className="actions">
                  <Link className="button secondary" href={orderPrintHref(kind, selected.id)}>{tr('oprint.link')}</Link>
                  {selected.lines.some((l) => !/^0(\.0*)?$/.test((kind === 'ar' ? l.delivered_quantity : l.received_quantity) ?? '0')) && (
                    <Link className="button secondary" href={deliveryNoteHref(kind, selected.id)}>{tr(kind === 'ar' ? 'dnote.link' : 'grn.link')}</Link>
                  )}
                </div>
              </div>
              <dl className="facts">
                <dt>{tr(`inv.${kind}.party`)}</dt><dd>{selected.party_name}</dd>
                <dt>{tr('ord.date')}</dt><dd>{selected.order_date}</dd>
                <dt>{tr('ord.deliveryDate')}</dt>
                <dd>
                  {selected.delivery_date ?? <span className="muted">{tr('ord.noDeliveryDate')}</span>}
                  {canCreate && selected.status === 'DRAFT' && (
                    <> <button className="link" type="button" onClick={() => setDateEdit(selected.delivery_date ?? '')}>{tr('ord.changeDeliveryDate')}</button></>
                  )}
                  {dateEdit !== null && (
                    <FormDialog title={tr('ord.changeDeliveryDate')} onClose={() => setDateEdit(null)}>
                      <form className="form single" onSubmit={(e) => { e.preventDefault(); void saveDeliveryDate(selected, dateEdit); }}>
                        <div className="field">
                          <label htmlFor="ord-date-edit">{tr('ord.deliveryDate')}</label>
                          <input id="ord-date-edit" type="date" min={selected.order_date} value={dateEdit} onChange={(e) => setDateEdit(e.target.value)} />
                        </div>
                        <div className="actions">
                          <button className="button" type="submit" disabled={busy}>{tr('ord.saveDeliveryDate')}</button>
                          <button className="button secondary" type="button" onClick={() => setDateEdit(null)}>{tr('inv.cancel')}</button>
                        </div>
                      </form>
                    </FormDialog>
                  )}
                </dd>
                <dt>{tr('inv.subtotal')}</dt><dd>{formatAmount(selected.subtotal)} {selected.currency}</dd>
                <dt>{tr('inv.tax')}</dt><dd>{formatAmount(selected.tax_amount)} {selected.currency}</dd>
                <dt>{tr('inv.total')}</dt><dd><strong>{formatAmount(selected.total_amount)} {selected.currency}</strong></dd>
                <dt>{tr('inv.status')}</dt><dd>{statusLabel(selected.status)}</dd>
              </dl>
              <div className="table-wrap">
                <table>
                  <thead>
                    <tr>
                      <th>#</th><th>{tr('ord.item')}</th>{detailWarehouses && <th>{tr('ord.warehouse')}</th>}
                      <th className="number">{tr('inv.quantity')}</th><th className="number">{tr('inv.price')}</th>
                      {detailDiscounts && <th className="number">{tr('ord.discount')}</th>}
                      <th className="number">{tr('inv.tax')}</th><th className="number">{tr('inv.total')}</th>
                      {kind === 'ap' && <th className="number">{tr('ord.received')}</th>}
                      {kind === 'ar' && <th className="number">{tr('ord.delivered')}</th>}
                      {kind === 'ar' && <th className="number">{tr('ord.invoiced')}</th>}
                    </tr>
                  </thead>
                  <tbody>
                    {selected.lines.map((l) => (
                      <tr key={l.line_number}>
                        <td>{l.line_number}</td><td>{l.item_code} {l.item_name}</td>
                        {detailWarehouses && <td>{warehouseName(l.warehouse_id)}</td>}
                        <td className="number">{formatAmount(l.quantity, 4)}</td><td className="number">{formatAmount(l.unit_price)}</td>
                        {detailDiscounts && <td className="number">{formatAmount(l.discount_amount)}</td>}
                        <td className="number">{formatAmount(l.tax_amount)}</td><td className="number">{formatAmount(l.line_total)}</td>
                        {kind === 'ap' && <td className="number">{formatAmount(l.received_quantity ?? '0', 4)}</td>}
                        {kind === 'ar' && <td className="number">{formatAmount(l.delivered_quantity ?? '0', 4)}</td>}
                        {kind === 'ar' && <td className="number">{formatAmount(l.invoiced_quantity ?? '0', 4)}</td>}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              {kind === 'ap' && <p className="muted">{tr('ord.ap.receiveHint')} <Link href="/inventory">{tr('ord.ap.receiveLink')}</Link>.</p>}
              {kind === 'ar' && selected.status === 'DRAFT' && can(access, 'createArInvoice') && selected.lines.some((l) => leftToInvoice(l) > BigInt(0)) && (
                <div className="actions">
                  <Link className="button" href={`/ar/invoices?fromOrder=${encodeURIComponent(selected.id)}`}>{tr('ord.invoiceIt')}</Link>
                </div>
              )}
              {ending && (
                <div className="actions">
                  {ending === 'cancel' && !confirmEnd && (
                    <button className="button secondary" type="button" disabled={busy} onClick={() => startEdit(selected)}>{tr('ord.edit')}</button>
                  )}
                  {confirmEnd ? (
                    <>
                      <span className="warning-text">{tr(ending === 'cancel' ? 'ord.confirmCancel' : 'ord.confirmClose', { number: selected.order_number })}</span>
                      <button className={ending === 'cancel' ? 'button danger' : 'button'} type="button" disabled={busy} onClick={() => void stop(selected, ending)}>
                        {tr(ending === 'cancel' ? 'ord.cancelIt' : 'ord.closeIt')}
                      </button>
                      <button className="button secondary" type="button" onClick={() => setConfirmEnd(false)}>{tr('ord.keepIt')}</button>
                    </>
                  ) : (
                    <button className="button secondary" type="button" disabled={busy} onClick={() => setConfirmEnd(true)}>{tr(ending === 'cancel' ? 'ord.cancel' : 'ord.close')}</button>
                  )}
                </div>
              )}
              {entityId && (
                <AttachmentsPanel token={token} entityId={entityId} ownerType={kind === 'ar' ? 'sales_order' : 'purchase_order'} ownerId={selected.id} status={selected.status}
                  canRead={can(access, 'readAttachments')} canAttach={can(access, 'attachFiles')} canRemove={can(access, 'removeAttachments')} />
              )}
              <RecordHistory token={token} subjectType={kind === 'ar' ? 'sales_order' : 'purchase_order'} subjectId={selected.id} canRead={can(access, 'readAudit')} />
            </section>
          </RecordDialog>
        )}

        {showBook && entityId && (
          <OrderBookPanel kind={kind} token={token} entityId={entityId} today={localToday(new Date())}
            onOpen={(id) => { setShowBook(false); void open(id); }} onClose={() => setShowBook(false)} />
        )}

        <section className="panel">
          <div className="toolbar">
            <h2>{tr('ord.list')}</h2>
            <div className="toolbar-end inline-form no-print">
              <label htmlFor="ord-filter-party">{tr(`inv.${kind}.party`)}</label>
              <select id="ord-filter-party" value={partyFilter} onChange={(e) => setPartyFilter(e.target.value)}>
                <option value="">{tr('inv.any')}</option>
                {parties.map((p) => <option key={p.id} value={p.id}>{p.code} {p.name}</option>)}
              </select>
            </div>
          </div>
          {shown && shown.length > 0 && (
            <p className="print-only muted">
              {[tr('lst.printAsOf', { date: localToday(new Date()) }), partyFilter ? `${tr(`inv.${kind}.party`)}: ${parties.find((p) => p.id === partyFilter)?.name ?? ''}` : null, tr('lst.printCount', { count: String(shown.length) })].filter(Boolean).join(' · ')}
            </p>
          )}
          {entityId && !orders && !error && <p className="empty">{tr('ord.loading')}</p>}
          {shown && shown.length === 0 && (partyFilter
            ? <p className="empty">{tr('ord.noMatch')}</p>
            : (
              <EmptyState icon={ClipboardList} title={tr('ord.none')} action={newButton || undefined}>
                {tr(`ord.${kind}.emptyText`)}
              </EmptyState>
            ))}
          {shown && shown.length > 0 && (
            <div className="table-wrap">
              <table>
                <thead>
                  <tr>
                    <th>{tr('inv.colDate')}</th><th>{tr('inv.colNumber')}</th><th>{tr(`inv.${kind}.party`)}</th>
                    <th className="number">{tr('inv.total')}</th><th>{tr('inv.status')}</th><th className="no-print" aria-label={tr('inv.actions')} />
                  </tr>
                </thead>
                <tbody>
                  {shown.map((o) => (
                    <tr key={o.id}>
                      <td>{o.order_date}</td>
                      <td><strong className="cell-title">{o.order_number}</strong></td>
                      <td>{o.party_name}</td>
                      <td className="number">{formatAmount(o.total_amount)} {o.currency}</td>
                      <td><span className={`state ${statusTone(o.status)}`}>{statusLabel(o.status)}</span></td>
                      <td className="row-actions no-print"><button className="button secondary" type="button" onClick={() => void open(o.id)}>{tr('inv.open')}</button></td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          {orders && orders.length >= 500 && <p className="muted">{tr('ord.newest500')}</p>}
        </section>
      </main>
    </div>
  );
}
