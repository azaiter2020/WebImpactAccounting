'use client';

import { FileSignature, Plus, Printer } from 'lucide-react';
import Link from 'next/link';
import { FormEvent, useEffect, useRef, useState } from 'react';
import { FormDialog } from './FormDialog';
import { ScreenMessage } from './ScreenMessage';
import { EmptyState } from './EmptyState';
import { LoadProblem } from './LoadProblem';
import { useLocale } from './LocaleProvider';
import { RecordDialog } from './RecordDialog';
import { PartyHoldNote } from './PartyHold';
import { OrderLinesEditor } from './OrderLinesEditor';
import { useRecordInAddress } from './useRecordInAddress';
import { usePriceLookup } from './usePriceLookup';
import { useSeries } from './useSeries';
import { PageHeader } from './PageHeader';
import { RecordHistory } from './RecordHistory';
import { AttachmentsPanel } from './AttachmentsPanel';
import { SessionNotice } from './SessionNotice';
import { useSession } from './SessionProvider';
import { Sidebar } from './Sidebar';
import { can } from '../lib/access';
import { errorText } from '../lib/api-error';
import { formatAmount } from '../lib/amounts';
import { listParties, type Party } from '../lib/ar-ap';
import { getOpportunity } from '../lib/crm';
import { listCurrencies, type Currency } from '../lib/currencies';
import { listWarehouses, type Warehouse } from '../lib/inventory';
import { listOrderItems, type OrderItem } from '../lib/orders';
import { localToday } from '../lib/periods';
import { fillEmptyPrices, priceMap, priceNote } from '../lib/price-lists';
import { quotationPrintHref } from '../lib/quotation-print';
import {
  acceptQuotation, decideQuotation, getQuotation, listQuotations, newQuotationForm, quotationActions, quotationEditForm, quotationFormProblem, quotationRequest,
  saveQuotation, suggestedOrderNumber, type Quotation, type QuotationAction, type QuotationDetail, type QuotationForm, type QuotationStatus,
} from '../lib/quotations';
import { listEntities } from '../lib/session';
import { useLoads } from '../lib/use-loads';
import { FormProblem } from './FormProblem';
import { problemIn } from '../lib/form-problem';

const newKey = () => globalThis.crypto?.randomUUID?.() ?? `quo-${Date.now()}-${Math.random().toString(36).slice(2)}`;
const TONE: Record<QuotationStatus, string> = { DRAFT: 'tone-neutral', SENT: 'tone-info', ACCEPTED: 'tone-success', DECLINED: 'tone-warning', CANCELLED: 'tone-neutral' };

