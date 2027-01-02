'use client';

import { SeriesHint } from './SeriesHint';
import { Archive, ArchiveRestore, Plus, Printer, Trash2 } from 'lucide-react';
import Link from 'next/link';
import { FormEvent, useEffect, useMemo, useState } from 'react';
import { errorText } from '../lib/api-error';
import { formatAmount } from '../lib/amounts';
import { accountLabel, accountName, postableAccounts, type Account } from '../lib/fx-revaluation';
import type { Item, Warehouse } from '../lib/inventory';
import { describeSource } from '../lib/journals';
import { bomPrintHref } from '../lib/bom-print';
import { productionOrderPrintHref } from '../lib/production-order-print';
import {
  CONVERSION_ACCOUNT_TYPES, PRODUCTION_MOVEMENT_TYPES, WIP_ACCOUNT_TYPES, blankBom, blankBomLine, bomForm, bomRequest, cancelOrder, completeOrder,
  createBom, createOrder, getBom, issueMaterials, materialLines, orderActions, plannedNeeds, productionItems, releaseOrder, returnMaterials,
  saveManufacturingAccounts, shortOf, stillToIssue, trimQuantity, unitCost, updateBom,
  type Bom, type BomDetail, type BomForm, type BomProblem, type ManufacturingAccounts, type OrderDetail, type OrderStatus, type ProductionOrder, type WipReconciliation,
} from '../lib/manufacturing';
import { today } from '../lib/reconciliation';
import { FormDialog } from './FormDialog';
import { FormProblem } from './FormProblem';
import { problemIn, type Problem } from '../lib/form-problem';
import { useLocale } from './LocaleProvider';
import { useSeries } from './useSeries';
import { RecordDialog } from './RecordDialog';

/**
 * The working parts of the manufacturing screen: bills of materials, adding a
 * production order, an order's materials and steps, and the work-in-progress
 * accounts with their reconciliation.
 */

type Notify = (text: string, ok: boolean) => void;

export const ORDER_TONE: Record<OrderStatus, string> = {
  DRAFT: 'tone-neutral', RELEASED: 'tone-info', COMPLETED: 'tone-success', CANCELLED: 'tone-warning',
};

const itemName = (row: { item_code: string; item_name: string; item_name_ar?: string | null | undefined }, locale: string) =>
  `${row.item_code} ${locale === 'ar' && row.item_name_ar ? row.item_name_ar : row.item_name}`;
const quantity = (value: string | null | undefined) => (value ? formatAmount(trimQuantity(value), Math.min(6, (trimQuantity(value).split('.')[1] ?? '').length)) : '—');

// ---------- Bills of materials ----------

