'use client';

import { FormEvent, useEffect, useState } from 'react';
import Link from 'next/link';
import { PackagePlus, Pencil, Printer, ShoppingCart, Trash2 } from 'lucide-react';
import { errorText } from '../lib/api-error';
import { formatAmount } from '../lib/amounts';
import { listParties, type Party } from '../lib/ar-ap';
import { quantityText, type Item, type Warehouse } from '../lib/inventory';
import { createOrder, orderFormProblem, orderRequest } from '../lib/orders';
import { localToday } from '../lib/periods';
import {
  choiceOf, choicesReady, draftOrders, emptyLevelForm, levelFormOf, levelRequest, listStockToReorder, removeReorderLevel, saveReorderLevel,
  type LevelForm, type OrderChoice, type ReorderLine,
} from '../lib/reorder';
import { reorderPrintHref } from '../lib/reorder-print';
import { FormDialog } from './FormDialog';
import { ScreenMessage } from './ScreenMessage';
import { FormProblem } from './FormProblem';
import { problemIn, type Problem } from '../lib/form-problem';
import { useLocale } from './LocaleProvider';

const newKey = () => globalThis.crypto.randomUUID();

/**
 * Stock to reorder: each item's reorder level in a warehouse against the stock
 * expected (on hand, still to come, still to go), what to buy, and draft
 * purchase orders made from the lines chosen, one per supplier.
 */