/** Sales quotations: offers to customers until a date; an accepted one becomes a sales order. */
export function QuotationsScreen() {
  const { token, entityId, access } = useSession();
  const { locale, t: tr } = useLocale();
  const canCreate = can(access, 'createQuotation');
  /** A company without stock has none. */
  const hasWarehouses = can(access, 'readWarehouses');
  const canOrder = can(access, 'createSalesOrder');
  const [baseCurrency, setBaseCurrency] = useState('');
  const [parties, setParties] = useState<Party[]>([]);
  const [items, setItems] = useState<OrderItem[]>([]);
  const [warehouses, setWarehouses] = useState<Warehouse[]>([]);
  const [currencies, setCurrencies] = useState<Currency[]>([]);
  const [quotations, setQuotations] = useState<Quotation[] | null>(null);
  const [partyFilter, setPartyFilter] = useState('');
  const [form, setForm] = useState<QuotationForm | null>(null);
  const [formKey, setFormKey] = useState(newKey);
  const [editing, setEditing] = useState<QuotationDetail | null>(null);
  const [submitted, setSubmitted] = useState(false);
  const [selected, setSelected] = useState<QuotationDetail | null>(null);
  const [confirm, setConfirm] = useState<'decline' | 'cancel' | null>(null);
  const [accepting, setAccepting] = useState<{ orderNumber: string; orderDate: string; key: string; tried: boolean } | null>(null);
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
    watch('listParties', listParties(token, entityId, 'ar').then(keep(setParties)));
    watch('listOrderItems', listOrderItems(token, entityId).then(keep(setItems)));
    if (hasWarehouses) watch('listWarehouses', listWarehouses(token, entityId).then(keep(setWarehouses)));
    watch('listCurrencies', listCurrencies(token).then(keep(setCurrencies)));
    listQuotations(token, entityId).then(keep(setQuotations), (e: unknown) => { if (current) setError(errorText(e, tr, tr('fail.loadTheQuotations'))); });
    return () => { current = false; };
  }, [token, entityId, hasWarehouses, tr, watch]);

  async function open(id: string) {
    setError('');
    setConfirm(null);
    setAccepting(null);
    try {
      setSelected(await getQuotation(token, entityId, id));
    } catch (e) {
      setError(errorText(e, tr, tr('fail.loadTheQuotation')));
    }
  }

  const reset = () => { setSubmitted(false); setError(''); setNotice(''); };
  // The quotation and sales order series, read again after each save so the next numbers shown are current.
  const series = useSeries(token, entityId, 'SALES_QUOTATION', canCreate, formKey, form?.orderDate);
  const orderSeries = useSeries(token, entityId, 'SALES_ORDER', canOrder, accepting?.key ?? formKey, accepting?.orderDate);
  const numbered = !editing && series !== null;
  const problem = form ? quotationFormProblem(form, locale, numbered) : null;
  const edit = (change: Partial<QuotationForm>) => setForm((f) => (f ? { ...f, ...change } : f));
  // The customer's price list: lines start at its prices (a price arriving late fills lines still without one).
  const lookup = usePriceLookup(token, entityId, form ? { customerId: form.partyId, date: form.orderDate, currency: form.currency } : null, can(access, 'readPrices'));
  useEffect(() => {
    const prices = priceMap(lookup);
    if (Object.keys(prices).length > 0) setForm((f) => (f ? { ...f, lines: fillEmptyPrices(f.lines, prices) } : f));
  }, [lookup]);

  function chooseParty(partyId: string) {
    const party = parties.find((p) => p.id === partyId);
    const usual = party?.currency && currencies.some((c) => c.code === party.currency) ? party.currency : null;
    edit({ partyId, ...(usual ? { currency: usual } : {}) });
  }

  function startNew() {
    setForm(newQuotationForm(localToday(new Date()), baseCurrency));
    setEditing(null);
    setSelected(null);
    reset();
  }

  useRecordInAddress(Boolean(token && entityId), (id) => void open(id));
  // From an opportunity: ?opportunity=<id> starts a quotation for its customer, once.
  const asked = useRef(false);
  useEffect(() => {
    if (!token || !entityId || !canCreate || asked.current) return;
    asked.current = true;
    const id = new globalThis.URLSearchParams(globalThis.location.search).get('opportunity');
    if (!id) return;
    getOpportunity(token, entityId, id).then((o) => {
      if (o.customerId) setForm({ ...newQuotationForm(localToday(new Date()), o.currency), partyId: o.customerId, opportunity: { id: o.id, number: o.number, title: o.title, customerId: o.customerId } });
    }, (e: unknown) => setError(errorText(e, tr, tr('crm.opp.loadFailed'))));
  }, [token, entityId, canCreate, tr]);

  function startEdit(q: QuotationDetail) {
    setForm(quotationEditForm(q));
    setEditing(q);
    setSelected(null);
    reset();
  }

  async function reload(id: string) {
    setQuotations(await listQuotations(token, entityId));
    await open(id);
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
      const saved = await saveQuotation(token, entityId, quotationRequest(form, editing ? null : formKey), editing?.id ?? null);
      const id = editing?.id ?? saved.id;
      setNotice(tr('quo.saved', { number: saved.quotation_number }));
      setForm(null);
      setEditing(null);
      setSubmitted(false);
      setFormKey(newKey());
      await reload(id);
    } catch (e) {
      setError(errorText(e, tr, tr('fail.saveTheQuotation')));
    } finally {
      setBusy(false);
    }
  }

  async function decide(q: QuotationDetail, action: QuotationAction) {
    setBusy(true);
    setError('');
    setNotice('');
    try {
      await decideQuotation(token, entityId, q.id, action);
      setNotice(tr(action === 'send' ? 'quo.sentDone' : action === 'decline' ? 'quo.declinedDone' : 'quo.cancelledDone', { number: q.quotation_number }));
      await reload(q.id);
    } catch (e) {
      setError(errorText(e, tr, tr('fail.changeTheQuotation')));
    } finally {
      setBusy(false);
      setConfirm(null);
    }
  }

  async function accept(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!selected || !accepting) return;
    if ((!accepting.orderNumber.trim() && !orderSeries) || !accepting.orderDate) { setAccepting({ ...accepting, tried: true }); return; }
    setBusy(true);
    setError('');
    setNotice('');
    try {
      const made = await acceptQuotation(token, entityId, selected.id,
        { orderNumber: accepting.orderNumber.trim(), orderDate: accepting.orderDate, idempotencyKey: accepting.key });
      setNotice(tr('quo.acceptedDone', { number: selected.quotation_number, order: made.orderNumber }));
      await reload(selected.id);
    } catch (e) {
      setError(errorText(e, tr, tr('fail.acceptTheQuotation')));
    } finally {
      setBusy(false);
    }
  }

  const statusLabel = (s: QuotationStatus) => tr(`quo.status.${s}`);
  const badge = (q: Quotation) => (
    <>
      <span className={`state ${TONE[q.status]}`}>{statusLabel(q.status)}</span>
      {q.expired && <> <span className="state tone-warning">{tr('quo.expired')}</span></>}
    </>
  );
  const warehouseName = (id: string | null) => {
    const w = warehouses.find((x) => x.id === id);
    return w ? `${w.code} ${w.name}` : '';
  };
  const shown = quotations?.filter((q) => !partyFilter || q.party_id === partyFilter) ?? null;
  const actions = selected && canCreate ? quotationActions(selected) : null;
  const detailDiscounts = !!selected?.lines.some((l) => Number(l.discount_amount) !== 0);
  const detailWarehouses = !!selected?.lines.some((l) => l.warehouse_id);
  const newButton = canCreate && (
    <button className="button" type="button" disabled={!entityId || !baseCurrency} onClick={startNew}>
      <Plus size={16} aria-hidden="true" /> {tr('quo.new')}
    </button>
  );

  return (
    <div className="shell">
      <Sidebar active="ar-quotations" />
      <main className="main">
        <PageHeader screen="ar-quotations" title={tr('quo.title')} actionsClassName="no-print"
          actions={<>
            <button className="button secondary" type="button" disabled={!shown || shown.length === 0} onClick={() => globalThis.print()}>
              <Printer size={16} aria-hidden="true" /> {tr('report.print')}
            </button>
            <Link className="button secondary" href="/ar/orders">{tr('quo.ordersLink')}</Link>
            {newButton}
          </>} />

        <SessionNotice />
        <LoadProblem loads={loads} />
        <ScreenMessage text={error} />
        <ScreenMessage ok text={notice} />

        {form && (
          <FormDialog title={editing ? tr('quo.editTitle', { number: editing.quotation_number }) : tr('quo.new')} onClose={() => { setForm(null); setEditing(null); }}>
            <p className="muted">{tr('quo.intro')}</p>
            {form.opportunity && form.opportunity.customerId === form.partyId && <p>{tr('crm.opp.quotationFor', { number: form.opportunity.number, title: form.opportunity.title })}</p>}
            <form className="form" onSubmit={(e) => void save(e)}>
              <div className="field">
                <label htmlFor="quo-party">{tr('inv.ar.party')}</label>
                <select id="quo-party" required value={form.partyId} onChange={(e) => chooseParty(e.target.value)}>
                  <option value="">{tr('inv.ar.chooseParty')}</option>
                  {parties.filter((p) => p.is_active).map((p) => <option key={p.id} value={p.id}>{p.code} {p.name}</option>)}
                </select>
                <PartyHoldNote party={parties.find((p) => p.id === form.partyId)} kind="ar" />
                {parties.length === 0 && <span className="muted">{tr('inv.ar.noParties')} <Link href="/ar">{tr('inv.addOne')}</Link>.</span>}
              </div>
              <div className="field">
                <label htmlFor="quo-number">{tr('quo.number')}</label>
                <input id="quo-number" required={!numbered} maxLength={100} value={form.orderNumber} onChange={(e) => edit({ orderNumber: e.target.value })}
                  placeholder={numbered && series ? series.next : undefined} aria-describedby={numbered ? 'quo-number-hint' : undefined} />
                {numbered && series && <span className="muted" id="quo-number-hint">{tr('dseries.leaveEmpty', { next: series.next })}</span>}
              </div>
              <div className="field">
                <label htmlFor="quo-date">{tr('quo.date')}</label>
                <input id="quo-date" type="date" required value={form.orderDate} onChange={(e) => edit({ orderDate: e.target.value })} />
              </div>
              <div className="field">
                <label htmlFor="quo-valid">{tr('quo.validUntil')}</label>
                <input id="quo-valid" type="date" required min={form.orderDate} value={form.validUntil} onChange={(e) => edit({ validUntil: e.target.value })} />
              </div>
              <div className="field">
                <label htmlFor="quo-currency">{tr('inv.currency')}</label>
                <select id="quo-currency" value={form.currency} onChange={(e) => edit({ currency: e.target.value })}>
                  {currencies.map((c) => <option key={c.code} value={c.code}>{c.code} {c.nameEn}</option>)}
                </select>
              </div>
              <div className="field full-line">
                <label htmlFor="quo-note">{tr('quo.note')}</label>
                <textarea id="quo-note" rows={2} maxLength={2000} value={form.note} onChange={(e) => edit({ note: e.target.value })} />
              </div>
              <OrderLinesEditor form="quo" lines={form.lines} currency={form.currency} onChange={(lines) => edit({ lines })}
                items={items} warehouses={warehouses} discounts
                listPrices={lookup ? priceMap(lookup) : undefined} priceNote={priceNote(lookup, locale)} />
              <FormProblem problem={submitted && problem} form="quo" />
              <div className="actions">
                <button className="button" type="submit" disabled={busy}>{tr('quo.save')}</button>
                <button className="button secondary" type="button" onClick={() => { setForm(null); setEditing(null); }}>{tr('inv.cancel')}</button>
              </div>
            </form>
          </FormDialog>
        )}

        {selected && (
          <RecordDialog recordId={selected.id} onClose={() => setSelected(null)}>
            <section className="panel no-print">
              <div className="topbar">
                <h2>{tr('quo.titleOne', { number: selected.quotation_number })}</h2>
                <div className="actions">
                  <Link className="button secondary" href={quotationPrintHref(selected.id)}>{tr('quo.print')}</Link>
                </div>
              </div>
              <dl className="facts">
                <dt>{tr('inv.ar.party')}</dt><dd>{selected.party_code} {selected.party_name}</dd>
                <dt>{tr('quo.date')}</dt><dd>{selected.quotation_date}</dd>
                <dt>{tr('quo.validUntil')}</dt><dd>{selected.valid_until}</dd>
                <dt>{tr('inv.subtotal')}</dt><dd>{formatAmount(selected.subtotal)} {selected.currency}</dd>
                <dt>{tr('inv.tax')}</dt><dd>{formatAmount(selected.tax_amount)} {selected.currency}</dd>
                <dt>{tr('inv.total')}</dt><dd><strong>{formatAmount(selected.total_amount)} {selected.currency}</strong></dd>
                <dt>{tr('inv.status')}</dt><dd>{badge(selected)}</dd>
                {selected.sales_order_number && <><dt>{tr('quo.order')}</dt><dd><Link href="/ar/orders">{selected.sales_order_number}</Link></dd></>}
                {selected.note && <><dt>{tr('quo.note')}</dt><dd>{selected.note}</dd></>}
              </dl>
              {selected.expired && <p className="warning-text">{tr('quo.expiredNote', { date: selected.valid_until })}</p>}
              <div className="table-wrap">
                <table>
                  <thead>
                    <tr>
                      <th>#</th><th>{tr('ord.item')}</th>{detailWarehouses && <th>{tr('ord.warehouse')}</th>}
                      <th className="number">{tr('inv.quantity')}</th><th className="number">{tr('inv.price')}</th>
                      {detailDiscounts && <th className="number">{tr('ord.discount')}</th>}
                      <th className="number">{tr('inv.tax')}</th><th className="number">{tr('inv.total')}</th>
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
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>

              {accepting && (
                <FormDialog title={tr('quo.accept')} onClose={() => setAccepting(null)}>
                  <form className="form" onSubmit={(e) => void accept(e)}>
                    <p className="muted full-line">{tr('quo.acceptNote')}</p>
                    <div className="field">
                      <label htmlFor="quo-order-number">{tr('quo.orderNumber')}</label>
                      <input id="quo-order-number" required={!orderSeries} maxLength={100} value={accepting.orderNumber} onChange={(e) => setAccepting({ ...accepting, orderNumber: e.target.value })}
                        placeholder={orderSeries?.next} aria-describedby={orderSeries ? 'quo-order-number-hint' : undefined} />
                      {orderSeries && <span className="muted" id="quo-order-number-hint">{tr('dseries.leaveEmpty', { next: orderSeries.next })}</span>}
                    </div>
                    <div className="field">
                      <label htmlFor="quo-order-date">{tr('quo.orderDate')}</label>
                      <input id="quo-order-date" type="date" required max={selected.valid_until} value={accepting.orderDate} onChange={(e) => setAccepting({ ...accepting, orderDate: e.target.value })} />
                    </div>
                    <FormProblem problem={accepting.tried && !accepting.orderNumber.trim() && !orderSeries && problemIn('order-number', tr('quo.problem.orderNumber'))} form="quo" />
                    <div className="actions full-line">
                      <button className="button" type="submit" disabled={busy}>{tr('quo.acceptIt')}</button>
                      <button className="button secondary" type="button" onClick={() => setAccepting(null)}>{tr('inv.cancel')}</button>
                    </div>
                  </form>
                </FormDialog>
              )}

              {actions && (
                <div className="actions">
                  {confirm ? (
                    <>
                      <span className="warning-text">{tr(confirm === 'cancel' ? 'quo.confirmCancel' : 'quo.confirmDecline', { number: selected.quotation_number })}</span>
                      <button className="button danger" type="button" disabled={busy} onClick={() => void decide(selected, confirm)}>
                        {tr(confirm === 'cancel' ? 'quo.yesCancel' : 'quo.yesDecline')}
                      </button>
                      <button className="button secondary" type="button" onClick={() => setConfirm(null)}>{tr('quo.keep')}</button>
                    </>
                  ) : (
                    <>
                      {actions.accept && canOrder && (
                        <button className="button" type="button" disabled={busy} onClick={() => setAccepting({
                          orderNumber: orderSeries ? '' : suggestedOrderNumber(selected.quotation_number), orderDate: localToday(new Date()) > selected.valid_until ? selected.valid_until : localToday(new Date()),
                          key: newKey(), tried: false,
                        })}>{tr('quo.accept')}</button>
                      )}
                      {actions.send && <button className="button secondary" type="button" disabled={busy} onClick={() => void decide(selected, 'send')}>{tr('quo.send')}</button>}
                      {actions.edit && <button className="button secondary" type="button" disabled={busy} onClick={() => startEdit(selected)}>{tr('quo.edit')}</button>}
                      {actions.decline && <button className="button secondary" type="button" disabled={busy} onClick={() => setConfirm('decline')}>{tr('quo.decline')}</button>}
                      {actions.cancel && <button className="button secondary" type="button" disabled={busy} onClick={() => setConfirm('cancel')}>{tr('quo.cancel')}</button>}
                    </>
                  )}
                </div>
              )}
              {entityId && (
                <AttachmentsPanel token={token} entityId={entityId} ownerType="sales_quotation" ownerId={selected.id} status={selected.status}
                  canRead={can(access, 'readAttachments')} canAttach={can(access, 'attachFiles')} canRemove={can(access, 'removeAttachments')} />
              )}
              <RecordHistory token={token} subjectType="sales_quotation" subjectId={selected.id} canRead={can(access, 'readAudit')} />
            </section>
          </RecordDialog>
        )}

        <section className="panel">
          <div className="toolbar">
            <h2>{tr('quo.list')}</h2>
            <div className="toolbar-end inline-form no-print">
              <label htmlFor="quo-filter-party">{tr('inv.ar.party')}</label>
              <select id="quo-filter-party" value={partyFilter} onChange={(e) => setPartyFilter(e.target.value)}>
                <option value="">{tr('inv.any')}</option>
                {parties.map((p) => <option key={p.id} value={p.id}>{p.code} {p.name}</option>)}
              </select>
            </div>
          </div>
          {shown && shown.length > 0 && (
            <p className="print-only muted">
              {[tr('lst.printAsOf', { date: localToday(new Date()) }), partyFilter ? `${tr('inv.ar.party')}: ${parties.find((p) => p.id === partyFilter)?.name ?? ''}` : null, tr('lst.printCount', { count: String(shown.length) })].filter(Boolean).join(' · ')}
            </p>
          )}
          {entityId && !quotations && !error && <p className="empty">{tr('quo.loading')}</p>}
          {shown && shown.length === 0 && (partyFilter
            ? <p className="empty">{tr('quo.noMatch')}</p>
            : <EmptyState icon={FileSignature} title={tr('quo.none')} action={newButton || undefined}>{tr('quo.emptyText')}</EmptyState>)}
          {shown && shown.length > 0 && (
            <div className="table-wrap">
              <table>
                <thead>
                  <tr>
                    <th>{tr('inv.colDate')}</th><th>{tr('inv.colNumber')}</th><th>{tr('inv.ar.party')}</th><th>{tr('quo.validUntil')}</th>
                    <th className="number">{tr('inv.total')}</th><th>{tr('inv.status')}</th><th className="no-print" aria-label={tr('inv.actions')} />
                  </tr>
                </thead>
                <tbody>
                  {shown.map((q) => (
                    <tr key={q.id}>
                      <td className="nowrap">{q.quotation_date}</td>
                      <td><strong className="cell-title">{q.quotation_number}</strong>{q.sales_order_number && <span className="muted"> → {q.sales_order_number}</span>}</td>
                      <td>{q.party_name}</td>
                      <td className="nowrap">{q.valid_until}</td>
                      <td className="number">{formatAmount(q.total_amount)} {q.currency}</td>
                      <td>{badge(q)}</td>
                      <td className="row-actions no-print"><button className="button secondary" type="button" onClick={() => void open(q.id)}>{tr('inv.open')}</button></td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          {quotations && quotations.length >= 500 && <p className="muted">{tr('quo.newest500')}</p>}
        </section>
      </main>
    </div>
  );
}
