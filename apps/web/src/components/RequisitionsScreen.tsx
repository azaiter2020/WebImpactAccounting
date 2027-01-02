'use client';

import { ClipboardPen, Plus, Printer } from 'lucide-react';
import Link from 'next/link';
import { FormEvent, useEffect, useState } from 'react';
import { FormDialog } from './FormDialog';
import { ScreenMessage } from './ScreenMessage';
import { EmptyState } from './EmptyState';
import { LoadProblem } from './LoadProblem';
import { useLocale } from './LocaleProvider';
import { RecordDialog } from './RecordDialog';
import { PageHeader } from './PageHeader';
import { RecordHistory } from './RecordHistory';
import { AttachmentsPanel } from './AttachmentsPanel';
import { SessionNotice } from './SessionNotice';
import { useSession } from './SessionProvider';
import { useRecordInAddress } from './useRecordInAddress';
import { Sidebar } from './Sidebar';
import { can } from '../lib/access';
import { useSeries } from './useSeries';
import { requisitionPrintHref } from '../lib/requisition-print';
import { errorText } from '../lib/api-error';
import { amountString, formatAmount } from '../lib/amounts';
import { listParties, type Party } from '../lib/ar-ap';
import { listCurrencies, type Currency } from '../lib/currencies';
import { listWarehouses, type Warehouse } from '../lib/inventory';
import { listOrderItems, type OrderItem } from '../lib/orders';
import { localToday } from '../lib/periods';
import {
  emptyRequisitionLine, getRequisition, listRequisitions, moveRequisition, newRequisitionForm, orderPlan, orderPlanProblem, orderPlanRequest, orderPlanTotal,
  orderRequisition, requisitionActions, requisitionEditForm, requisitionEstimate, requisitionFormProblem, requisitionRequest, saveRequisition,
  type OrderPlan, type Requisition, type RequisitionDetail, type RequisitionForm, type RequisitionLineForm, type RequisitionMove, type RequisitionStatus,
} from '../lib/requisitions';
import { listEntities } from '../lib/session';
import { useLoads } from '../lib/use-loads';
import { FormProblem } from './FormProblem';

const newKey = () => globalThis.crypto?.randomUUID?.() ?? `preq-${Date.now()}-${Math.random().toString(36).slice(2)}`;
const TONE: Record<RequisitionStatus, string> = {
  DRAFT: 'tone-neutral', SUBMITTED: 'tone-info', APPROVED: 'tone-success', REJECTED: 'tone-warning', ORDERED: 'tone-success', CANCELLED: 'tone-neutral',
};
const STATUSES: RequisitionStatus[] = ['DRAFT', 'SUBMITTED', 'APPROVED', 'REJECTED', 'ORDERED', 'CANCELLED'];