export function ReorderPanel({ token, entityId, items, warehouses, baseCurrency, canManage, canOrder }: {
  token: string | null; entityId: string; items: Item[]; warehouses: Warehouse[]; baseCurrency: string; canManage: boolean; canOrder: boolean;
}) {
  const { locale, t } = useLocale();
  const [all, setAll] = useState(false);
  const [lines, setLines] = useState<ReorderLine[] | null>(null);
  const [error, setError] = useState('');
  const [reload, setReload] = useState(0);
  const [suppliers, setSuppliers] = useState<Party[]>([]);
  const [form, setForm] = useState<LevelForm | null>(null);
  const [formProblem, setFormProblem] = useState<Problem | string>('');
  const [chosen, setChosen] = useState<Record<string, OrderChoice>>({});
  const [orderDate, setOrderDate] = useState(() => localToday(new Date()));
  const [keys, setKeys] = useState<Record<string, string>>({});
  const [orderProblem, setOrderProblem] = useState<Problem | string>('');
  const [made, setMade] = useState<Array<{ id: string; number: string }>>([]);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let current = true;
    listStockToReorder(token, entityId, all).then(
      (loaded) => { if (current) { setLines(loaded); setError(''); } },
      (e: unknown) => { if (current) { setLines(null); setError(errorText(e, t, t('fail.loadReorder'))); } },
    );
    return () => { current = false; };
  }, [token, entityId, all, reload, t]);

  async function openForm(next: LevelForm) {
    setForm(next);
    setFormProblem('');
    if (suppliers.length === 0 && token) {
      try {
        setSuppliers(await listParties(token, entityId, 'ap'));
      } catch (e) {
        setFormProblem(errorText(e, t, t('fail.loadSuppliers')));
      }
    }
  }

  async function save(e: FormEvent) {
    e.preventDefault();
    if (!form) return;
    const request = levelRequest(form);
    if ('problem' in request) { setFormProblem(problemIn(request.problem, t(`rord.problem.${request.problem}`))); return; }
    setBusy(true);
    try {
      await saveReorderLevel(token, entityId, request.body);
      setForm(null);
      setReload((n) => n + 1);
    } catch (err) {
      setFormProblem(errorText(err, t, t('fail.saveReorderLevel')));
    } finally {
      setBusy(false);
    }
  }

  async function remove(line: ReorderLine) {
    if (!globalThis.confirm(t('rord.removeConfirm', { item: line.itemCode, warehouse: line.warehouseCode }))) return;
    try {
      await removeReorderLevel(token, entityId, line.id);
      setChosen(({ [line.id]: _gone, ...rest }) => rest);
      setReload((n) => n + 1);
    } catch (err) {
      setError(errorText(err, t, t('fail.removeReorderLevel')));
    }
  }

  const choose = (line: ReorderLine, on: boolean) => {
    setChosen(({ [line.id]: _old, ...rest }) => (on ? { ...rest, [line.id]: choiceOf(line) } : rest));
    setMade([]);
  };
  const changeChoice = (id: string, next: Partial<OrderChoice>) => {
    setChosen((c) => ({ ...c, [id]: { ...c[id]!, ...next } }));
    setOrderProblem('');
  };

  async function draft() {
    if (!lines) return;
    if (!choicesReady(chosen)) {
      const [id, choice] = Object.entries(chosen).find(([key, c]) => !choicesReady({ [key]: c }))!;
      const quantityWrong = !choicesReady({ [id]: { ...choice, unitPrice: '1' } });
      setOrderProblem(problemIn(`line-${id}-${quantityWrong ? 'quantity' : 'price'}`, t('rord.problem.choice')));
      return;
    }
    const orders = draftOrders(lines, chosen, orderDate, baseCurrency);
    for (const o of orders) {
      const problem = orderFormProblem(o.form, 'ap', locale);
      if (problem) { setOrderProblem(`${o.supplier.code}: ${problem.text}`); return; }
    }
    setOrderProblem('');
    setBusy(true);
    const ids = { ...keys };
    for (const o of orders) ids[o.supplier.id] ??= newKey();
    setKeys(ids);
    const done: Array<{ id: string; number: string }> = [];
    try {
      for (const o of orders) {
        const order = await createOrder(token, entityId, 'ap', orderRequest(o.form, 'ap', ids[o.supplier.id]!));
        done.push({ id: order.id, number: order.order_number });
      }
      setMade(done);
      setChosen({});
      setKeys({});
      setReload((n) => n + 1);
    } catch (err) {
      setMade(done);
      setOrderProblem(errorText(err, t, t('fail.draftReorder')));
    } finally {
      setBusy(false);
    }
  }

  const name = (code: string, en: string, ar: string | null) => `${code} ${locale === 'ar' && ar ? ar : en}`;
  const qty = (value: string) => <bdi dir="ltr">{quantityText(value)}</bdi>;
  const stockItems = items.filter((i) => i.item_type === 'STOCK' && (i.is_active || i.id === form?.itemId));
  const openWarehouses = warehouses.filter((w) => w.is_active || w.id === form?.warehouseId);
  const chosenLines = (lines ?? []).filter((l) => chosen[l.id]);

  return (
    <section className="panel reorder">
      <div className="panel-head">
        <h2>{t('rord.title')}</h2>
        <div className="inline-form">
          <label className="check-label">
            <input type="checkbox" checked={all} onChange={(e) => setAll(e.target.checked)} /> {t('rord.showAll')}
          </label>
          <Link className="button secondary" href={reorderPrintHref(all)}><Printer size={16} aria-hidden="true" /> {t('rordprint.print')}</Link>
          {canManage && (
            <button className="button secondary" type="button" onClick={() => void openForm(emptyLevelForm())}>
              <PackagePlus size={16} aria-hidden="true" /> {t('rord.set')}
            </button>
          )}
        </div>
      </div>
      <p className="muted">{t('rord.intro')}</p>
      <ScreenMessage text={error} />

      {form && (
        <FormDialog title={t('rord.set')} onClose={() => setForm(null)}>
          <form className="form" onSubmit={(e) => void save(e)} noValidate>
            <div className="field">
              <label htmlFor="reo-item">{t('stk.mv.item')}</label>
              <select id="reo-item" value={form.itemId} onChange={(e) => setForm({ ...form, itemId: e.target.value })}>
                <option value="">{t('rord.choose')}</option>
                {stockItems.map((i) => <option key={i.id} value={i.id}>{i.code} {i.name}</option>)}
              </select>
            </div>
            <div className="field">
              <label htmlFor="reo-warehouse">{t('stk.mv.warehouse')}</label>
              <select id="reo-warehouse" value={form.warehouseId} onChange={(e) => setForm({ ...form, warehouseId: e.target.value })}>
                <option value="">{t('rord.choose')}</option>
                {openWarehouses.map((w) => <option key={w.id} value={w.id}>{name(w.code, w.name, w.name_ar ?? null)}</option>)}
              </select>
            </div>
            <div className="field">
              <label htmlFor="reo-point">{t('rord.point')}</label>
              <input id="reo-point" inputMode="decimal" value={form.reorderPoint} onChange={(e) => setForm({ ...form, reorderPoint: e.target.value })} />
            </div>
            <div className="field">
              <label htmlFor="reo-quantity">{t('rord.quantity')}</label>
              <input id="reo-quantity" inputMode="decimal" value={form.reorderQuantity} onChange={(e) => setForm({ ...form, reorderQuantity: e.target.value })} />
            </div>
            <div className="field">
              <label htmlFor="reo-supplier">{t('rord.supplier')}</label>
              <select id="reo-supplier" value={form.supplierId} onChange={(e) => setForm({ ...form, supplierId: e.target.value })}>
                <option value="">{t('rord.noSupplier')}</option>
                {suppliers.filter((s) => s.is_active || s.id === form.supplierId).map((s) => <option key={s.id} value={s.id}>{s.code} {s.name}</option>)}
              </select>
            </div>
            <FormProblem problem={formProblem} form="reo" />
            <div className="actions">
              <button className="button" type="submit" disabled={busy}>{t('rord.save')}</button>
              <button className="button secondary" type="button" onClick={() => setForm(null)}>{t('rord.cancel')}</button>
            </div>
          </form>
        </FormDialog>
      )}

      {made.length > 0 && (
        <p className="success" role="status">
          {t('rord.drafted', { count: String(made.length) })} {made.map((m, i) => <span key={m.id}>{i > 0 && ', '}<Link href="/ap/orders">{m.number}</Link></span>)}
        </p>
      )}

      {lines && (lines.length === 0 ? <p className="empty">{all ? t('rord.noLevels') : t('rord.nothing')}</p> : (
        <div className="table-wrap">
          <table>
            <thead>
              <tr>
                {canOrder && <th><span className="visually-hidden">{t('rord.order')}</span></th>}
                <th>{t('stk.mv.item')}</th><th>{t('stk.mv.warehouse')}</th><th>{t('rord.supplier')}</th>
                <th className="number">{t('rord.onHand')}</th><th className="number">{t('rord.onOrder')}</th><th className="number">{t('rord.committed')}</th>
                <th className="number">{t('rord.expected')}</th><th className="number">{t('rord.point')}</th><th className="number">{t('rord.suggested')}</th>
                <th className="number">{t('rord.lastPrice')}</th>
                {canManage && <th><span className="visually-hidden">{t('rord.actions')}</span></th>}
              </tr>
            </thead>
            <tbody>
              {lines.map((l) => (
                <tr key={l.id}>
                  {canOrder && (
                    <td>
                      {l.supplier && Number(l.suggested) > 0 && (
                        <input type="checkbox" checked={Boolean(chosen[l.id])} aria-label={t('rord.pick', { item: l.itemCode, warehouse: l.warehouseCode })}
                          onChange={(e) => choose(l, e.target.checked)} />
                      )}
                    </td>
                  )}
                  <td><span className="account-code">{l.itemCode}</span> {locale === 'ar' && l.itemNameAr ? l.itemNameAr : l.itemName}</td>
                  <td>{l.warehouseCode}</td>
                  <td>{l.supplier ? name(l.supplier.code, l.supplier.name, l.supplier.nameAr) : <span className="muted">{t('rord.noSupplier')}</span>}</td>
                  <td className="number">{qty(l.onHand)}</td>
                  <td className="number">{qty(l.onOrder)}</td>
                  <td className="number">{qty(l.committed)}</td>
                  <td className="number strong">{qty(l.expected)}</td>
                  <td className="number">{qty(l.reorderPoint)}</td>
                  <td className="number strong">{Number(l.suggested) > 0 ? qty(l.suggested) : '—'}</td>
                  <td className="number">{l.lastPrice ? <bdi dir="ltr">{formatAmount(l.lastPrice.unitPrice)} {l.lastPrice.currency}</bdi> : '—'}</td>
                  {canManage && (
                    <td className="row-actions">
                      <button className="icon-button" type="button" aria-label={t('rord.edit', { item: l.itemCode })} title={t('rord.edit', { item: l.itemCode })}
                        onClick={() => void openForm(levelFormOf(l))}><Pencil size={16} aria-hidden="true" /></button>
                      <button className="icon-button" type="button" aria-label={t('rord.remove', { item: l.itemCode })} title={t('rord.remove', { item: l.itemCode })}
                        onClick={() => void remove(l)}><Trash2 size={16} aria-hidden="true" /></button>
                    </td>
                  )}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ))}

      {canOrder && chosenLines.length > 0 && (
        <div className="reorder-draft">
          <h3>{t('rord.draftTitle')}</h3>
          <p className="muted">{t('rord.draftIntro')}</p>
          <div className="field">
            <label htmlFor="reo-date">{t('rord.orderDate')}</label>
            <input id="reo-date" type="date" value={orderDate} onChange={(e) => setOrderDate(e.target.value)} />
          </div>
          <div className="table-wrap">
            <table>
              <thead>
                <tr><th>{t('rord.supplier')}</th><th>{t('stk.mv.item')}</th><th>{t('stk.mv.warehouse')}</th><th>{t('rord.orderQuantity')}</th><th>{t('rord.unitPrice')}</th></tr>
              </thead>
              <tbody>
                {chosenLines.map((l) => (
                  <tr key={l.id}>
                    <td>{l.supplier?.code}</td>
                    <td>{l.itemCode}</td>
                    <td>{l.warehouseCode}</td>
                    <td><input id={`reo-line-${l.id}-quantity`} inputMode="decimal" aria-label={t('rord.orderQuantityOf', { item: l.itemCode })} value={chosen[l.id]!.quantity}
                      onChange={(e) => changeChoice(l.id, { quantity: e.target.value })} /></td>
                    <td><input id={`reo-line-${l.id}-price`} inputMode="decimal" aria-label={t('rord.unitPriceOf', { item: l.itemCode })} value={chosen[l.id]!.unitPrice}
                      onChange={(e) => changeChoice(l.id, { unitPrice: e.target.value })} /></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <FormProblem problem={orderProblem} form="reo" className="error" />
          <div className="actions">
            <button className="button" type="button" disabled={busy} onClick={() => void draft()}>
              <ShoppingCart size={16} aria-hidden="true" /> {t('rord.draft')}
            </button>
            <button className="button secondary" type="button" onClick={() => { setChosen({}); setOrderProblem(''); }}>{t('rord.cancel')}</button>
          </div>
        </div>
      )}
    </section>
  );
}
