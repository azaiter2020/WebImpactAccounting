'use client';

import { ClipboardList, Plus } from 'lucide-react';
import Link from 'next/link';
import { FormEvent, useEffect, useState } from 'react';
import { EmptyState } from './EmptyState';
import { useLocale } from './LocaleProvider';
import { PageHeader } from './PageHeader';
import { RecordHistory } from './RecordHistory';
import { SessionNotice } from './SessionNotice';
import { useSession } from './SessionProvider';
import { Sidebar } from './Sidebar';
import { can } from '../lib/access';
import { errorText, hasMessage } from '../lib/api-error';
import { amountString, formatAmount } from '../lib/amounts';
import { listParties, type Kind, type Party } from '../lib/ar-ap';
import { listCurrencies, type Currency } from '../lib/currencies';
import { listWarehouses, type Warehouse } from '../lib/inventory';
import {
  createOrder, emptyOrderLine, endAction, endOrder, getOrder, leftToInvoice, orderEditForm, updateOrder, listOrderItems, listOrders, newOrderForm, orderFormProblem, orderFormTotals, orderRequest,
  type Order, type OrderDetail, type OrderForm, type OrderItem, type OrderLineForm,
} from '../lib/orders';
import { localToday } from '../lib/periods';
import { listEntities } from '../lib/session';

const newKey = () => globalThis.crypto?.randomUUID?.() ?? `ord-${Date.now()}-${Math.random().toString(36).slice(2)}`;