/** Purchase requisitions: ask for items to be bought; someone else approves; purchasing orders them. */
export function RequisitionsScreen() {
  const { token, entityId, access, session } = useSession();
  const { locale, t: tr } = useLocale();
  const userId = session?.user?.id ?? null;
  /** A company without stock has none. */
  const hasWarehouses = can(access, 'readWarehouses');
  const may = { create: can(access, 'createRequisition'), approve: can(access, 'approveRequisition'), order: can(access, 'createPurchaseOrder') };
  const [baseCurrency, setBaseCurrency] = useState('');
  const [suppliers, setSuppliers] = useState<Party[]>([]);
  const [items, setItems] = useState<OrderItem[]>([]);
  const [warehouses, setWarehouses] = useState<Warehouse[]>([]);
  const [currencies, setCurrencies] = useState<Currency[]>([]);
  const [list, setList] = useState<Requisition[] | null>(null);
  const [statusFilter, setStatusFilter] = useState<RequisitionStatus | ''>('');
  const [form, setForm] = useState<RequisitionForm | null>(null);
  const [formKey, setFormKey] = useState(newKey);
  const [editing, setEditing] = useState<RequisitionDetail | null>(null);
  const [submitted, setSubmitted] = useState(false);
  const [selected, setSelected] = useState<RequisitionDetail | null>(null);
  const [deciding, setDeciding] = useState<{ move: 'approve' | 'reject' | 'cancel'; note: string; tried: boolean } | null>(null);
  const [ordering, setOrdering] = useState<{ plan: OrderPlan; key: string; tried: boolean } | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');

  const loads = useLoads();
  const { watch } = loads;

  useEffect(() => {
    if (!token || !entityId) return;
    let current = true;
    const keep = <T,>(set: (v: T) => void) => (v: T) => { if (current) set(v); };
    watch('listEntities', listEntities(token).then((entities) => { if (current) setBaseCurrency(entities.find((e) => e.id === entityId)?.baseCurrency ?? ''); }));
    watch('listParties', listParties(token, entityId, 'ap').then(keep(setSuppliers)));
    watch('listOrderItems', listOrderItems(token, entityId).then(keep(setItems)));
    if (hasWarehouses) watch('listWarehouses', listWarehouses(token, entityId).then(keep(setWarehouses)));
    watch('listCurrencies', listCurrencies(token).then(keep(setCurrencies)));
    listRequisitions(token, entityId).then(keep(setList), (e: unknown) => { if (current) setError(errorText(e, tr, tr('fail.loadTheRequisitions'))); });
    return () => { current = false; };
  }, [token, entityId, hasWarehouses, tr, watch]);

  // A requisition named in the address (from the approvals inbox) opens on load.
  useRecordInAddress(Boolean(token && entityId), (id) => {
    getRequisition(token, entityId, id).then(setSelected, () => { /* Then the list shows. */ });
  });

  async function open(id: string) {
    setError('');
    setDeciding(null);
    setOrdering(null);
    try {
      setSelected(await getRequisition(token, entityId, id));
    } catch (e) {
      setError(errorText(e, tr, tr('fail.loadTheRequisition')));
    }
  }

  async function reload(id: string) {
    setList(await listRequisitions(token, entityId));
    await open(id);
  }

  // The requisition series, read again after each save so the next number shown is current.
  const reqSeries = useSeries(token, entityId, 'PURCHASE_REQUISITION', may.create, formKey, form?.requestDate);
  const reqNumbered = !editing && reqSeries !== null;
  const problem = form ? requisitionFormProblem(form, locale, reqNumbered) : null;
  const edit = (change: Partial<RequisitionForm>) => setForm((f) => (f ? { ...f, ...change } : f));
  const editLine = (index: number, change: Partial<RequisitionLineForm>) =>
    setForm((f) => (f ? { ...f, lines: f.lines.map((l, i) => (i === index ? { ...l, ...change } : l)) } : f));
  const begin = (next: RequisitionForm, editingOne: RequisitionDetail | null) => {
    setForm(next);
    setEditing(editingOne);
    setSelected(null);
    setSubmitted(false);
    setError('');
    setNotice('');
  };

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!form) return;
    setSubmitted(true);
    if (problem) return;
    setBusy(true);
    setError('');
    setNotice('');
    try {
      const saved = await saveRequisition(token, entityId, requisitionRequest(form, editing ? null : formKey), editing?.id ?? null);
      setNotice(tr('preq.saved', { number: saved.requisition_number }));
      setForm(null);
      setEditing(null);
      setSubmitted(false);
      setFormKey(newKey());
      await reload(editing?.id ?? saved.id);
    } catch (e) {
      setError(errorText(e, tr, tr('fail.saveTheRequisition')));
    } finally {
      setBusy(false);
    }
  }

  async function move(r: RequisitionDetail, action: RequisitionMove, note = '') {
    setBusy(true);
    setError('');
    setNotice('');
    try {
      await moveRequisition(token, entityId, r.id, action, note);
      setNotice(tr(`preq.done.${action}`, { number: r.requisition_number }));
      setDeciding(null);
      await reload(r.id);
    } catch (e) {
      setError(errorText(e, tr, tr('fail.changeTheRequisition')));
    } finally {
      setBusy(false);
    }
  }

  function decide(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!selected || !deciding) return;
    if (deciding.move === 'reject' && !deciding.note.trim()) { setDeciding({ ...deciding, tried: true }); return; }
    void move(selected, deciding.move, deciding.note);
  }

  // The purchase order series, read again for each order made so the next number shown is current.
  const series = useSeries(token, entityId, 'PURCHASE_ORDER', may.order, ordering?.key ?? null, ordering?.plan.orderDate);
  const planProblem = ordering ? orderPlanProblem(ordering.plan, locale, series !== null) : null;
  const editPlan = (change: Partial<OrderPlan>) => setOrdering((o) => (o ? { ...o, plan: { ...o.plan, ...change } } : o));
  const editPrice = (line: number, change: { unitPrice?: string; taxAmount?: string }) =>
    setOrdering((o) => (o ? { ...o, plan: { ...o.plan, lines: o.plan.lines.map((l) => (l.line === line ? { ...l, ...change } : l)) } } : o));

  async function placeOrder(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!selected || !ordering) return;
    if (planProblem) { setOrdering({ ...ordering, tried: true }); return; }
    setBusy(true);
    setError('');
    setNotice('');
    try {
      const made = await orderRequisition(token, entityId, selected.id, orderPlanRequest(ordering.plan, ordering.key));
      setNotice(tr('preq.done.order', { number: selected.requisition_number, order: made.orderNumber }));
      setOrdering(null);
      await reload(selected.id);
    } catch (e) {
      setError(errorText(e, tr, tr('fail.orderTheRequisition')));
    } finally {
      setBusy(false);
    }
  }

  const badge = (status: RequisitionStatus) => <span className={`state ${TONE[status]}`}>{tr(`preq.status.${status}`)}</span>;
  const shown = list?.filter((r) => !statusFilter || r.status === statusFilter) ?? null;
  const actions = selected ? requisitionActions(selected, userId, may) : null;
  const activeItems = items.filter((i) => i.is_active);
  const activeWarehouses = warehouses.filter((w) => w.is_active);
  const newButton = may.create && (
    <button className="button" type="button" disabled={!entityId || !baseCurrency} onClick={() => begin(newRequisitionForm(localToday(new Date()), baseCurrency), null)}>
      <Plus size={16} aria-hidden="true" /> {tr('preq.new')}
    </button>
  );

  return (
    <div className="shell">
      <Sidebar active="ap-requisitions" />
      <main className="main">
        <PageHeader screen="ap-requisitions" title={tr('preq.title')} actionsClassName="no-print"
          actions={<>
            <button className="button secondary" type="button" disabled={!shown || shown.length === 0} onClick={() => globalThis.print()}>
              <Printer size={16} aria-hidden="true" /> {tr('report.print')}
            </button>
            <Link className="button secondary" href="/ap/orders">{tr('preq.ordersLink')}</Link>
            {newButton}
          </>} />

        <SessionNotice />
        <LoadProblem loads={loads} />
        <ScreenMessage text={error} />
        <ScreenMessage ok text={notice} />

        {form && (
          <FormDialog title={editing ? tr('preq.editTitle', { number: editing.requisition_number }) : tr('preq.new')} onClose={() => { setForm(null); setEditing(null); }}>
            <p className="muted">{tr('preq.intro')}</p>
            <form className="form" onSubmit={(e) => void save(e)}>
              <div className="field">
                <label htmlFor="preq-number">{tr('preq.number')}</label>
                <input id="preq-number" required={!reqNumbered} maxLength={100} value={form.requisitionNumber} onChange={(e) => edit({ requisitionNumber: e.target.value })}
                  placeholder={reqNumbered && reqSeries ? reqSeries.next : undefined} aria-describedby={reqNumbered ? "preq-number-hint" : undefined} />
                {reqNumbered && reqSeries && <span className="muted" id="preq-number-hint">{tr("dseries.leaveEmpty", { next: reqSeries.next })}</span>}
              </div>
              <div className="field">
                <label htmlFor="preq-date">{tr('preq.date')}</label>
                <input id="preq-date" type="date" required value={form.requestDate} onChange={(e) => edit({ requestDate: e.target.value })} />
              </div>
              <div className="field">
                <label htmlFor="preq-needed">{tr('preq.neededBy')}</label>
                <input id="preq-needed" type="date" min={form.requestDate} value={form.neededBy} onChange={(e) => edit({ neededBy: e.target.value })} />
              </div>
              <div className="field">
                <label htmlFor="preq-supplier">{tr('preq.suggestedSupplier')}</label>
                <select id="preq-supplier" value={form.suggestedSupplierId} onChange={(e) => edit({ suggestedSupplierId: e.target.value })}>
                  <option value="">{tr('preq.noSupplier')}</option>
                  {suppliers.filter((p) => p.is_active).map((p) => <option key={p.id} value={p.id}>{p.code} {p.name}</option>)}
                </select>
              </div>
              <div className="field">
                <label htmlFor="preq-currency">{tr('inv.currency')}</label>
                <select id="preq-currency" value={form.currency} onChange={(e) => edit({ currency: e.target.value })}>
                  {currencies.map((c) => <option key={c.code} value={c.code}>{c.code} {c.nameEn}</option>)}
                </select>
              </div>
              <div className="field full-line">
                <label htmlFor="preq-purpose">{tr('preq.purpose')}</label>
                <textarea id="preq-purpose" rows={2} maxLength={2000} value={form.purpose} onChange={(e) => edit({ purpose: e.target.value })} />
              </div>
              <div className="table-wrap full-line">
                <table>
                  <thead>
                    <tr>
                      <th>{tr('ord.item')}</th><th>{tr('ord.warehouse')}</th><th className="number">{tr('inv.quantity')}</th>
                      <th className="number">{tr('preq.estimatedPrice')}</th><th aria-label={tr('inv.actions')} />
                    </tr>
                  </thead>
                  <tbody>
                    {form.lines.map((line, index) => {
                      const label = (field: string) => tr('inv.lineField', { n: index + 1, field });
                      return (
                        <tr key={index}>
                          <td>
                            <select id={`preq-line-${index + 1}-item`} aria-label={label(tr('ord.item'))} value={line.itemId} onChange={(e) => editLine(index, { itemId: e.target.value })}>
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
                          <td><input id={`preq-line-${index + 1}-quantity`} aria-label={label(tr('inv.quantity'))} className="number" inputMode="decimal" value={line.quantity} onChange={(e) => editLine(index, { quantity: e.target.value })} /></td>
                          <td><input id={`preq-line-${index + 1}-price`} aria-label={label(tr('preq.estimatedPrice'))} className="number" inputMode="decimal" value={line.estimatedPrice} onChange={(e) => editLine(index, { estimatedPrice: e.target.value })} /></td>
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
                <button className="button secondary" type="button" onClick={() => edit({ lines: [...form.lines, emptyRequisitionLine()] })}>{tr('inv.addLine')}</button>
              </div>
              <dl className="facts full-line">
                <dt>{tr('preq.estimate')}</dt><dd><strong>{formatAmount(amountString(requisitionEstimate(form.lines)))} {form.currency}</strong></dd>
              </dl>
              <FormProblem problem={submitted && problem} form="preq" />
              <div className="actions">
                <button className="button" type="submit" disabled={busy}>{tr('preq.save')}</button>
                <button className="button secondary" type="button" onClick={() => { setForm(null); setEditing(null); }}>{tr('inv.cancel')}</button>
              </div>
            </form>
          </FormDialog>
        )}

        {selected && (
          <RecordDialog recordId={selected.id} onClose={() => setSelected(null)}>
            <section className="panel no-print">
              <div className="topbar">
                <h2>{tr('preq.titleOne', { number: selected.requisition_number })}</h2>
                <div className="actions">
                </div>
              </div>
              <dl className="facts">
                <dt>{tr('preq.requestedBy')}</dt><dd>{selected.requested_by}</dd>
                <dt>{tr('preq.date')}</dt><dd>{selected.request_date}</dd>
                {selected.needed_by && <><dt>{tr('preq.neededBy')}</dt><dd>{selected.needed_by}</dd></>}
                {selected.suggested_supplier_name && <><dt>{tr('preq.suggestedSupplier')}</dt><dd>{selected.suggested_supplier_name}</dd></>}
                <dt>{tr('preq.estimate')}</dt><dd><strong>{formatAmount(selected.estimated_total)} {selected.currency}</strong></dd>
                <dt>{tr('inv.status')}</dt><dd>{badge(selected.status)}</dd>
                {selected.decided_by && <><dt>{tr(selected.status === 'REJECTED' ? 'preq.rejectedBy' : 'preq.approvedBy')}</dt><dd>{selected.decided_by}</dd></>}
                {selected.decision_note && <><dt>{tr('preq.decisionNote')}</dt><dd>{selected.decision_note}</dd></>}
                {selected.purchase_order_number && <><dt>{tr('preq.order')}</dt><dd><Link href={selected.purchase_order_id ? `/ap/orders?id=${encodeURIComponent(selected.purchase_order_id)}` : '/ap/orders'}>{selected.purchase_order_number}</Link></dd></>}
                {selected.purpose && <><dt>{tr('preq.purpose')}</dt><dd>{selected.purpose}</dd></>}
              </dl>
              <div className="table-wrap">
                <table>
                  <thead>
                    <tr>
                      <th>#</th><th>{tr('ord.item')}</th><th>{tr('ord.warehouse')}</th>
                      <th className="number">{tr('inv.quantity')}</th><th className="number">{tr('preq.estimatedPrice')}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {selected.lines.map((l) => (
                      <tr key={l.line_number}>
                        <td>{l.line_number}</td><td>{l.item_code} {l.item_name}</td><td>{l.warehouse_code ?? ''}</td>
                        <td className="number">{formatAmount(l.quantity, 4)}</td>
                        <td className="number">{l.estimated_price === null ? '-' : formatAmount(l.estimated_price)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>

              {actions?.ownToDecide && <p className="muted">{tr('preq.ownNote')}</p>}

              {deciding && (
                <form className="form" onSubmit={decide}>
                  <div className="field full-line">
                    <label htmlFor="preq-note">{tr(deciding.move === 'reject' ? 'preq.rejectReason' : 'preq.noteOptional')}</label>
                    <textarea id="preq-note" rows={2} maxLength={2000} value={deciding.note} onChange={(e) => setDeciding({ ...deciding, note: e.target.value })} />
                  </div>
                  {deciding.tried && <p className="error full-line" role="alert">{tr('err.requisition_reason_needed')}</p>}
                  <div className="actions full-line">
                    <button className={`button${deciding.move === 'approve' ? '' : ' danger'}`} type="submit" disabled={busy}>{tr(`preq.yes.${deciding.move}`)}</button>
                    <button className="button secondary" type="button" onClick={() => setDeciding(null)}>{tr('preq.keep')}</button>
                  </div>
                </form>
              )}

              {ordering && (
                <FormDialog title={tr('preq.orderAction')} onClose={() => setOrdering(null)}>
                  <form className="form" onSubmit={(e) => void placeOrder(e)}>
                    <p className="muted full-line">{tr('preq.orderNote')}</p>
                    <div className="field">
                      <label htmlFor="preq-order-supplier">{tr('inv.ap.party')}</label>
                      <select id="preq-order-supplier" value={ordering.plan.supplierId} onChange={(e) => editPlan({ supplierId: e.target.value })}>
                        <option value="">{tr('inv.ap.chooseParty')}</option>
                        {suppliers.filter((p) => p.is_active).map((p) => <option key={p.id} value={p.id}>{p.code} {p.name}</option>)}
                      </select>
                    </div>
                    <div className="field">
                      <label htmlFor="preq-order-number">{tr('preq.orderNumber')}</label>
                      <input id="preq-order-number" maxLength={100} value={ordering.plan.orderNumber} onChange={(e) => editPlan({ orderNumber: e.target.value })}
                        placeholder={series?.next} aria-describedby={series ? 'preq-order-number-hint' : undefined} />
                      {series && <span className="muted" id="preq-order-number-hint">{tr('dseries.leaveEmpty', { next: series.next })}</span>}
                    </div>
                    <div className="field">
                      <label htmlFor="preq-order-date">{tr('preq.orderDate')}</label>
                      <input id="preq-order-date" type="date" value={ordering.plan.orderDate} onChange={(e) => editPlan({ orderDate: e.target.value })} />
                    </div>
                    <div className="field">
                      <label htmlFor="preq-order-currency">{tr('inv.currency')}</label>
                      <select id="preq-order-currency" value={ordering.plan.currency} onChange={(e) => editPlan({ currency: e.target.value })}>
                        {currencies.map((c) => <option key={c.code} value={c.code}>{c.code} {c.nameEn}</option>)}
                      </select>
                    </div>
                    <div className="table-wrap full-line">
                      <table>
                        <thead>
                          <tr><th>#</th><th>{tr('ord.item')}</th><th className="number">{tr('inv.quantity')}</th><th className="number">{tr('inv.price')}</th><th className="number">{tr('inv.tax')}</th></tr>
                        </thead>
                        <tbody>
                          {ordering.plan.lines.map((p) => {
                            const line = selected.lines.find((l) => l.line_number === p.line);
                            const label = (field: string) => tr('inv.lineField', { n: p.line, field });
                            return (
                              <tr key={p.line}>
                                <td>{p.line}</td><td>{line ? `${line.item_code} ${line.item_name}` : ''}</td>
                                <td className="number">{line ? formatAmount(line.quantity, 4) : ''}</td>
                                <td><input id={`preq-order-line-${p.line}-price`} aria-label={label(tr('inv.price'))} className="number" inputMode="decimal" value={p.unitPrice} onChange={(e) => editPrice(p.line, { unitPrice: e.target.value })} /></td>
                                <td><input id={`preq-order-line-${p.line}-tax`} aria-label={label(tr('inv.tax'))} className="number" inputMode="decimal" value={p.taxAmount} onChange={(e) => editPrice(p.line, { taxAmount: e.target.value })} /></td>
                              </tr>
                            );
                          })}
                        </tbody>
                      </table>
                    </div>
                    <dl className="facts full-line">
                      <dt>{tr('inv.total')}</dt><dd><strong>{formatAmount(amountString(orderPlanTotal(selected, ordering.plan)))} {ordering.plan.currency}</strong></dd>
                    </dl>
                    <FormProblem problem={ordering.tried && planProblem} form="preq-order" />
                    <div className="actions full-line">
                      <button className="button" type="submit" disabled={busy}>{tr('preq.orderIt')}</button>
                      <button className="button secondary" type="button" onClick={() => setOrdering(null)}>{tr('inv.cancel')}</button>
                    </div>
                  </form>
                </FormDialog>
              )}

              {actions && !deciding && (
                <div className="actions">
                  <Link className="button secondary" href={requisitionPrintHref(selected.id)}>{tr('rqprint.open')}</Link>
                  {actions.decide && <button className="button" type="button" disabled={busy} onClick={() => setDeciding({ move: 'approve', note: '', tried: false })}>{tr('preq.approve')}</button>}
                  {actions.decide && <button className="button secondary" type="button" disabled={busy} onClick={() => setDeciding({ move: 'reject', note: '', tried: false })}>{tr('preq.reject')}</button>}
                  {actions.order && (
                    <button className="button" type="button" disabled={busy}
                      onClick={() => setOrdering({ plan: orderPlan(selected, localToday(new Date()), series !== null), key: newKey(), tried: false })}>{tr('preq.orderAction')}</button>
                  )}
                  {actions.submit && <button className="button" type="button" disabled={busy} onClick={() => void move(selected, 'submit')}>{tr('preq.submit')}</button>}
                  {actions.edit && <button className="button secondary" type="button" disabled={busy} onClick={() => begin(requisitionEditForm(selected), selected)}>{tr('preq.edit')}</button>}
                  {actions.cancel && <button className="button secondary" type="button" disabled={busy} onClick={() => setDeciding({ move: 'cancel', note: '', tried: false })}>{tr('preq.cancel')}</button>}
                </div>
              )}
              {entityId && (
                <AttachmentsPanel token={token} entityId={entityId} ownerType="purchase_requisition" ownerId={selected.id} status={selected.status}
                  canRead={can(access, 'readAttachments')} canAttach={can(access, 'attachFiles')} canRemove={can(access, 'removeAttachments')} />
              )}
              <RecordHistory token={token} subjectType="purchase_requisition" subjectId={selected.id} canRead={can(access, 'readAudit')} />
            </section>
          </RecordDialog>
        )}

        <section className="panel">
          <div className="toolbar">
            <h2>{tr('preq.list')}</h2>
            <div className="toolbar-end inline-form no-print">
              <label htmlFor="preq-filter-status">{tr('inv.status')}</label>
              <select id="preq-filter-status" value={statusFilter} onChange={(e) => setStatusFilter(e.target.value as RequisitionStatus | '')}>
                <option value="">{tr('inv.any')}</option>
                {STATUSES.map((s) => <option key={s} value={s}>{tr(`preq.status.${s}`)}</option>)}
              </select>
            </div>
          </div>
          {shown && shown.length > 0 && (
            <p className="print-only muted">
              {[tr('lst.printAsOf', { date: localToday(new Date()) }), statusFilter ? `${tr('inv.status')}: ${tr(`preq.status.${statusFilter}`)}` : null, tr('lst.printCount', { count: String(shown.length) })].filter(Boolean).join(' · ')}
            </p>
          )}
          {entityId && !list && !error && <p className="empty">{tr('preq.loading')}</p>}
          {shown && shown.length === 0 && (statusFilter
            ? <p className="empty">{tr('preq.noMatch')}</p>
            : <EmptyState icon={ClipboardPen} title={tr('preq.none')} action={newButton || undefined}>{tr('preq.emptyText')}</EmptyState>)}
          {shown && shown.length > 0 && (
            <div className="table-wrap">
              <table>
                <thead>
                  <tr>
                    <th>{tr('inv.colDate')}</th><th>{tr('inv.colNumber')}</th><th>{tr('preq.requestedBy')}</th><th>{tr('preq.neededBy')}</th>
                    <th className="number">{tr('preq.estimate')}</th><th>{tr('inv.status')}</th><th className="no-print" aria-label={tr('inv.actions')} />
                  </tr>
                </thead>
                <tbody>
                  {shown.map((r) => (
                    <tr key={r.id}>
                      <td className="nowrap">{r.request_date}</td>
                      <td><strong className="cell-title">{r.requisition_number}</strong>{r.purchase_order_number && <span className="muted"> → {r.purchase_order_number}</span>}</td>
                      <td>{r.requested_by}</td>
                      <td className="nowrap">{r.needed_by ?? ''}</td>
                      <td className="number">{formatAmount(r.estimated_total)} {r.currency}</td>
                      <td>{badge(r.status)}</td>
                      <td className="row-actions no-print"><button className="button secondary" type="button" onClick={() => void open(r.id)}>{tr('inv.open')}</button></td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          {list && list.length >= 500 && <p className="muted">{tr('preq.newest500')}</p>}
        </section>
      </main>
    </div>
  );
}