export function BomsPanel({ token, entityId, boms, items, canManage, notify, onChanged }: {
  token: string | null; entityId: string; boms: Bom[] | null; items: Item[]; canManage: boolean; notify: Notify; onChanged: () => Promise<void>;
}) {
  const [editing, setEditing] = useState<BomDetail | 'new' | null>(null);
  const [busy, setBusy] = useState(false);
  const { t, locale } = useLocale();

  async function open(id: string) {
    try {
      setEditing(await getBom(token, entityId, id));
    } catch (e) {
      notify(errorText(e, t, t('mf.bom.loadFailed')), false);
    }
  }

  async function toggle(bom: Bom) {
    setBusy(true);
    try {
      await updateBom(token, entityId, bom.id, { isActive: !bom.is_active });
      notify(t(bom.is_active ? 'mf.bom.retired' : 'mf.bom.restored', { code: bom.code }), true);
      await onChanged();
    } catch (e) {
      notify(errorText(e, t, t('mf.bom.changeFailed')), false);
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      {canManage && editing && (
        <BomEditor key={editing === 'new' ? 'new' : editing.id} token={token} entityId={entityId} bom={editing === 'new' ? null : editing} items={items}
          notify={notify} onDone={async (saved) => { setEditing(null); if (saved) await onChanged(); }} />
      )}
      <section className="panel">
        <div className="toolbar">
          <h2>{t('mf.boms')} {boms && <span className="tab-count">{boms.length}</span>}</h2>
          {canManage && (
            <button className="button" type="button" onClick={() => setEditing('new')}><Plus size={16} aria-hidden="true" /> {t('mf.bom.new')}</button>
          )}
        </div>
        <p className="muted">{t('mf.bom.intro')}</p>
        {!boms && <p className="empty">{t('mf.loading')}</p>}
        {boms && boms.length === 0 && <p className="empty">{t('mf.bom.none')}</p>}
        {boms && boms.length > 0 && (
          <div className="table-wrap">
            <table>
              <thead><tr><th>{t('mf.bom.code')}</th><th>{t('mf.bom.name')}</th><th>{t('mf.bom.makes')}</th><th className="number">{t('mf.bom.output')}</th><th className="number">{t('mf.bom.lines')}</th><th>{t('mf.status')}</th><th aria-label={t('mf.actions')} /></tr></thead>
              <tbody>
                {boms.map((bom) => (
                  <tr key={bom.id}>
                    <td><span className="account-code">{bom.code}</span></td>
                    <td><strong className="cell-title">{bom.name}</strong></td>
                    <td>{itemName(bom, locale)}</td>
                    <td className="number">{quantity(bom.output_quantity)}</td>
                    <td className="number">{bom.line_count ?? '—'}</td>
                    <td><span className={`state ${bom.is_active ? 'tone-success' : 'tone-neutral'}`}>{bom.is_active ? t('stk.active') : t('stk.inactive')}</span></td>
                    <td className="row-actions">
                      <button className="button secondary" type="button" onClick={() => void open(bom.id)}>{canManage ? t('mf.bom.edit') : t('mf.open')}</button>
                      <Link className="icon-button" href={bomPrintHref(bom.id)} title={t('bomprint.printOne', { code: bom.code })} aria-label={t('bomprint.printOne', { code: bom.code })}>
                        <Printer size={16} aria-hidden="true" />
                      </Link>
                      {canManage && (
                        <button className="icon-button" type="button" disabled={busy} title={t(bom.is_active ? 'stk.wh.retire' : 'stk.wh.restore')}
                          aria-label={`${t(bom.is_active ? 'stk.wh.retire' : 'stk.wh.restore')} ${bom.code}`} onClick={() => void toggle(bom)}>
                          {bom.is_active ? <Archive size={16} aria-hidden="true" /> : <ArchiveRestore size={16} aria-hidden="true" />}
                        </button>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
      {!canManage && editing && editing !== 'new' && <BomView bom={editing} onClose={() => setEditing(null)} />}
    </>
  );
}

function BomView({ bom, onClose }: { bom: BomDetail; onClose: () => void }) {
  const { t, locale } = useLocale();
  return (
    <RecordDialog onClose={onClose}>
      <section className="panel">
        <div className="toolbar">
          <h2>{t('mf.bom.title', { code: bom.code })}</h2>
        </div>
        <p>{t('mf.bom.makesLine', { quantity: quantity(bom.output_quantity), item: itemName(bom, locale) })}</p>
        <BomLinesTable bom={bom} />
      </section>
    </RecordDialog>
  );
}

function BomLinesTable({ bom }: { bom: BomDetail }) {
  const { t, locale } = useLocale();
  return (
    <div className="table-wrap">
      <table>
        <thead><tr><th>#</th><th>{t('mf.material')}</th><th className="number">{t('mf.quantity')}</th><th>{t('stk.colUnit')}</th><th className="number">{t('mf.bom.scrap')}</th></tr></thead>
        <tbody>
          {bom.lines.map((line) => (
            <tr key={line.line_number}>
              <td>{line.line_number}</td><td>{itemName(line, locale)}</td><td className="number">{quantity(line.quantity)}</td>
              <td>{line.uom}</td><td className="number">{trimQuantity(line.scrap_percent)}%</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/** The field a bill's problem is about; a line's is on that line. */
const BOM_FIELD: Partial<Record<BomProblem, (line: number) => string>> = {
  name: () => 'name', finishedItem: () => 'item', output: () => 'output',
  lineItem: (n) => `line-${n}-item`, twice: (n) => `line-${n}-item`, isOutput: (n) => `line-${n}-item`,
  lineQuantity: (n) => `line-${n}-quantity`, scrap: (n) => `line-${n}-scrap`,
};

function BomEditor({ token, entityId, bom, items, notify, onDone }: {
  token: string | null; entityId: string; bom: BomDetail | null; items: Item[]; notify: Notify; onDone: (saved: boolean) => Promise<void>;
}) {
  const [form, setForm] = useState<BomForm>(() => (bom ? bomForm(bom) : blankBom()));
  const series = useSeries(token, entityId, 'BOM', !bom);
  const [problem, setProblem] = useState<Problem | string>('');
  const [busy, setBusy] = useState(false);
  const { t, locale } = useLocale();
  const { finished, materials } = useMemo(() => productionItems(items), [items]);
  const locked = Boolean(bom?.used);
  const label = (i: Item) => `${i.code} ${i.name}`;
  const setLine = (index: number, change: Partial<BomForm['lines'][number]>) =>
    setForm({ ...form, lines: form.lines.map((l, i) => (i === index ? { ...l, ...change } : l)) });

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const request = bomRequest(form);
    if ('problem' in request) {
      setProblem(problemIn(BOM_FIELD[request.problem]?.(request.line ?? 0), t(`mf.bom.problem.${request.problem}`, { line: request.line ?? '' })));
      return;
    }
    setProblem('');
    setBusy(true);
    let code = request.body.code;
    try {
      if (bom) {
        const { name, outputQuantity, lines } = request.body;
        await updateBom(token, entityId, bom.id, locked ? { name } : { name, outputQuantity, lines });
      } else {
        code = (await createBom(token, entityId, request.body)).code;
      }
      notify(t(bom ? 'mf.bom.saved' : 'mf.bom.created', { code }), true);
      await onDone(true);
    } catch (e) {
      setProblem(errorText(e, t, t('mf.bom.saveFailed')));
    } finally {
      setBusy(false);
    }
  }

  return (
    <FormDialog title={bom ? t('mf.bom.title', { code: bom.code }) : t('mf.bom.new')} onClose={() => void onDone(false)}>
      {finished.length === 0 && !bom && <p className="warning-text">{t('mf.bom.noFinished')}</p>}
      {locked && <p className="muted">{t('mf.bom.locked')}</p>}
      <form className="form" onSubmit={(e) => void save(e)}>
        <div className="field"><label htmlFor="bom-code">{t('mf.bom.code')}</label>
          <input id="bom-code" value={form.code} maxLength={50} disabled={Boolean(bom)} onChange={(e) => setForm({ ...form, code: e.target.value })} required={!bom && !series}
            placeholder={bom ? undefined : series?.next} aria-describedby={!bom && series ? 'bom-code-hint' : undefined} />
          {!bom && <SeriesHint id="bom-code-hint" series={series} />}</div>
        <div className="field"><label htmlFor="bom-name">{t('mf.bom.name')}</label>
          <input id="bom-name" value={form.name} maxLength={200} onChange={(e) => setForm({ ...form, name: e.target.value })} required /></div>
        <div className="field"><label htmlFor="bom-item">{t('mf.bom.makes')}</label>
          <select id="bom-item" value={form.finishedItemId} disabled={Boolean(bom)} onChange={(e) => setForm({ ...form, finishedItemId: e.target.value })} required>
            <option value="">{t('mf.choose')}</option>
            {bom && !finished.some((i) => i.id === bom.finished_item_id) && <option value={bom.finished_item_id}>{itemName(bom, locale)}</option>}
            {finished.map((i) => <option key={i.id} value={i.id}>{label(i)}</option>)}
          </select></div>
        <div className="field"><label htmlFor="bom-output">{t('mf.bom.output')}</label>
          <input id="bom-output" inputMode="decimal" value={form.outputQuantity} disabled={locked} onChange={(e) => setForm({ ...form, outputQuantity: e.target.value })} required /></div>

        <div className="full-line">
          <h3>{t('mf.bom.materials')}</h3>
          <div className="table-wrap">
            <table>
              <thead><tr><th>#</th><th>{t('mf.material')}</th><th>{t('mf.quantity')}</th><th>{t('mf.bom.scrap')}</th><th aria-label={t('mf.actions')} /></tr></thead>
              <tbody>
                {form.lines.map((line, index) => (
                  <tr key={index}>
                    <td>{index + 1}</td>
                    <td>
                      <select id={`bom-line-${index + 1}-item`} aria-label={t('mf.bom.lineItem', { n: index + 1 })} value={line.itemId} disabled={locked} onChange={(e) => setLine(index, { itemId: e.target.value })}>
                        <option value="">{t('mf.choose')}</option>
                        {bom?.lines.filter((l) => l.item_id === line.itemId && !materials.some((i) => i.id === l.item_id))
                          .map((l) => <option key={l.item_id} value={l.item_id}>{itemName(l, locale)}</option>)}
                        {materials.filter((i) => i.id !== form.finishedItemId).map((i) => (
                          <option key={i.id} value={i.id}>{label(i)}{i.production_role === 'RAW_MATERIAL' ? '' : ` (${t(i.production_role ? `stk.role.${i.production_role}` : 'stk.role.none')})`}</option>
                        ))}
                      </select>
                    </td>
                    <td><input id={`bom-line-${index + 1}-quantity`} aria-label={t('mf.bom.lineQuantity', { n: index + 1 })} inputMode="decimal" value={line.quantity} disabled={locked}
                      onChange={(e) => setLine(index, { quantity: e.target.value })} /></td>
                    <td><input id={`bom-line-${index + 1}-scrap`} aria-label={t('mf.bom.lineScrap', { n: index + 1 })} inputMode="decimal" value={line.scrapPercent} disabled={locked}
                      onChange={(e) => setLine(index, { scrapPercent: e.target.value })} /></td>
                    <td>{!locked && form.lines.length > 1 && (
                      <button className="icon-button" type="button" title={t('mf.bom.removeLine')} aria-label={t('mf.bom.removeLineN', { n: index + 1 })}
                        onClick={() => setForm({ ...form, lines: form.lines.filter((_, i) => i !== index) })}><Trash2 size={16} aria-hidden="true" /></button>
                    )}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {!locked && (
            <button className="button secondary" type="button" onClick={() => setForm({ ...form, lines: [...form.lines, blankBomLine()] })}>
              <Plus size={16} aria-hidden="true" /> {t('mf.bom.addLine')}
            </button>
          )}
        </div>
        <FormProblem problem={problem} form="bom" />
        <div className="actions">
          <button className="button" type="submit" disabled={busy}>{bom ? t('mf.bom.save') : t('mf.bom.create')}</button>
          <button className="button secondary" type="button" onClick={() => void onDone(false)}>{t('stk.cancel')}</button>
        </div>
      </form>
    </FormDialog>
  );
}

// ---------- Adding a production order ----------

export function NewOrderForm({ token, entityId, boms, warehouses, notify, onCreated, onCancel }: {
  token: string | null; entityId: string; boms: Bom[]; warehouses: Warehouse[]; notify: Notify;
  onCreated: (order: OrderDetail) => Promise<void>; onCancel: () => void;
}) {
  const active = boms.filter((b) => b.is_active);
  const usable = warehouses.filter((w) => w.is_active);
  const [form, setForm] = useState({
    orderNumber: '', bomId: '', quantity: '', plannedDate: today(), materialsWarehouseId: usable[0]?.id ?? '', outputWarehouseId: usable[0]?.id ?? '', notes: '',
  });
  // The production order series: an order left without a number takes its next one.
  const series = useSeries(token, entityId, 'PRODUCTION_ORDER', true, null, form.plannedDate);
  const [bom, setBom] = useState<BomDetail | null>(null);
  const [key] = useState(() => `ui-production-${Date.now()}`);
  const [problem, setProblem] = useState<Problem | string>('');
  const [busy, setBusy] = useState(false);
  const { t, locale } = useLocale();

  useEffect(() => {
    if (!form.bomId) return;
    let current = true;
    getBom(token, entityId, form.bomId).then((loaded) => {
      if (!current) return;
      setBom(loaded);
      setForm((f) => (f.quantity ? f : { ...f, quantity: trimQuantity(loaded.output_quantity) }));
    }, () => { if (current) setBom(null); });
    return () => { current = false; };
  }, [token, entityId, form.bomId]);

  const shownBom = bom && bom.id === form.bomId ? bom : null;
  const needs = shownBom ? plannedNeeds(shownBom, form.quantity) : [];

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!form.orderNumber.trim() && !series) { setProblem(problemIn('number', t('mf.order.problem.number'))); return; }
    if (!form.bomId) { setProblem(problemIn('bom', t('mf.order.problem.bom'))); return; }
    if (!/^\d+(\.\d{1,6})?$/.test(form.quantity.trim()) || Number(form.quantity) <= 0) { setProblem(problemIn('quantity', t('mf.order.problem.quantity'))); return; }
    if (!form.materialsWarehouseId || !form.outputWarehouseId) { setProblem(problemIn(form.materialsWarehouseId ? 'to' : 'from', t('mf.order.problem.warehouse'))); return; }
    setProblem('');
    setBusy(true);
    try {
      const order = await createOrder(token, entityId, {
        orderNumber: form.orderNumber.trim(), bomId: form.bomId, quantity: form.quantity.trim(), plannedDate: form.plannedDate,
        materialsWarehouseId: form.materialsWarehouseId, outputWarehouseId: form.outputWarehouseId,
        ...(form.notes.trim() ? { notes: form.notes.trim() } : {}), idempotencyKey: key,
      });
      notify(t('mf.order.created', { number: order.order_number }), true);
      await onCreated(order);
    } catch (e) {
      setProblem(errorText(e, t, t('mf.order.createFailed')));
    } finally {
      setBusy(false);
    }
  }

  return (
    <FormDialog title={t('mf.order.new')} onClose={onCancel}>
      {active.length === 0 && <p className="warning-text">{t('mf.order.noBoms')}</p>}
      <form className="form" onSubmit={(e) => void save(e)}>
        <div className="field"><label htmlFor="po-number">{t('mf.order.number')}</label>
          <input id="po-number" value={form.orderNumber} maxLength={100} onChange={(e) => setForm({ ...form, orderNumber: e.target.value })} required={!series} autoFocus
            placeholder={series?.next} aria-describedby={series ? 'po-number-hint' : undefined} />
          {series && <span className="muted" id="po-number-hint">{t('dseries.leaveEmpty', { next: series.next })}</span>}</div>
        <div className="field"><label htmlFor="po-bom">{t('mf.order.bom')}</label>
          <select id="po-bom" value={form.bomId} onChange={(e) => { setForm({ ...form, bomId: e.target.value, quantity: '' }); setBom(null); }} required>
            <option value="">{t('mf.choose')}</option>
            {active.map((b) => <option key={b.id} value={b.id}>{b.code} · {itemName(b, locale)}</option>)}
          </select></div>
        <div className="field"><label htmlFor="po-quantity">{t('mf.order.quantity')}</label>
          <input id="po-quantity" inputMode="decimal" value={form.quantity} onChange={(e) => setForm({ ...form, quantity: e.target.value })} required /></div>
        <div className="field"><label htmlFor="po-date">{t('mf.order.plannedDate')}</label>
          <input id="po-date" type="date" value={form.plannedDate} onChange={(e) => setForm({ ...form, plannedDate: e.target.value })} required /></div>
        <div className="field"><label htmlFor="po-from">{t('mf.order.materialsFrom')}</label>
          <select id="po-from" value={form.materialsWarehouseId} onChange={(e) => setForm({ ...form, materialsWarehouseId: e.target.value })} required>
            <option value="">{t('mf.choose')}</option>
            {usable.map((w) => <option key={w.id} value={w.id}>{w.code} {locale === 'ar' && w.name_ar ? w.name_ar : w.name}</option>)}
          </select></div>
        <div className="field"><label htmlFor="po-to">{t('mf.order.outputTo')}</label>
          <select id="po-to" value={form.outputWarehouseId} onChange={(e) => setForm({ ...form, outputWarehouseId: e.target.value })} required>
            <option value="">{t('mf.choose')}</option>
            {usable.map((w) => <option key={w.id} value={w.id}>{w.code} {locale === 'ar' && w.name_ar ? w.name_ar : w.name}</option>)}
          </select></div>
        <div className="field full-line"><label htmlFor="po-notes">{t('mf.order.notes')}</label>
          <input id="po-notes" value={form.notes} maxLength={500} onChange={(e) => setForm({ ...form, notes: e.target.value })} /></div>
        {shownBom && needs.length > 0 && (
          <div className="full-line">
            <h3>{t('mf.order.needs')}</h3>
            <div className="table-wrap">
              <table>
                <thead><tr><th>{t('mf.material')}</th><th className="number">{t('mf.quantity')}</th><th>{t('stk.colUnit')}</th><th className="number">{t('mf.bom.scrap')}</th></tr></thead>
                <tbody>
                  {shownBom.lines.map((line) => (
                    <tr key={line.item_id}>
                      <td>{itemName(line, locale)}</td>
                      <td className="number">{needs.find((n) => n.itemId === line.item_id)?.quantity ?? '—'}</td>
                      <td>{line.uom}</td><td className="number">{trimQuantity(line.scrap_percent)}%</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        )}
        <FormProblem problem={problem} form="po" />
        <div className="actions">
          <button className="button" type="submit" disabled={busy || active.length === 0}>{t('mf.order.create')}</button>
          <button className="button secondary" type="button" onClick={onCancel}>{t('stk.cancel')}</button>
        </div>
      </form>
    </FormDialog>
  );
}

// ---------- One production order ----------

type Step = 'issue' | 'return' | 'complete' | 'cancel' | null;

export function OrderView({ token, entityId, order, may, notify, onChanged, onClose }: {
  token: string | null; entityId: string; order: OrderDetail; may: { create: boolean; execute: boolean };
  notify: Notify; onChanged: (order: OrderDetail | null) => Promise<void>; onClose: () => void;
}) {
  const [step, setStep] = useState<Step>(null);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<Problem | string>('');
  const { t, locale } = useLocale();
  const actions = orderActions(order, may);
  const perUnit = unitCost(order);

  async function run(work: () => Promise<OrderDetail>, done: string, fallback: string) {
    setBusy(true);
    setProblem('');
    try {
      const updated = await work();
      setStep(null);
      notify(done, true);
      await onChanged(updated);
    } catch (e) {
      setProblem(errorText(e, t, fallback));
    } finally {
      setBusy(false);
    }
  }

  const number = order.order_number;
  return (
    <RecordDialog recordId={order.id} onClose={onClose}>
      <section className="panel run-view">
        <div className="toolbar">
          <h2>{t('mf.order.title', { number })} <span className={`state ${ORDER_TONE[order.status]}`}>{t(`mf.order.status.${order.status}`)}</span></h2>
          <div className="actions">
            <Link className="button secondary" href={productionOrderPrintHref(order.id)}><Printer size={16} aria-hidden="true" /> {t('poprint.print')}</Link>
          </div>
        </div>
        <dl className="facts">
          <dt>{t('mf.order.makes')}</dt><dd>{quantity(order.planned_quantity)} × {itemName(order, locale)} <span className="muted">({t('mf.order.bomCode', { code: order.bom_code })})</span></dd>
          <dt>{t('mf.order.plannedDate')}</dt><dd>{order.planned_date}</dd>
          <dt>{t('mf.order.materialsFrom')}</dt><dd>{order.materials_warehouse_code}</dd>
          <dt>{t('mf.order.outputTo')}</dt><dd>{order.output_warehouse_code}</dd>
          {order.notes && <><dt>{t('mf.order.notes')}</dt><dd>{order.notes}</dd></>}
          {order.status !== 'COMPLETED' && <><dt>{t('mf.wip')}</dt><dd>{formatAmount(order.wip_value)}</dd></>}
          {order.status === 'COMPLETED' && (
            <>
              <dt>{t('mf.order.produced')}</dt><dd>{quantity(order.produced_quantity)} · {order.completed_date}</dd>
              <dt>{t('mf.order.materialCost')}</dt><dd>{formatAmount(order.material_cost)}</dd>
              <dt>{t('mf.order.conversionCost')}</dt><dd>{formatAmount(order.conversion_cost)}</dd>
              <dt>{t('mf.order.finishedValue')}</dt><dd><strong>{formatAmount(order.finished_value)}</strong>{perUnit && <span className="muted"> · {t('mf.order.perUnit', { cost: formatAmount(perUnit, 4) })}</span>}</dd>
              {order.completion_journal_number && <><dt>{t('stk.mv.colJournal')}</dt><dd>{order.completion_journal_number}</dd></>}
            </>
          )}
          {order.status === 'CANCELLED' && order.cancelled_reason && <><dt>{t('mf.order.cancelReason')}</dt><dd>{order.cancelled_reason}</dd></>}
        </dl>

        <h3>{t('mf.order.materials')}</h3>
        <div className="table-wrap">
          <table>
            <thead><tr>
              <th>{t('mf.material')}</th><th className="number">{t('mf.order.required')}</th><th className="number">{t('mf.order.issued')}</th>
              <th className="number">{t('mf.order.toIssue')}</th><th className="number">{t('mf.order.onHand')}</th><th className="number">{t('mf.order.issuedValue')}</th>
            </tr></thead>
            <tbody>
              {order.lines.map((line) => (
                <tr key={line.item_id}>
                  <td>{itemName(line, locale)} <span className="muted">{line.uom}</span></td>
                  <td className="number">{quantity(line.required_quantity)}</td>
                  <td className="number">{quantity(line.issued_quantity)}</td>
                  <td className="number">{stillToIssue(line) || '0'}</td>
                  <td className="number">{quantity(line.on_hand)}{order.status === 'RELEASED' && shortOf(line) && <> <span className="state tone-warning">{t('mf.order.short')}</span></>}</td>
                  <td className="number">{formatAmount(line.issued_value)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>

        {(actions.release || actions.cancel || actions.issue || actions.returnMaterials || actions.complete) && (
          <div className="actions">
            {actions.release && (
              <button className="button" type="button" disabled={busy}
                onClick={() => void run(() => releaseOrder(token, entityId, order.id), t('mf.order.released', { number }), t('mf.order.stepFailed'))}>{t('mf.order.release')}</button>
            )}
            {actions.issue && <button className="button" type="button" disabled={busy} onClick={() => { setStep('issue'); setProblem(''); }}>{t('mf.order.issue')}</button>}
            {actions.complete && <button className="button" type="button" disabled={busy} onClick={() => { setStep('complete'); setProblem(''); }}>{t('mf.order.complete')}</button>}
            {actions.returnMaterials && <button className="button secondary" type="button" disabled={busy} onClick={() => { setStep('return'); setProblem(''); }}>{t('mf.order.return')}</button>}
            {actions.cancel && <button className="button secondary" type="button" disabled={busy} onClick={() => { setStep('cancel'); setProblem(''); }}>{t('mf.order.cancel')}</button>}
          </div>
        )}
        {order.status === 'RELEASED' && !actions.cancel && may.create && <p className="muted">{t('mf.order.cancelHint')}</p>}

        {step === 'issue' && (
          <MaterialsStep key="issue" order={order} kind="issue" busy={busy} problem={problem} setProblem={setProblem} onCancel={() => setStep(null)}
            onSubmit={(date, lines, key) => run(() => issueMaterials(token, entityId, order.id, { date, lines, idempotencyKey: key }), t('mf.order.issuedDone', { number }), t('mf.order.issueFailed'))} />
        )}
        {step === 'return' && (
          <MaterialsStep key="return" order={order} kind="return" busy={busy} problem={problem} setProblem={setProblem} onCancel={() => setStep(null)}
            onSubmit={(date, lines, key) => run(() => returnMaterials(token, entityId, order.id, { date, lines, idempotencyKey: key }), t('mf.order.returnedDone', { number }), t('mf.order.returnFailed'))} />
        )}
        {step === 'complete' && (
          <CompleteStep order={order} busy={busy} problem={problem} setProblem={setProblem} onCancel={() => setStep(null)}
            onSubmit={(body) => run(() => completeOrder(token, entityId, order.id, body), t('mf.order.completedDone', { number }), t('mf.order.completeFailed'))} />
        )}
        {step === 'cancel' && (
          <CancelStep busy={busy} onCancel={() => setStep(null)}
            onSubmit={(reason) => run(() => cancelOrder(token, entityId, order.id, reason), t('mf.order.cancelledDone', { number }), t('mf.order.stepFailed'))} />
        )}
        {problem && <p className="error" role="alert">{typeof problem === 'string' ? problem : problem.text}</p>}

        {order.movements.length > 0 && (
          <>
            <h3>{t('mf.order.movements')}</h3>
            <div className="table-wrap">
              <table>
                <thead><tr><th>{t('stk.mv.date')}</th><th>{t('stk.mv.number')}</th><th>{t('stk.mv.type')}</th><th>{t('stk.mv.item')}</th><th className="number">{t('stk.mv.quantity')}</th><th className="number">{t('stk.mv.colValue')}</th><th>{t('stk.mv.colJournal')}</th></tr></thead>
                <tbody>
                  {order.movements.map((m) => (
                    <tr key={m.id}>
                      <td className="nowrap">{m.movement_date}</td><td className="nowrap">{m.movement_number}</td>
                      <td>{(PRODUCTION_MOVEMENT_TYPES as readonly string[]).includes(m.movement_type) ? t(`stk.mv.type.${m.movement_type as (typeof PRODUCTION_MOVEMENT_TYPES)[number]}`) : m.movement_type}</td>
                      <td><span className="account-code">{m.item_code}</span></td>
                      <td className="number">{quantity(m.quantity)}</td><td className="number">{formatAmount(m.value_change)}</td><td className="nowrap">{m.journal_number ?? '—'}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </>
        )}
      </section>
    </RecordDialog>
  );
}

function MaterialsStep({ order, kind, busy, problem, setProblem, onSubmit, onCancel }: {
  order: OrderDetail; kind: 'issue' | 'return'; busy: boolean; problem: Problem | string; setProblem: (problem: Problem | string) => void;
  onSubmit: (date: string, lines: Array<{ itemId: string; quantity: string }>, key: string) => Promise<void>; onCancel: () => void;
}) {
  const [date, setDate] = useState(today);
  const [quantities, setQuantities] = useState<Record<string, string>>(() => Object.fromEntries(order.lines.map((l) => [l.item_id, kind === 'issue' ? stillToIssue(l) : ''])));
  const [key] = useState(() => `ui-production-${kind}-${Date.now()}`);
  const { t, locale } = useLocale();

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const typed = materialLines(quantities);
    if ('problem' in typed) { setProblem(problemIn(`item-${typed.itemId}`, t('mf.order.problem.lineQuantity'))); return; }
    if (typed.lines.length === 0) { setProblem(t('mf.order.problem.noLines')); return; }
    void onSubmit(date, typed.lines, key);
  }

  return (
    <FormDialog title={t(kind === 'issue' ? 'mf.order.issue' : 'mf.order.return')} onClose={onCancel}>
      <form className="form" onSubmit={submit}>
        <h3 className="full-line">{kind === 'issue' ? t('mf.order.issueTitle') : t('mf.order.returnTitle')}</h3>
        <p className="muted full-line">{kind === 'issue' ? t('mf.order.issueIntro') : t('mf.order.returnIntro')}</p>
        <div className="field"><label htmlFor={`${kind}-date`}>{t('mf.date')}</label><input id={`${kind}-date`} type="date" value={date} onChange={(e) => setDate(e.target.value)} required /></div>
        <div className="full-line table-wrap">
          <table>
            <thead><tr><th>{t('mf.material')}</th><th className="number">{kind === 'issue' ? t('mf.order.toIssue') : t('mf.order.issued')}</th><th>{t('mf.quantity')}</th></tr></thead>
            <tbody>
              {order.lines.filter((l) => kind === 'issue' || Number(l.issued_quantity) > 0).map((line) => (
                <tr key={line.item_id}>
                  <td>{itemName(line, locale)} <span className="muted">{line.uom}</span></td>
                  <td className="number">{kind === 'issue' ? stillToIssue(line) || '0' : quantity(line.issued_quantity)}</td>
                  <td><input id={`${kind}-item-${line.item_id}`} aria-label={t('mf.order.lineQuantity', { item: line.item_code })} inputMode="decimal" value={quantities[line.item_id] ?? ''}
                    onChange={(e) => setQuantities({ ...quantities, [line.item_id]: e.target.value })} /></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <FormProblem problem={problem} form={kind} />
        <div className="actions">
          <button className="button" type="submit" disabled={busy}>{kind === 'issue' ? t('mf.order.issueSubmit') : t('mf.order.returnSubmit')}</button>
          <button className="button secondary" type="button" onClick={onCancel}>{t('stk.cancel')}</button>
        </div>
      </form>
    </FormDialog>
  );
}

function CompleteStep({ order, busy, problem, setProblem, onSubmit, onCancel }: {
  order: OrderDetail; busy: boolean; problem: Problem | string; setProblem: (problem: Problem | string) => void;
  onSubmit: (body: { date: string; producedQuantity: string; conversionCost: string; idempotencyKey: string }) => Promise<void>; onCancel: () => void;
}) {
  const [date, setDate] = useState(today);
  const [produced, setProduced] = useState(() => trimQuantity(order.planned_quantity));
  const [conversion, setConversion] = useState('0');
  const [key] = useState(() => `ui-production-complete-${Date.now()}`);
  const { t } = useLocale();
  // With costs hidden there is nothing to preview.
  const finished = order.wip_value === null ? null : addDecimal(order.wip_value, conversion);
  const preview = unitCost({ finished_value: finished, produced_quantity: produced });

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!/^\d+(\.\d{1,6})?$/.test(produced.trim()) || Number(produced) <= 0) { setProblem(problemIn('produced', t('mf.order.problem.produced'))); return; }
    const cost = conversion.trim() || '0';
    if (!/^\d+(\.\d{1,4})?$/.test(cost)) { setProblem(problemIn('conversion', t('mf.order.problem.conversion'))); return; }
    void onSubmit({ date, producedQuantity: produced.trim(), conversionCost: cost, idempotencyKey: key });
  }

  return (
    <FormDialog title={t('mf.order.complete')} onClose={onCancel}>
      <form className="form" onSubmit={submit}>
        <h3 className="full-line">{t('mf.order.completeTitle')}</h3>
        <p className="muted full-line">{t('mf.order.completeIntro')}</p>
        <div className="field"><label htmlFor="complete-date">{t('mf.date')}</label><input id="complete-date" type="date" value={date} onChange={(e) => setDate(e.target.value)} required /></div>
        <div className="field"><label htmlFor="complete-produced">{t('mf.order.producedQuantity')}</label>
          <input id="complete-produced" inputMode="decimal" value={produced} onChange={(e) => setProduced(e.target.value)} required /></div>
        <div className="field"><label htmlFor="complete-conversion">{t('mf.order.conversionCost')}</label>
          <input id="complete-conversion" inputMode="decimal" value={conversion} onChange={(e) => setConversion(e.target.value)} />
          <p className="muted">{t('mf.order.conversionHint')}</p></div>
        {finished !== null && <ul className="fact-list full-line">
          <li><span>{t('mf.order.materialCost')}</span><strong>{formatAmount(order.wip_value)}</strong></li>
          <li><span>{t('mf.order.finishedValue')}</span><strong>{formatAmount(finished)}</strong></li>
          {preview && <li><span>{t('mf.order.unitCost')}</span><strong>{formatAmount(preview, 4)}</strong></li>}
        </ul>}
        <FormProblem problem={problem} form="complete" />
        <div className="actions">
          <button className="button" type="submit" disabled={busy}>{t('mf.order.completeSubmit')}</button>
          <button className="button secondary" type="button" onClick={onCancel}>{t('stk.cancel')}</button>
        </div>
      </form>
    </FormDialog>
  );
}

/** a + b for display, to four places; a bad b counts as zero. */
function addDecimal(a: string, b: string): string {
  const parse = (v: string) => {
    const m = /^(-?)(\d+)(?:\.(\d{1,4}))?$/.exec(v.trim());
    if (!m) return 0n;
    const value = BigInt(m[2]!) * 10_000n + BigInt((m[3] ?? '').padEnd(4, '0') || '0');
    return m[1] ? -value : value;
  };
  const sum = parse(a) + parse(b);
  const sign = sum < 0n ? '-' : '';
  const abs = sum < 0n ? -sum : sum;
  return `${sign}${abs / 10_000n}.${(abs % 10_000n).toString().padStart(4, '0')}`;
}

function CancelStep({ busy, onSubmit, onCancel }: { busy: boolean; onSubmit: (reason: string) => Promise<void>; onCancel: () => void }) {
  const [reason, setReason] = useState('');
  const { t } = useLocale();
  return (
    <form className="form" onSubmit={(e) => { e.preventDefault(); if (reason.trim()) void onSubmit(reason.trim()); }}>
      <div className="field full-line"><label htmlFor="cancel-reason">{t('mf.order.cancelReason')}</label>
        <input id="cancel-reason" value={reason} maxLength={500} onChange={(e) => setReason(e.target.value)} required autoFocus /></div>
      <div className="actions">
        <button className="button danger" type="submit" disabled={busy || !reason.trim()}>{t('mf.order.cancelSubmit')}</button>
        <button className="button secondary" type="button" onClick={onCancel}>{t('mf.keep')}</button>
      </div>
    </form>
  );
}

// ---------- Orders list ----------

export function OrdersTable({ orders, onOpen }: { orders: ProductionOrder[]; onOpen: (id: string) => void }) {
  const { t, locale } = useLocale();
  return (
    <div className="table-wrap">
      <table>
        <thead><tr>
          <th>{t('mf.order.number')}</th><th>{t('mf.order.makes')}</th><th className="number">{t('mf.order.quantity')}</th><th>{t('mf.order.plannedDate')}</th>
          <th>{t('mf.status')}</th><th className="number">{t('mf.wip')}</th><th className="number">{t('mf.order.produced')}</th><th className="number">{t('mf.order.unitCost')}</th>
        </tr></thead>
        <tbody>
          {orders.map((order) => {
            const perUnit = unitCost(order);
            return (
              <tr key={order.id}>
                <td><button className="link-button" type="button" onClick={() => onOpen(order.id)}>{order.order_number}</button></td>
                <td>{itemName(order, locale)}</td>
                <td className="number">{quantity(order.planned_quantity)}</td>
                <td className="nowrap">{order.planned_date}</td>
                <td><span className={`state ${ORDER_TONE[order.status]}`}>{t(`mf.order.status.${order.status}`)}</span></td>
                <td className="number">{order.status === 'COMPLETED' || order.status === 'CANCELLED' ? '—' : formatAmount(order.wip_value)}</td>
                <td className="number">{order.produced_quantity ? quantity(order.produced_quantity) : '—'}</td>
                <td className="number">{perUnit ? formatAmount(perUnit, 4) : '—'}</td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

// ---------- Accounts and work in progress ----------

export function ManufacturingAccountsPanel({ token, entityId, saved, accounts, canManage, notify, onSaved }: {
  token: string | null; entityId: string; saved: ManufacturingAccounts | null; accounts: Account[] | null; canManage: boolean; notify: Notify; onSaved: () => Promise<void>;
}) {
  const [wip, setWip] = useState(saved?.wipAccountId ?? '');
  const [conversion, setConversion] = useState(saved?.conversionAccountId ?? '');
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<Problem | string>('');
  const { t, locale } = useLocale();
  const list = accounts ?? [];

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!wip) { setProblem(problemIn('wip', t('mf.acc.problem.wip'))); return; }
    setBusy(true);
    setProblem('');
    try {
      await saveManufacturingAccounts(token, entityId, { wipAccountId: wip, conversionAccountId: conversion || null });
      notify(t('mf.acc.saved'), true);
      await onSaved();
    } catch (e) {
      setProblem(errorText(e, t, t('mf.acc.failed')));
    } finally {
      setBusy(false);
    }
  }

  const options = (types: readonly string[], keep: string) =>
    postableAccounts(list.filter((a) => types.includes(a.accountType) || a.id === keep), undefined, keep)
      .map((a) => <option key={a.id} value={a.id}>{accountName(a, locale)}</option>);

  return (
    <section className="panel">
      <h2>{t('mf.acc.title')}</h2>
      <p className="muted">{t('mf.acc.intro')}</p>
      {!saved && <p className="warning-text">{t('mf.acc.missing')}</p>}
      {canManage ? (
        <form className="form" onSubmit={(e) => void save(e)}>
          <div className="field"><label htmlFor="mf-wip">{t('mf.acc.wip')}</label>
            <select id="mf-wip" value={wip} onChange={(e) => setWip(e.target.value)} required>
              <option value="">{t('mf.choose')}</option>{options(WIP_ACCOUNT_TYPES, wip)}
            </select></div>
          <div className="field"><label htmlFor="mf-conversion">{t('mf.acc.conversion')}</label>
            <select id="mf-conversion" value={conversion} onChange={(e) => setConversion(e.target.value)}>
              <option value="">{t('stk.ia.none')}</option>{options(CONVERSION_ACCOUNT_TYPES, conversion)}
            </select>
            <p className="muted">{t('mf.acc.conversionHint')}</p></div>
          <FormProblem problem={problem} form="mf" />
          <div className="actions"><button className="button" type="submit" disabled={busy}>{t('mf.acc.save')}</button></div>
        </form>
      ) : saved && (
        <dl className="facts">
          <dt>{t('mf.acc.wip')}</dt><dd>{accountLabel(list, saved.wipAccountId, locale)}</dd>
          <dt>{t('mf.acc.conversion')}</dt><dd>{saved.conversionAccountId ? accountLabel(list, saved.conversionAccountId, locale) : t('stk.ia.none')}</dd>
        </dl>
      )}
    </section>
  );
}

export function WipPanel({ wip, asOf, setAsOf, onOpen }: { wip: WipReconciliation | null; asOf: string; setAsOf: (date: string) => void; onOpen: (id: string) => void }) {
  const { t, locale } = useLocale();
  const agrees = wip && Number(wip.difference) === 0;
  const explained = wip && !agrees && Number(wip.unexplained) === 0;
  return (
    <section className="panel">
      <div className="toolbar">
        <h2>{t('mf.wip.title')}</h2>
        <div className="inline-form">
          <label htmlFor="wip-as-of">{t('cash.asOf')}</label>
          <input id="wip-as-of" type="date" value={asOf} onChange={(e) => setAsOf(e.target.value)} required />
        </div>
      </div>
      <p className="muted">{t('mf.wip.intro')}</p>
      {!wip && <p className="empty">{t('mf.loading')}</p>}
      {wip && !wip.accountId && <p className="warning-text">{t('mf.acc.missing')}</p>}
      {wip && (
        <>
          <ul className="fact-list">
            <li><span>{t('mf.wip.register')}</span><strong>{formatAmount(wip.register)}</strong></li>
            <li><span>{t('mf.wip.ledger')}</span><strong>{formatAmount(wip.ledger)}</strong></li>
            <li><span>{t('mf.wip.difference')}</span>
              <strong className={agrees || explained ? 'ok' : 'bad'}>{formatAmount(wip.difference)}
                {' '}<span className={`state ${agrees ? 'tone-success' : explained ? 'tone-info' : 'tone-danger'}`}>{t(agrees ? 'mf.wip.agrees' : explained ? 'mf.wip.explained' : 'mf.wip.unexplained')}</span></strong></li>
          </ul>
          {wip.orders.length > 0 && (
            <div className="table-wrap">
              <table>
                <thead><tr><th>{t('mf.order.number')}</th><th>{t('mf.status')}</th><th className="number">{t('mf.wip')}</th></tr></thead>
                <tbody>
                  {wip.orders.map((o) => (
                    <tr key={o.orderId}>
                      <td><button className="link-button" type="button" onClick={() => onOpen(o.orderId)}>{o.orderNumber}</button></td>
                      <td>{(['DRAFT', 'RELEASED', 'COMPLETED', 'CANCELLED'] as const).includes(o.status as OrderStatus) ? t(`mf.order.status.${o.status as OrderStatus}`) : o.status}</td>
                      <td className="number">{formatAmount(o.value)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          {wip.otherEntries.length > 0 && (
            <>
              <h3>{t('mf.wip.other')}</h3>
              <div className="table-wrap">
                <table>
                  <thead><tr><th>{t('stk.mv.date')}</th><th>{t('stk.mv.colJournal')}</th><th>{t('mf.wip.source')}</th><th className="number">{t('mf.wip.amount')}</th></tr></thead>
                  <tbody>
                    {wip.otherEntries.map((e) => (
                      <tr key={e.journalId}><td className="nowrap">{e.accountingDate}</td><td>{e.journalNumber}</td><td>{describeSource(e.source, locale)}</td><td className="number">{formatAmount(e.amount)}</td></tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </>
          )}
        </>
      )}
    </section>
  );
}