/** Sales orders (kind 'ar') or purchase orders ('ap'): what was ordered, from or for whom, at what price. They post nothing. */
export function OrdersScreen({ kind }: { kind: Kind }) {
  const { token, entityId, access } = useSession();
  const { locale, t: tr } = useLocale();
  const screen = kind === 'ar' ? 'ar-orders' : 'ap-orders';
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
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');

  useEffect(() => {
    if (!token || !entityId) return;
    let current = true;
    const keep = <T,>(set: (v: T) => void) => (v: T) => { if (current) set(v); };
    listEntities(token).then((entities) => { if (current) setBaseCurrency(entities.find((e) => e.id === entityId)?.baseCurrency ?? ''); }, () => {});
    listParties(token, entityId, kind).then(keep(setParties), () => {});
    listOrderItems(token, entityId).then(keep(setItems), () => {});
    listWarehouses(token, entityId).then(keep(setWarehouses), () => {});
    listCurrencies(token).then(keep(setCurrencies), () => {});
    listOrders(token, entityId, kind).then(keep(setOrders), (e: unknown) => { if (current) setError(errorText(e, tr, 'Unable to load the orders')); });
    return () => { current = false; };
  }, [token, entityId, kind, tr]);

  async function open(id: string) {
    setError('');
    setConfirmEnd(false);
    try {
      setSelected(await getOrder(token, entityId, kind, id));
    } catch (e) {
      setError(errorText(e, tr, 'Unable to load the order'));
    }
  }

  const problem = form ? orderFormProblem(form, kind, locale) : null;
  const totals = form ? orderFormTotals(form) : null;
  const edit = (change: Partial<OrderForm>) => setForm((f) => (f ? { ...f, ...change } : f));
  const editLine = (index: number, change: Partial<OrderLineForm>) =>
    setForm((f) => (f ? { ...f, lines: f.lines.map((l, i) => (i === index ? { ...l, ...change } : l)) } : f));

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
      setError(errorText(e, tr, 'Unable to save the order'));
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
      setError(errorText(e, tr, action === 'cancel' ? 'Unable to cancel the order' : 'Unable to close the order'));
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
  const activeItems = items.filter((i) => i.is_active);
  const activeWarehouses = warehouses.filter((w) => w.is_active);
  const shown = orders?.filter((o) => !partyFilter || o.party_id === partyFilter) ?? null;
  const discounts = kind === 'ar';
  const detailDiscounts = discounts && !!selected?.lines.some((l) => Number(l.discount_amount) !== 0);
  const detailWarehouses = !!selected?.lines.some((l) => l.warehouse_id);
  const newButton = canCreate && !form && (
    <button className="button" type="button" disabled={!entityId || !baseCurrency} onClick={startNew}>
      <Plus size={16} aria-hidden="true" /> {tr('ord.new')}
    </button>
  );

  return (
    <div className="shell">
      <Sidebar active={screen} />
      <main className="main">
        <PageHeader screen={screen} title={tr(`ord.${kind}.title`)}
          actions={<>
            <Link className="button secondary" href={kind === 'ar' ? '/ar' : '/ap'}>{tr(`party.${kind}.list`)}</Link>
            <Link className="button secondary" href={kind === 'ar' ? '/ar/invoices' : '/ap/invoices'}>{tr(`ord.${kind}.invoices`)}</Link>
            {newButton}
          </>} />

        <SessionNotice />
        {error && <p className="error" role="alert">{error}</p>}
        {notice && <p className="success" role="status">{notice}</p>}

        {form && totals && (
          <section className="panel">
            <h2>{editing ? tr('ord.editTitle', { number: editing.order_number }) : tr(`ord.${kind}.newTitle`)}</h2>
            <p className="muted">{tr(kind === 'ar' ? 'ord.ar.note' : 'ord.ap.note')}</p>
            <form className="form" onSubmit={(e) => void save(e)}>
              <div className="field">
                <label htmlFor="ord-party">{tr(`inv.${kind}.party`)}</label>
                <select id="ord-party" required value={form.partyId} onChange={(e) => chooseParty(e.target.value)}>
                  <option value="">{tr(`inv.${kind}.chooseParty`)}</option>
                  {parties.filter((p) => p.is_active).map((p) => <option key={p.id} value={p.id}>{p.code} {p.name}</option>)}
                </select>
                {parties.length === 0 && <span className="muted">{tr(`inv.${kind}.noParties`)} <Link href={kind === 'ar' ? '/ar' : '/ap'}>{tr('inv.addOne')}</Link>.</span>}
              </div>
              <div className="field">
                <label htmlFor="ord-number">{tr('ord.number')}</label>
                <input id="ord-number" required maxLength={100} value={form.orderNumber} onChange={(e) => edit({ orderNumber: e.target.value })} />
              </div>
              <div className="field">
                <label htmlFor="ord-date">{tr('ord.date')}</label>
                <input id="ord-date" type="date" required value={form.orderDate} onChange={(e) => edit({ orderDate: e.target.value })} />
              </div>
              <div className="field">
                <label htmlFor="ord-currency">{tr('inv.currency')}</label>
                <select id="ord-currency" value={form.currency} onChange={(e) => edit({ currency: e.target.value })}>
                  {currencies.map((c) => <option key={c.code} value={c.code}>{c.code} {c.nameEn}</option>)}
                </select>
              </div>

              <div className="table-wrap full-line">
                <table>
                  <thead>
                    <tr>
                      <th>{tr('ord.item')}</th><th>{tr('ord.warehouse')}</th><th className="number">{tr('inv.quantity')}</th><th className="number">{tr('inv.price')}</th>
                      {discounts && <th className="number">{tr('ord.discount')}</th>}
                      <th className="number">{tr('inv.tax')}</th><th className="number">{tr('inv.lineTotal')}</th><th aria-label={tr('inv.actions')} />
                    </tr>
                  </thead>
                  <tbody>
                    {form.lines.map((line, index) => {
                      const amounts = totals.lines[index];
                      const label = (field: string) => tr('inv.lineField', { n: index + 1, field });
                      return (
                        <tr key={index}>
                          <td>
                            <select aria-label={label(tr('ord.item'))} value={line.itemId} onChange={(e) => editLine(index, { itemId: e.target.value })}>
                              <option value="">{tr('inv.choose')}</option>
                              {activeItems.map((i) => <option key={i.id} value={i.id}>{i.code} {i.name}</option>)}
                            </select>
                          </td>
                          <td>
                            <select aria-label={label(tr('ord.warehouse'))} value={line.warehouseId} onChange={(e) => editLine(index, { warehouseId: e.target.value })}>
                              <option value="">{tr('ord.noWarehouse')}</option>
                              {activeWarehouses.map((w) => <option key={w.id} value={w.id}>{w.code} {w.name}</option>)}
                            </select>
                          </td>
                          <td><input aria-label={label(tr('inv.quantity'))} className="number" inputMode="decimal" value={line.quantity} onChange={(e) => editLine(index, { quantity: e.target.value })} /></td>
                          <td><input aria-label={label(tr('inv.price'))} className="number" inputMode="decimal" value={line.unitPrice} onChange={(e) => editLine(index, { unitPrice: e.target.value })} /></td>
                          {discounts && (
                            <td><input aria-label={label(tr('ord.discount'))} className="number" inputMode="decimal" value={line.discountAmount} onChange={(e) => editLine(index, { discountAmount: e.target.value })} /></td>
                          )}
                          <td><input aria-label={label(tr('inv.tax'))} className="number" inputMode="decimal" value={line.taxAmount} onChange={(e) => editLine(index, { taxAmount: e.target.value })} /></td>
                          <td className="number">{amounts ? formatAmount(amountString(amounts.net + amounts.tax)) : '-'}</td>
                          <td className="row-actions">
                            {form.lines.length > 1 && (
                              <button className="button secondary" type="button" onClick={() => edit({ lines: form.lines.filter((_, i) => i !== index) })}>{tr('inv.remove')}</button>
                            )}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
              {items.length === 0 && <p className="muted full-line">{tr('ord.noItems')} <Link href="/inventory">{tr('ord.addItems')}</Link>.</p>}
              <div className="actions full-line">
                <button className="button secondary" type="button" onClick={() => edit({ lines: [...form.lines, emptyOrderLine()] })}>{tr('inv.addLine')}</button>
              </div>
              <dl className="facts full-line">
                <dt>{tr('inv.subtotal')}</dt><dd>{formatAmount(amountString(totals.subtotal))} {form.currency}</dd>
                <dt>{tr('inv.tax')}</dt><dd>{formatAmount(amountString(totals.tax))} {form.currency}</dd>
                <dt>{tr('inv.total')}</dt><dd><strong>{formatAmount(amountString(totals.total))} {form.currency}</strong></dd>
              </dl>
              {submitted && problem && <p className="error full-line">{problem}</p>}
              <div className="actions">
                <button className="button" type="submit" disabled={busy}>{tr('ord.save')}</button>
                <button className="button secondary" type="button" onClick={() => { setForm(null); setEditing(null); }}>{tr('inv.cancel')}</button>
              </div>
            </form>
          </section>
        )}

        {selected && (
          <section className="panel">
            <div className="topbar">
              <h2>{tr('ord.titleOne', { number: selected.order_number })}</h2>
              <div className="actions">
                <button className="button secondary" type="button" onClick={() => setSelected(null)}>{tr('inv.close')}</button>
              </div>
            </div>
            <dl className="facts">
              <dt>{tr(`inv.${kind}.party`)}</dt><dd>{selected.party_name}</dd>
              <dt>{tr('ord.date')}</dt><dd>{selected.order_date}</dd>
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
                {ending === 'cancel' && !confirmEnd && !form && (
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
            <RecordHistory token={token} subjectType={kind === 'ar' ? 'sales_order' : 'purchase_order'} subjectId={selected.id} canRead={can(access, 'readAudit')} />
          </section>
        )}

        <section className="panel">
          <div className="toolbar">
            <h2>{tr('ord.list')}</h2>
            <div className="toolbar-end inline-form">
              <label htmlFor="ord-filter-party">{tr(`inv.${kind}.party`)}</label>
              <select id="ord-filter-party" value={partyFilter} onChange={(e) => setPartyFilter(e.target.value)}>
                <option value="">{tr('inv.any')}</option>
                {parties.map((p) => <option key={p.id} value={p.id}>{p.code} {p.name}</option>)}
              </select>
            </div>
          </div>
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
                    <th className="number">{tr('inv.total')}</th><th>{tr('inv.status')}</th><th aria-label={tr('inv.actions')} />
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
                      <td className="row-actions"><button className="button secondary" type="button" onClick={() => void open(o.id)}>{tr('inv.open')}</button></td>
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
